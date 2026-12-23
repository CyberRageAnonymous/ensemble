/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import { DialogMissionControl } from "../../src/component/dialog-mission-control"
import { updateEnsembleTeam, useEnsembleTeam } from "../../src/ensemble-team"
import { ensembleStateFile } from "@opencode/util/ensemble-state"
import { model, renderLocal, session } from "../fixture/local"
import { createAppFixture } from "../fixture/app"
import { directory, json } from "../fixture/tui-client"
import { tmpdir } from "../fixture/fixture"

test("mission control shows live workers, plan, budget and room stream full screen", async () => {
  const now = Date.now()
  const root: SessionInfo = {
    ...session("root", { providerID: "provider", id: "first" }, "build"),
    title: "Ship mission control",
    cost: 1.25,
    tokens: { input: 1000, output: 500, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 5000, busy: now - 125_000 },
  }
  const child: SessionInfo = {
    ...session("child", { providerID: "provider", id: "first" }, "explore"),
    parentID: "root",
    title: "Scout subagent",
    cost: 0.75,
    tokens: { input: 200, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 2000, updated: 6000, busy: 3000, idle: 23_000 },
  }
  const rootMessages: SessionMessageInfo[] = [
    { id: "msg_user", type: "user", text: "Ship mission control", time: { created: 10 } },
    {
      id: "msg_root",
      type: "assistant",
      agent: "build",
      model: { providerID: "provider", id: "first" },
      content: [
        {
          type: "tool",
          id: "tool_todo",
          name: "todowrite",
          state: {
            status: "completed",
            input: {
              todos: [
                { id: "logo", content: "Fix logo", status: "completed", owner: "Build", estimate: "10m" },
                {
                  id: "mission",
                  content: "Ship mission control",
                  status: "in_progress",
                  dependsOn: ["logo"],
                  model: "provider/first",
                  owner: "TUI",
                  estimate: "1h",
                },
                { id: "release", content: "Release", status: "pending", dependsOn: ["mission"], estimate: "15m" },
              ],
            },
            content: [{ type: "text", text: "Plan updated" }],
          },
          time: { created: 11, completed: 12 },
        },
        {
          type: "tool",
          id: "tool_bash",
          name: "bash",
          state: { status: "running", input: { command: "bun test" }, metadata: {} },
          time: { created: 13 },
        },
      ],
      time: { created: 11 },
    },
  ]
  const childMessages: SessionMessageInfo[] = [
    {
      id: "msg_room",
      type: "user",
      text: "[ensemble room] Scout (child) wrote:\n\nFound the bug in the parser\n\nReply with the ensemble_room tool",
      time: { created: 30 },
    },
  ]
  const resetsAt = Date.parse("2026-12-31T00:00:00.000Z")
  const limits = {
    workspace: { id: "wrk_1", name: "Acme", usageURL: "https://opencode.ai/console/wrk_1" },
    go: {
      rolling: { percent: 10, limited: false, resetsAt },
      weekly: { percent: 20, limited: false, resetsAt },
      monthly: { percent: 30, limited: false, resetsAt },
    },
    budgets: [
      {
        id: "b1",
        limit: 50,
        spent: 0,
        scope: "each" as const,
        per: "model" as const,
        coverage: "models" as const,
        models: [{ providerID: "provider", modelID: "first", name: "first" }],
        vendors: [],
        picked: true,
        shared: false,
        resetsAt,
      },
    ],
  }
  await using state = await tmpdir()
  const stateFile = ensembleStateFile(state.path)
  const team = useEnsembleTeam()
  const previousTeam = team()
  updateEnsembleTeam(
    {
      models: ["provider/first"],
      leader: "provider/first",
      chatroom: true,
      pentest: true,
      scope: "app.example.com",
      authorization: "ACME-2026-0412",
      evidence: "evidence/acme",
      report: "reports/acme.md",
    },
    stateFile,
  )
  try {
    await using setup = await renderLocal({
      width: 120,
      height: 32,
      models: [model("first")],
      fetch: (url) => {
        if (url.pathname === "/api/session") {
          if (url.searchParams.get("parentID") === "root") return json({ data: [child], cursor: {} })
          return json({ data: [root, child], cursor: {} })
        }
        if (url.pathname === "/api/session/active") return json({ data: { root: "running" } })
        if (url.pathname === "/api/session/root") return json({ data: root })
        if (url.pathname === "/api/session/child") return json({ data: child })
        if (url.pathname === "/api/session/root/message")
          return json({ data: [...rootMessages].reverse(), cursor: {} })
        if (url.pathname === "/api/session/child/message")
          return json({ data: [...childMessages].reverse(), cursor: {} })
        if (url.pathname === "/api/experimental/usage/limits")
          return json({
            location: { directory, project: { id: "proj_test", directory, canonical: directory } },
            data: limits,
          })
      },
    })

    setup.dialog.replace(() => <DialogMissionControl sessionID="root" />, undefined, { size: "full" })
    await setup.waitForFrame(
      (frame) =>
        frame.includes("Mission control") &&
        frame.includes("Scout") &&
        frame.includes("Found the bug in the parser") &&
        frame.includes("Fix logo") &&
        frame.includes("provider/first: $50 left"),
    )
    const frame = setup.captureCharFrame()
    const lines = frame.replace(/\n$/, "").split("\n")

    // Full screen: the dialog border spans the terminal's first and last rows, with the header right inside it.
    expect(lines).toHaveLength(32)
    expect(lines[0]).toContain("─")
    expect(lines[0]).not.toContain("Mission control")
    expect(lines[1]).toContain("Mission control")
    expect(lines[31]).toContain("─")
    expect(lines[31]).not.toContain("Mission control")

    expect(frame).toContain("2 sessions · 1 running")
    expect(frame).toContain("Ensemble: 1 model · leader provider/first · chat room on · pentest on")
    expect(frame).toContain(
      "Scope: app.example.com · Authorization: ACME-2026-0412 · Evidence: evidence/acme · Report: reports/acme.md",
    )
    expect(frame).toContain("● running")
    expect(frame).toContain("○ idle")
    expect(frame).toContain("leader · Build: Ship mission control")
    expect(frame).toContain("Explore: Scout subagent")
    expect(frame).toContain("shell")
    expect(frame).toMatch(/2m \d+s/)
    expect(frame).toContain("20.0s")
    expect(frame).toContain("1/3 done")
    expect(frame).toContain("DAG 2 deps · critical path: Fix logo → Ship mission control → Release")
    expect(frame).toContain("ETA 1h 15m")
    expect(frame).toContain("[✓] Fix logo · owner Build · est 10m")
    expect(frame).toContain("[•] Ship mission control · after logo · model provider/first · owner TUI · est 1h")
    expect(frame).toContain("[ ] Release · after mission · est 15m")
    expect(frame).toContain("$2 spent")
    expect(frame).toContain("1.8K tokens · 2 sessions")
    expect(frame).toContain("Go: 5-hour 10% · Weekly 20% · Monthly 30%")
    expect(frame).toContain("provider/first: $50 left")
    expect(frame).toContain("Scout ·")
    expect(frame).toContain("Found the bug in the parser")
  } finally {
    updateEnsembleTeam(previousTeam, stateFile)
  }
})

