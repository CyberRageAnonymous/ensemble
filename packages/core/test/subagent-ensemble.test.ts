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
    yield* SubagentTool.Plugin.effect(yield* PluginHost.make(plugins, "test"))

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
    }).pipe(Effect.ensuring(Effect.sync(() => fs.rmSync(file, { force: true }))))
  }),
)
