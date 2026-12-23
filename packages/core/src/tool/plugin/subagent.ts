export * as SubagentTool from "./subagent.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { MAX_ENSEMBLE_SUBAGENTS, readEnsembleState } from "@opencode/util/ensemble-state"
import { Effect, Option, Predicate, Schema, Semaphore } from "effect"
import { Agent } from "../../agent.js"
import { Config } from "../../config.js"
import { Job } from "../../job.js"
import { Model } from "../../model.js"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { SessionSchema } from "../../session/schema.js"
import { SubagentDepth } from "../../session/subagent-depth.js"
import { SubagentJob } from "../../session/subagent-job.js"
import { Flag } from "../../flag.js"

export const name = "subagent"

export const backgroundResult = (sessionID: SessionSchema.ID, join = false) => ({
  sessionID,
  status: "running" as const,
  output: [
    join
      ? `The subagent is working in the background (sessionID: ${sessionID}). You will receive a <background-result kind="subagent"> message when it goes idle.`
      : `The subagent is working in the background (sessionID: ${sessionID}). You will receive a <background-result kind="subagent"> message when it goes idle, and again after each later round of work.`,
    "DO NOT sleep, poll, proactively check on its progress, or duplicate this subagent's work.",
    "Work on non-overlapping tasks, or briefly tell the user what you launched and end your response.",
    "To send it follow-ups or change its instructions while it runs, call subagent again with this sessionID.",
  ].join("\n"),
})

export const Input = Schema.Struct({
  agent: Schema.String.annotate({
    description:
      "The type of specialized agent to use for this task. If the user asks for a subagent by a name that is not one of the available subagents, they most likely mean a model: pick a suitable agent and pass the name through the model parameter instead.",
  }),
  description: Schema.String.annotate({ description: "A short 3-5 word label for the task, displayed to the user" }),
  prompt: Schema.String.annotate({ description: "The task for the subagent to perform" }),
  model: Schema.optionalKey(Schema.String).annotate({
    description:
      'NEVER set this unless the user explicitly asks for a particular model or variant. It must be a chat model; image and decision models can\'t run subagents. The value is written as "providerID/modelID", or "providerID/modelID#variant" to include a variant. Do not guess the ID; look the model up with the models tool, filtering to your own provider first. Exception: in ensemble mode (the user selected up to five models with /ensemble), the leader must proactively delegate work and set this to the selected model best matched to each piece\'s difficulty: harder work to stronger teammates, simpler work to lighter or faster ones, choosing only from the selected models.',
  }),
  sessionID: Schema.optionalKey(SessionSchema.ID).annotate({
    description: "Send a follow-up to an existing subagent, running or finished. Omit to start a new one.",
  }),
})

export const Output = Schema.Struct({
  sessionID: SessionSchema.ID,
  status: Schema.Literal("running"),
  output: Schema.String,
})
export const description = (join = false) =>
  [
    "Spawns an agent in a child session to work on the specified task.",
    join
      ? 'Subagents always run in the background: the call returns immediately with a sessionID, and you receive a `<background-result kind="subagent">` message when the child goes idle.'
      : 'Subagents always run in the background: the call returns immediately with a sessionID, and you receive a `<background-result kind="subagent">` message each time the child goes idle, including after later work.',
    "Keep working on non-overlapping tasks, or briefly tell the user what you launched and end your response. Do not sleep, poll, or proactively check on the child's progress.",
    "New child sessions start with fresh context, so include all relevant context and instructions when you don't pass a sessionID.",
    "Pass the returned sessionID to continue that specific child conversation. A follow-up to a running child joins its current run.",
  ].join("\n")