test("/mission opens mission control full screen on the current session", async () => {
  const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
  const root: SessionInfo = {
    ...session("root", { providerID: "provider", id: "first" }, "build"),
    title: "Ship mission control",
  }
  await using setup = await createAppFixture({
    width: 100,
    height: 30,
    args: { sessionID: root.id },
    config: { animations: false, tabs: { mode: "off" }, experimental: { "new-designs": true } },
    fetch: (url) => {
      if (url.pathname === "/api/session")
        return json({ data: url.searchParams.get("parentID") ? [] : [root], cursor: {} })
      if (url.pathname === `/api/session/${root.id}`) return json({ data: root })
      if (url.pathname === `/api/session/${root.id}/message`)
        return json({
          data: [{ id: "msg_user", type: "user", text: "Help ship mission control", time: { created: 1 } }],
          cursor: {},
        })
      if ([`/api/session/${root.id}/inbox`, `/api/session/${root.id}/permission`].includes(url.pathname))
        return json({ data: [] })
      if (url.pathname === "/api/agent")
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/provider")
        return json({ location, data: [{ id: "provider", integrationID: "provider", name: "Provider" }] })
      if (url.pathname === "/api/model") return json({ location, data: [model("first")] })
      if (url.pathname === "/api/experimental/usage/limits") return json({ location, data: null })
      return undefined
    },
  })

  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Help ship mission control"))
  await setup.mockInput.typeText("/mission")
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) =>
      frame.includes("WORKERS") && frame.includes("Ship mission control") && frame.includes("No room messages yet"),
  )

  const frame = setup.captureCharFrame()
  const lines = frame.replace(/\n$/, "").split("\n")
  expect(lines).toHaveLength(30)
  expect(lines[0]).toContain("─")
  expect(lines[0]).not.toContain("Mission control")
  expect(lines[1]).toContain("Mission control")
  expect(frame).toContain("1 session · 0 running")
  expect(frame).toContain("No plan yet")
  expect(frame).toContain("No usage limits for this workspace")
}, 120000)
