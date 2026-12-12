import { expect, test } from "bun:test"
import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import { collectRoomEntries, isRoomMessage, sessionRoot } from "./chatroom"

const note = (senderID: string, label: string, body: string) =>
  `[ensemble room] ${label} (${senderID}) wrote:\n\n${body}\n\nReply with the ensemble_room tool (to="${senderID}") only if you have information that helps; do not acknowledge receipt. Otherwise treat this as background information and continue your current work; it is not a new user task.`

function fake(id: string, parentID?: string, model?: string) {
  const [providerID, modelID] = (model ?? "opencode/big-pickle").split("/") as [string, string]
  return { id, parentID, model: { providerID, id: modelID } } as unknown as SessionInfo
}

function userMsg(id: string, text: string, created: number) {
  return { id, type: "user", text, time: { created } } as unknown as SessionMessageInfo
}

test("collects room notes from user messages and dedupes recipient copies", () => {
  const leader = fake("leader", undefined, "opencode/big-pickle")
  const workerA = fake("worker-a", "leader", "opencode/deepseek-v4.1-flash-free")
  const workerB = fake("worker-b", "leader", "opencode/muse-ember-1.1-free")
  const outsider = fake("outsider", undefined, "opencode/big-pickle")
  const sessions = [leader, workerA, workerB, outsider]
  const messages = new Map<string, SessionMessageInfo[]>([
    [
      "leader",
      [
        userMsg("m1", note("worker-a", "general on opencode/deepseek-v4.1-flash-free", "what is the word for alpha.txt?"), 200),
        userMsg("m2", "a normal user message", 300),
      ],
    ],
    ["worker-a", [userMsg("m3", note("worker-a", "general on opencode/deepseek-v4.1-flash-free", "what is the word for alpha.txt?"), 210)]],
    ["worker-b", [userMsg("m4", note("worker-a", "general on opencode/deepseek-v4.1-flash-free", "what is the word for alpha.txt?"), 220)]],
    ["outsider", [userMsg("m5", note("worker-a", "general on opencode/deepseek-v4.1-flash-free", "what is the word for alpha.txt?"), 100)]],
  ])
  const entries = collectRoomEntries({
    sessions,
    get: (id) => sessions.find((s) => s.id === id),
    listMessages: (id) => messages.get(id) ?? [],
    rootID: "leader",
  })
  expect(entries).toHaveLength(1)
  expect(entries[0].body).toBe("what is the word for alpha.txt?")
  expect(entries[0].time).toBe(200)
  expect(entries[0].sessionID).toBe("leader")
  expect(entries[0].messageID).toBe("m1")
  expect(isRoomMessage(messages.get("leader")![0])).toBe(true)
  expect(isRoomMessage(messages.get("leader")![1])).toBe(false)
  expect(sessionRoot((id) => sessions.find((s) => s.id === id), "worker-b")).toBe("leader")
})
