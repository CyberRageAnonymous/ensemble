import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import { parseTodos, sessionTodos, todoMarker } from "../../src/util/todo"

describe("parseTodos", () => {
  test("keeps dependency map metadata and tolerates older or malformed entries", () => {
    expect(
      parseTodos([
        {
          id: "recon",
          content: "Recon",
          status: "completed",
          owner: "Scout",
          model: "provider/fast",
          estimate: "15m",
        },
        { content: "Exploit", status: "in_progress", dependsOn: "recon", estimate: 45 },
        { content: "Report", status: "pending", dependsOn: ["web", "api"] },
        { content: "Bad status", status: "weird" },
        null,
        { content: "", status: "pending" },
        { content: 42, status: "pending" },
      ]),
    ).toEqual([
      {
        id: "recon",
        content: "Recon",
        status: "completed",
        owner: "Scout",
        model: "provider/fast",
        estimate: "15m",
      },
      { content: "Exploit", status: "in_progress", dependsOn: ["recon"], estimate: 45 },
      { content: "Report", status: "pending", dependsOn: ["web", "api"] },
      { content: "Bad status", status: "pending" },
    ])
  })

  test("ignores non-finite estimates and empty dependency lists", () => {
    expect(
      parseTodos([
        { content: "A", status: "pending", estimate: Number.NaN, dependsOn: [] },
        { content: "B", status: "pending", estimate: Number.POSITIVE_INFINITY, dependsOn: " , " },
      ]),
    ).toEqual([
      { content: "A", status: "pending" },
      { content: "B", status: "pending" },
    ])
  })
})

describe("sessionTodos", () => {
  test("uses the latest completed todowrite before the revert boundary", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "user" as const,
        text: "plan",
        time: { created: 1 },
      },
      {
        id: "msg_2",
        type: "assistant" as const,
        agent: "build",
        model: { providerID: "provider", id: "first" },
        content: [
          {
            type: "tool" as const,
            id: "tool_1",
            name: "todowrite",
            state: {
              status: "completed" as const,
              input: { todos: [{ id: "a", content: "First", status: "in_progress", estimate: "1h" }] },
              content: [{ type: "text" as const, text: "Plan updated" }],
            },
            time: { created: 2, completed: 3 },
          },
        ],
        time: { created: 2 },
      },
      {
        id: "msg_3",
        type: "assistant" as const,
        agent: "build",
        model: { providerID: "provider", id: "first" },
        content: [
          {
            type: "tool" as const,
            id: "tool_2",
            name: "todowrite",
            state: {
              status: "completed" as const,
              input: {
                todos: [
                  { id: "a", content: "First", status: "completed", estimate: "1h" },
                  { id: "b", content: "Second", status: "pending", dependsOn: ["a"], model: "provider/fast" },
                ],
              },
              content: [{ type: "text" as const, text: "Plan updated" }],
            },
            time: { created: 4, completed: 5 },
          },
        ],
        time: { created: 4 },
      },
    ]
    expect(sessionTodos(messages)).toEqual([
      { id: "a", content: "First", status: "completed", estimate: "1h" },
      { id: "b", content: "Second", status: "pending", dependsOn: ["a"], model: "provider/fast" },
    ])
    expect(sessionTodos(messages, "msg_3")).toEqual([
      { id: "a", content: "First", status: "in_progress", estimate: "1h" },
    ])
    expect(sessionTodos(messages, "missing")).toHaveLength(2)
  })
})

test("todoMarker renders each status", () => {
  expect(todoMarker("completed")).toBe("[✓]")
  expect(todoMarker("in_progress")).toBe("[•]")
  expect(todoMarker("pending")).toBe("[ ]")
  expect(todoMarker("cancelled")).toBe("[-]")
  expect(todoMarker("completed", true)).toBe("[x]")
})
