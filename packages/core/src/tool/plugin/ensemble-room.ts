export * as EnsembleRoomTool from "./ensemble-room.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { readEnsembleState } from "@opencode/util/ensemble-state"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { SessionSchema } from "../../session/schema.js"

export const name = "ensemble_room"

const MAX_MESSAGE_LENGTH = 4000

export const Input = Schema.Struct({
  message: Schema.String.annotate({
    description:
      "The message to post to the ensemble chat room: a question, a blocker, or information another session needs. Keep it short and specific.",
  }),
  to: Schema.optionalKey(SessionSchema.ID).annotate({
    description:
      "The session to ask specifically (the leader or a sibling subagent). Omit to broadcast to the leader and all sibling subagents.",
  }),
})

export const Output = Schema.Struct({
  delivered: Schema.Array(SessionSchema.ID),
  output: Schema.String,
})

export const description = [
  "Post a message to the ensemble chat room shared by the leader session and its subagents.",
  "Use it when you are stuck or need information only another session has — ask instead of guessing. Omit `to` to broadcast to the leader and all sibling subagents; pass a sessionID to ask one specifically. Replies arrive back the same way.",
  "Messages land in the other sessions as [ensemble room] notes at their next step and never start a new task there. Do not use the room for progress chatter, and do not poll it: post your question and keep working on what you can.",
].join("\n")

export const Plugin = {
  id: "opencode.tool.ensemble-room",
  effect: Effect.fn("EnsembleRoomTool.Plugin")(function* (ctx: Context) {
    const sessions = yield* Session.Service
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const state = readEnsembleState()
              if (state.models.length === 0)
                return yield* new ToolFailure({
                  message:
                    "The ensemble chat room is unavailable: no ensemble team is configured. The user selects up to five models with /ensemble first.",
                })
              if (state.chatroom === false)
                return yield* new ToolFailure({
                  message:
                    "The ensemble chat room is off (the user toggled it off in /ensemble). Do not retry; do the best work you can without it and note the gap in your result.",
                })
              const text = input.message.trim()
              if (text.length === 0)
                return yield* new ToolFailure({ message: "Chat room message is empty." })

              const fail = (message: string) => new ToolFailure({ message })
              const sender = yield* sessions
                .get(context.sessionID)
                .pipe(Effect.mapError((error) => fail(`Sender session not found: ${context.sessionID}: ${String(error)}`)))
              yield* permission
                .assert({
                  action: name,
                  resources: ["*"],
                  save: ["*"],
                  ...Permission.invocation(context),
                })
                .pipe(Effect.mapError((error) => fail(`Chat room denied: ${String(error)}`)))

              let leader = sender
              while (leader.parentID !== undefined) {
                leader = yield* sessions
                  .get(leader.parentID)
                  .pipe(Effect.mapError((error) => fail(`Could not walk to the leader session: ${String(error)}`)))
              }
              const children = yield* sessions
                .list({ parentID: leader.id })
                .pipe(Effect.mapError((error) => fail(`Could not list ensemble sessions: ${String(error)}`)))
              const family = [leader.id, ...children.data.map((child) => child.id)].filter((id) => id !== sender.id)

              if (input.to !== undefined) {
                if (input.to === sender.id)
                  return yield* fail("You cannot post a chat room message to yourself.")
                if (!family.includes(input.to))
                  return yield* fail(
                    `Session ${input.to} is not part of this ensemble (leader ${leader.id} and its subagents). Omit \`to\` to broadcast instead.`,
                  )
              }
              const targets = input.to === undefined ? family : [input.to]
              if (targets.length === 0)
                return yield* fail(
                  "There is nobody else in the ensemble chat room yet. A broadcast needs the leader or a sibling subagent session to exist.",
                )

              const model = sender.model ? `${sender.model.providerID}/${sender.model.id}` : "unknown model"
              const body = [
                `[ensemble room] ${sender.agent ?? "agent"} on ${model} (${sender.id}) wrote:`,
                "",
                text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH)}…` : text,
                "",
                `Reply with the ${name} tool (to="${sender.id}") only if you have information that helps; do not acknowledge receipt. Otherwise treat this as background information and continue your current work; it is not a new user task.`,
              ].join("\n")

              // Running sessions consume the note at their next step boundary; idle ones (a leader
              // between turns, a worker waiting on an answer) are woken like a background result.
              const active = yield* sessions.active
              const results = yield* Effect.forEach(
                targets,
                (target) =>
                  sessions
                    .prompt({ sessionID: target, text: body, ...(active.has(target) ? { resume: false } : {}) })
                    .pipe(
                      Effect.as({ target, ok: true }),
                      Effect.catch(() => Effect.succeed({ target, ok: false })),
                    ),
                { concurrency: 4 },
              )
              const delivered = results.filter((result) => result.ok).map((result) => result.target)
              if (delivered.length === 0)
                return yield* fail(
                  `Could not deliver the chat room message to ${targets.join(", ")}. The sessions may have been deleted.`,
                )
              const output = {
                delivered,
                output: [
                  `Chat room message posted (delivered to ${delivered.length} of ${targets.length} session(s): ${delivered.join(", ")}).`,
                  results.some((result) => !result.ok)
                    ? `Failed to reach: ${results.filter((result) => !result.ok).map((result) => result.target).join(", ")}.`
                    : "",
                  "They will see it at their next step; idle sessions are woken with it like a background result. Keep working; do not wait or poll for a reply.",
                ]
                  .filter(Boolean)
                  .join("\n"),
              }
              return output
            }).pipe(
              Effect.map((output) => ({
                output,
                content: output.output,
                metadata: { delivered: output.delivered },
              })),
            ),
        }),
      )
      .pipe(Effect.orDie)

    const hook = (event: SessionHooks["context"]) =>
      Effect.sync(() => {
        const tool = event.tools[name]
        if (!tool) return
        const state = readEnsembleState()
        if (state.models.length === 0) {
          tool.description = [
            tool.description,
            "",
            "Ensemble team is not configured (the user selects up to five models with /ensemble), so the chat room is unavailable.",
          ].join("\n")
          return
        }
        tool.description = [
          tool.description,
          "",
          state.chatroom === false
            ? "The ensemble chat room is currently OFF (the user toggled it off in /ensemble). Calls will be rejected until it is turned back on."
            : "Ensemble chat room is ON for this team. Ask the leader or sibling subagents here when you are stuck instead of guessing.",
        ].join("\n")
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
}
