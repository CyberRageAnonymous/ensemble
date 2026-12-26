import fs from "node:fs"
import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Location } from "@opencode/core/location"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { SubagentJob } from "@opencode/core/session/subagent-job"
import { SubagentTool } from "@opencode/core/tool/plugin/subagent"
import { SessionMessage } from "@opencode/schema/session-message"
import { ensembleStateFile, writeEnsembleState } from "@opencode/util/ensemble-state"
import { Effect, Layer } from "effect"
import { testEffect } from "./lib/effect"
import { makePluginTestLayer } from "./plugin/fixture"

const it = testEffect(
  Layer.merge(
    makePluginTestLayer(),
    Layer.succeed(
      SubagentJob.Service,
      SubagentJob.Service.of({
        start: () => Effect.die("unused subagent job start"),
      }),
    ),
  ),
)

it.effect("tells only the root session's leader to proactively split work by teammate capability", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const hooks = yield* PluginHooks.Service
    const agents = yield* Agent.Service
    const sessions = yield* Session.Service
    const location = yield* Location.Service
    const providers = yield* Provider.Service
    const context = yield* PluginHost.make(plugins, "test")
    yield* SubagentTool.Plugin.effect(context)

    yield* providers.transform((editor) => {
      editor.models.update(Provider.ID.make("test"), Model.ID.make("strong"), (model) => {
        model.name = "Strong Model"
      })
      editor.models.update(Provider.ID.make("test"), Model.ID.make("cheap"), (model) => {
        model.name = "Cheap Model"
      })
    })
    yield* agents.transform((editor) => {
      editor.update(Agent.ID.make("build"), (agent) => {
        agent.mode = "primary"
        agent.permissions.push({ action: "*", resource: "*", effect: "allow" })
      })
      editor.update(Agent.ID.make("reviewer"), (agent) => {
        agent.mode = "subagent"
        agent.description = "Deep reviewer"
      })
      editor.update(Agent.ID.make("explore"), (agent) => {
        agent.mode = "subagent"
        agent.description = "Fast explorer"
      })
    })

    const directory = Location.Ref.make({ directory: location.directory })
    const root = yield* sessions.create({ location: directory, agent: Agent.ID.make("build") })
    const child = yield* sessions.create({ parentID: root.id, title: "Child" })
    const file = ensembleStateFile()
    yield* Effect.sync(() =>
      writeEnsembleState({ models: ["test/strong", "test/cheap"], leader: "test/strong", chatroom: true }, file),
    )
    const triggerPrompt = (sessionID: Session.ID) =>
      hooks.trigger("session", "prompt", {
        sessionID,
        messageID: SessionMessage.ID.create(),
        prompt: { text: "continue" },
        delivery: "steer",
      })
    const roster = (sessionID: Session.ID) =>
      context.session.instructions.entry.list({ sessionID }).pipe(
        Effect.map((entries) => entries.find((entry) => entry.key === "ensemble.team")),
      )
    const trigger = (sessionID: Session.ID) =>
      hooks.trigger("session", "context", {
        sessionID,
        agent: Agent.ID.make("build"),
        model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("strong") }),
        system: [],
        messages: [],
        tools: { [SubagentTool.name]: { description: "Delegate work.", input: {} } },
        options: {},
      })

    yield* Effect.gen(function* () {
      const rootTools = (yield* trigger(root.id)).tools
      const description = rootTools[SubagentTool.name]!.description
      expect(description).toContain("Delegate work.")
      expect(description).toContain("- reviewer: Deep reviewer")
      expect(description).toContain("test/strong (leader — you) — Strong Model")
      expect(description).toContain("test/cheap (teammate) — Cheap Model")
      expect(description).toContain("do not wait for the user to tell you to use your teammates or to ask for help")
      expect(description).toContain("route the hard work")
      expect(description).toContain("to the lighter or faster models")

      const childTools = (yield* trigger(child.id)).tools
      expect(childTools[SubagentTool.name]!.description).not.toContain("Ensemble mode is on")
      expect(yield* roster(child.id)).toBeUndefined()

      // Prompting syncs the durable roster entry for the root session before the next step reads instructions.
      yield* triggerPrompt(root.id)
      const initialRoster = yield* roster(root.id)
      expect(initialRoster?.value).toContain("- test/strong (leader — you)")
      expect(initialRoster?.value).toContain("- test/cheap (teammate)")
      expect(yield* roster(child.id)).toBeUndefined()

      // Mid-chat model replacement updates the durable roster and the dynamic tool description together.
      yield* Effect.sync(() =>
        writeEnsembleState({ models: ["test/strong", "test/fast"], leader: "test/strong", chatroom: true }, file),
      )
      yield* triggerPrompt(root.id)
      const replaced = yield* roster(root.id)
      expect(replaced?.value).toContain("- test/fast (teammate)")
      expect(replaced?.value).not.toContain("test/cheap")
      const updatedDescription = (yield* trigger(root.id)).tools[SubagentTool.name]!.description
      expect(updatedDescription).toContain("test/fast")
      expect(updatedDescription).not.toContain("test/cheap")

      // A step after an out-of-band ensemble change also refreshes the roster.
      yield* Effect.sync(() =>
        writeEnsembleState({ models: ["test/strong"], leader: "test/strong", chatroom: true }, file),
      )
      yield* hooks.trigger("session", "experimental.step", { sessionID: root.id, first: true, messages: [] })
      const stepped = yield* roster(root.id)
      expect(stepped?.value).toContain("- test/strong (leader — you)")
      expect(stepped?.value).not.toContain("test/fast")

      // Clearing the team removes the entry so stale teammates are no longer presented.
      yield* Effect.sync(() => writeEnsembleState({ models: [], chatroom: true }, file))
      yield* triggerPrompt(root.id)
      expect(yield* roster(root.id)).toBeUndefined()
    }).pipe(Effect.ensuring(Effect.sync(() => fs.rmSync(file, { force: true }))))
  }),
)
