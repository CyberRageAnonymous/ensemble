import { describe, expect, test } from "bun:test"
import type { SessionInfo, SessionMessageAssistant, SessionMessageInfo, SessionMessageAssistantTool } from "@opencode/client"
import { activeTool, missionWorkers, sessionElapsed, sessionTokens } from "../../src/util/mission-control"
import { session } from "../fixture/local"

function assistant(id: string, content: SessionMessageAssistant["content"]): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "provider", id: "first" },
    content,
    time: { created: 1 },
  }
}

function tool(id: string, name: string, state: "running" | "streaming" | "completed"): SessionMessageAssistantTool {
  if (state === "running")
    return {
      type: "tool",
      id,
      name,
      state: { status: "running", input: {}, metadata: {} },
      time: { created: 1 },
    }
  if (state === "streaming")
    return { type: "tool", id, name, state: { status: "streaming", input: "{}" }, time: { created: 1 } }
  return {
    type: "tool",
    id,
    name,
    state: { status: "completed", input: {}, content: [{ type: "text", text: "done" }] },
    time: { created: 1, completed: 2 },
  }
}

describe("sessionTokens", () => {
  test("counts input, output, reasoning and cache tokens", () => {
    const info = session("root")
    info.tokens = {
      input: 100,
      output: 20,
      reasoning: 5,
      cache: { read: 7, write: 3 },
    }
    expect(sessionTokens(info)).toBe(135)
  })
})

describe("sessionElapsed", () => {
  test("measures the current run from the latest busy start", () => {
    const info = session("root")
    info.time.busy = 1_000
    expect(sessionElapsed(info, 5_000)).toBe(4_000)
  })

  test("measures a finished run between busy start and idle", () => {
    const info = session("root")
    info.time.busy = 1_000
    info.time.idle = 4_500
    expect(sessionElapsed(info, 9_000)).toBe(3_500)
  })

  test("treats a busy start after an old idle as the current run", () => {
    const info = session("root")
    info.time.idle = 1_000
    info.time.busy = 2_000
    expect(sessionElapsed(info, 5_000)).toBe(3_000)
  })

  test("does not go negative when the clock is behind busy", () => {
    const info = session("root")
    info.time.busy = 5_000
    expect(sessionElapsed(info, 4_000)).toBe(0)
  })

  test("returns undefined without a busy timestamp", () => {
    expect(sessionElapsed(session("root"), 5_000)).toBeUndefined()
  })
})

describe("activeTool", () => {
  test("returns the canonical name of the latest running or streaming tool", () => {
    const messages = [
      assistant("msg_1", [tool("call_bash", "bash", "running")]),
      userMessage("msg_2"),
    ]
    expect(activeTool(messages)).toBe("shell")
    expect(activeTool([assistant("msg_3", [tool("call_stream", "read", "streaming")])])).toBe("read")
  })

  test("ignores completed tools and earlier assistant turns", () => {
    const messages = [
      assistant("msg_1", [tool("call_old", "bash", "running")]),
      assistant("msg_2", [tool("call_done", "read", "completed")]),
    ]
    expect(activeTool(messages)).toBeUndefined()
    expect(activeTool([])).toBeUndefined()
  })
})

function userMessage(id: string): SessionMessageInfo {
  return { id, type: "user", text: "hi", time: { created: 1 } }
}

describe("missionWorkers", () => {
  test("lists the session family with leader first, running before idle, and newest idle first", () => {
    const now = 10_000
    const root = session("root", { providerID: "provider", id: "first" }, "build")
    root.title = "Ship mission control"
    root.time = { created: 1, updated: 1, busy: 2_000 }
    root.cost = 1.25
    root.tokens = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } }

    const idleOlder = session("idle-older", { providerID: "provider", id: "second" }, "explore")
    idleOlder.title = "Older idle"
    idleOlder.time = { created: 2, updated: 4_000, busy: 3_000, idle: 5_000 }

    const idleNewer = session("idle-newer", { providerID: "provider", id: "third" }, "reviewer")
    idleNewer.title = "Newer idle"
    idleNewer.time = { created: 3, updated: 7_000 }

    const child = session("child", { providerID: "provider", id: "first" }, "explore")
    child.title = "Running child"
    child.time = { created: 4, updated: 6_000, busy: 8_000 }

    const infos = new Map<string, SessionInfo>([
      [root.id, root],
      [idleOlder.id, idleOlder],
      [idleNewer.id, idleNewer],
      [child.id, child],
    ])
    const workers = missionWorkers({
      sessionID: "root",
      family: ["root", "idle-older", "idle-newer", "child", "missing"],
      get: (id) => infos.get(id),
      status: (id) => (id === "root" || id === "child" ? "running" : "idle"),
      messages: (id) =>
        id === "root"
          ? [assistant("msg_1", [tool("call_bash", "bash", "running")])]
          : [assistant("msg_2", [tool("call_read", "read", "running")])],
      now,
    })

    expect(workers.map((worker) => worker.id)).toEqual(["root", "child", "idle-newer", "idle-older"])
    expect(workers[0]).toEqual({
      id: "root",
      agent: "Build",
      title: "Ship mission control",
      model: "provider/first",
      status: "running",
      tokens: 120,
      cost: 1.25,
      tool: "shell",
      elapsed: 8_000,
      leader: true,
    })
    expect(workers[1]).toMatchObject({
      agent: "Explore",
      status: "running",
      tool: "read",
      elapsed: 2_000,
      leader: false,
    })
    expect(workers[2]).toMatchObject({ status: "idle", tool: undefined, elapsed: undefined })
    expect(workers[3]).toMatchObject({ status: "idle", tool: undefined, elapsed: 2_000 })
  })

  test("keeps the session itself in front when the family does not include it", () => {
    const root = session("root")
    root.title = undefined
    const workers = missionWorkers({
      sessionID: "root",
      family: [],
      get: (id) => (id === "root" ? root : undefined),
      status: () => "idle",
      messages: () => [],
      now: 0,
    })
    expect(workers).toHaveLength(1)
    expect(workers[0]).toMatchObject({
      id: "root",
      title: `New session - ${new Date(0).toISOString()}`,
      model: undefined,
      tool: undefined,
      leader: true,
    })
  })
})