export const Plugin = {
  id: "opencode.tool.subagent",
  effect: Effect.fn("SubagentTool.Plugin")(function* (ctx: Context) {
    const sessions = yield* Session.Service
    const jobs = yield* Job.Service
    const agents = yield* Agent.Service
    const config = yield* Config.Service
    const flags = yield* Flag.Service
    const permission = yield* Permission.Service
    const models = yield* Model.Service
    const subagents = yield* SubagentJob.Service
    const spawnLock = yield* Semaphore.make(1)

    const resolveModel = (input: string) => resolveModelRef(models, input)

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description: description(flags.current().subagent_join.enabled),
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const parent = yield* sessions
                .get(context.sessionID)
                .pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `Parent session not found: ${context.sessionID}`, error }),
                  ),
                )
              const limit = yield* SubagentDepth.reached(parent, sessions, config).pipe(
                Effect.mapError(
                  (error) => new ToolFailure({ message: `Parent session not found: ${error.sessionID}`, error }),
                ),
              )
              if (limit !== undefined)
                return yield* new ToolFailure({
                  message: `Subagent depth limit reached (${limit}). Increase "experimental.subagent_depth" to allow nested subagents.`,
                })
              const agent = yield* agents.resolve(input.agent)
              if (agent === undefined) return yield* new ToolFailure({ message: `Unknown agent: ${input.agent}` })
              if (agent.mode === "primary")
                return yield* new ToolFailure({ message: `Agent ${input.agent} cannot run as a subagent` })
              yield* permission
                .assert({
                  action: name,
                  resources: [agent.id],
                  save: [agent.id],
                  ...Permission.invocation(context),
                })
                .pipe(Effect.mapError((error) => new ToolFailure({ message: `Subagent denied: ${agent.id}`, error })))

              const existing =
                input.sessionID === undefined
                  ? undefined
                  : yield* sessions
                      .get(input.sessionID)
                      .pipe(
                        Effect.mapError(
                          (error) =>
                            new ToolFailure({ message: `Subagent session not found: ${input.sessionID}`, error }),
                        ),
                      )
              if (existing !== undefined && existing.parentID !== context.sessionID)
                return yield* new ToolFailure({
                  message: `Session ${existing.id} is not a child of the current session`,
                })
              const override = input.model === undefined ? undefined : yield* resolveModel(input.model)
              // Continuing with a different agent switches the child, mirroring create semantics
              // where an explicit model wins over the agent's configured model, which wins over the inherited one.
              if (existing !== undefined) {
                const switched = existing.agent !== agent.id
                const model = override ?? (switched ? agent.model : undefined)
                yield* Effect.all([
                  switched ? sessions.switchAgent({ sessionID: existing.id, agent: agent.id }) : Effect.void,
                  model === undefined ? Effect.void : sessions.switchModel({ sessionID: existing.id, model }),
                ]).pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `Failed to switch subagent session: ${existing.id}`, error }),
                  ),
                )
              }

              // A subagent is an independent conversation; don't implicitly inherit persistent reasoning.
              const inherited =
                parent.model?.variant === "persistent"
                  ? Model.Ref.make({ id: parent.model.id, providerID: parent.model.providerID })
                  : parent.model
              const model = override ?? agent.model ?? inherited
              // hold the lock across the count check so parallel calls can't race past the cap
              const spawn = Effect.gen(function* () {
                if (existing === undefined) {
                  const ensemble = readEnsembleState()
                  if (ensemble.models.length > 0) {
                    const children = yield* sessions.list({ parentID: context.sessionID }).pipe(
                      Effect.mapError(
                        (error) =>
                          new ToolFailure({ message: `Could not list subagents of ${context.sessionID}`, error }),
                      ),
                    )
                    const active = yield* sessions.active
                    const runningCount = children.data.filter((child) => active.has(child.id)).length
                    if (runningCount >= MAX_ENSEMBLE_SUBAGENTS)
                      return yield* new ToolFailure({
                        message: `This session already has ${MAX_ENSEMBLE_SUBAGENTS} subagents running. Wait for one to finish instead of starting another.`,
                      })
                  }
                }
                const child =
                  existing ??
                  (yield* sessions
                    .create({
                      parentID: context.sessionID,
                      title: input.description,
                      agent: agent.id,
                      model,
                    })
                    .pipe(
                      Effect.mapError(
                        (error) =>
                          new ToolFailure({
                            message:
                              error._tag === "Session.FolderNotFoundError"
                                ? error.message
                                : `Parent session not found: ${context.sessionID}`,
                            error,
                          }),
                      ),
                    ))

                // A child that is not draining yet must be admitted without waking: the job's resume
                // owns the start, so the period cannot run before its boundary is registered.
                const running =
                  existing !== undefined &&
                  ((yield* sessions.active).has(existing.id) || (yield* jobs.get(existing.id))?.status === "running")
                yield* context.progress({ sessionID: child.id, status: "running" })

                yield* sessions
                  .prompt({
                    sessionID: child.id,
                    text:
                      existing === undefined
                        ? ["You are a subagent spawned by another session.", input.prompt].join("\n")
                        : input.prompt,
                    ...(running ? {} : { resume: false }),
                  })
                  .pipe(
                    Effect.mapError(
                      (error) => new ToolFailure({ message: `Failed to prompt subagent: ${child.id}`, error }),
                    ),
                  )

                const recovery = {
                  kind: "subagent" as const,
                  parentSessionID: context.sessionID,
                  childSessionID: child.id,
                  agent: agent.name,
                  description: input.description,
                }
                yield* subagents.start(recovery)
                return child
              })
              const child = yield* spawnLock.withPermits(1)(spawn)
              return backgroundResult(child.id, flags.current().subagent_join.enabled)
            }).pipe(
              Effect.map((output) => ({
                output,
                content: output.output,
                metadata: { sessionID: output.sessionID, status: output.status },
              })),
            ),
        }),
      )
      .pipe(Effect.orDie)

    yield* ctx.tool.hook("execute.before", (event) =>
      Effect.sync(() => {
        if (event.tool !== name || !Predicate.isObject(event.input)) return
        if (event.input.model !== "" && event.input.sessionID !== "") return
        const input = { ...event.input }
        if (input.model === "") delete input.model
        if (input.sessionID === "") delete input.sessionID
        event.input = input
      }),
    )

    const hook = (event: SessionHooks["context"]) =>
      Effect.gen(function* () {
        const tool = event.tools[name]
        if (!tool) return
        const session = yield* sessions.get(event.sessionID).pipe(Effect.option)
        const root = Option.isSome(session) && session.value.parentID === undefined
        const selected = yield* agents.resolve(event.agent)
        if (!selected) return
        const available = (yield* agents.list())
          .filter(
            (agent) =>
              agent.mode !== "primary" &&
              !agent.hidden &&
              Permission.evaluate(name, agent.id, selected.permissions).effect !== "deny",
          )
          .toSorted((a, b) => a.id.localeCompare(b.id))
        if (available.length === 0) return
        tool.description = [
          tool.description,
          "",
          "Available subagents:",
          ...available.map(
            (agent) =>
              `- ${agent.id}: ${agent.description ?? "This subagent should only be called when explicitly requested."}`,
          ),
        ].join("\n")
        // Only the root session leads the ensemble; its children delegate nothing further.
        if (!root) return
        const ensemble = readEnsembleState()
        if (ensemble.models.length > 0) {
          const leader = ensemble.leader ?? ensemble.models[0]
          const catalog = yield* models.available()
          tool.description = [
            tool.description,
            "",
            `Ensemble mode is on. The user selected these models to work together (up to five, repeats allowed):`,
            ...ensemble.models.map((ref) => {
              const model = catalog.find((item) => `${item.providerID}/${item.id}` === ref)
              const name = model && model.name !== model.id ? ` — ${model.name}` : ""
              return `- ${ref}${ref === leader ? " (leader — you)" : " (teammate)"}${name}`
            }),
            `You are the leader (${leader}). Your standing job on every request is to orchestrate the team and split the work; do not wait for the user to tell you to use your teammates or to ask for help. For anything beyond a trivial reply, first break the task into clear, independent pieces and delegate them with subagent, passing model="<providerID/modelID>" from the list above. Do not do a multi-step task alone while teammates are available.`,
            `Match each piece to teammate capability: route the hard work (design, tricky debugging, complex implementation, deep review) to the strongest teammate models, and simpler or mechanical work (searching, boilerplate, repetitive edits, docs, running checks) to the lighter or faster models. Judge capability from what you know about the selected model families; if teammates are comparable, split the load across them. In ensemble mode you may set the model parameter freely, choosing only from the list above. At most ${MAX_ENSEMBLE_SUBAGENTS} subagents may run at once, and subagents cannot spawn subagents of their own. Review every result, fix gaps yourself, and own the final answer.`,
            ...(ensemble.chatroom === false
              ? []
              : [
                  "The ensemble chat room is on: when a subagent is stuck it can ask you or its siblings for help with the ensemble_room tool, and replies arrive back the same way. Tell subagents they may use it when they need information only another session has.",
                ]),
          ].join("\n")
        }
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
}

/** A model a caller named as "providerID/modelID" or "providerID/modelID#variant", checked to be an available chat model. */
export const resolveModelRef = Effect.fn("SubagentTool.resolveModel")(function* (
  models: Model.Interface,
  input: string,
) {
  return yield* Model.resolveRef(models, input).pipe(
    Effect.mapError((error) => new ToolFailure({ message: error.reason })),
  )
})
