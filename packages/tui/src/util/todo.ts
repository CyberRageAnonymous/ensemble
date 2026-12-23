import type {
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageToolStateCompleted,
} from "@opencode/client"
import { isRecord } from "./record"

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled"

export type Todo = {
  content: string
  status: TodoStatus
  id?: string
  dependsOn?: string[]
  model?: string
  owner?: string
  estimate?: string | number
}

const statuses = new Set<unknown>(["pending", "in_progress", "completed", "cancelled"])

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function dependencies(value: unknown) {
  if (Array.isArray(value)) {
    const items = value.map(text).filter((item): item is string => item !== undefined)
    return items.length > 0 ? items : undefined
  }
  if (typeof value === "string") {
    const items = value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
    return items.length > 0 ? items : undefined
  }
  return undefined
}

export function parseTodos(value: unknown): Todo[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.content !== "string" || !item.content) return []
    const id = text(item.id)
    const dependsOn = dependencies(item.dependsOn)
    const model = text(item.model)
    const owner = text(item.owner)
    const estimate =
      typeof item.estimate === "number" && Number.isFinite(item.estimate)
        ? item.estimate
        : text(item.estimate)
    return [
      {
        content: item.content,
        status: statuses.has(item.status) ? (item.status as TodoStatus) : "pending",
        ...(id === undefined ? {} : { id }),
        ...(dependsOn === undefined ? {} : { dependsOn }),
        ...(model === undefined ? {} : { model }),
        ...(owner === undefined ? {} : { owner }),
        ...(estimate === undefined ? {} : { estimate }),
      },
    ]
  })
}

export function todoMarker(status: TodoStatus, ascii = false) {
  if (status === "completed") return ascii ? "[x]" : "[✓]"
  if (status === "in_progress") return ascii ? "[>]" : "[•]"
  if (status === "cancelled") return "[-]"
  return "[ ]"
}

/** The current list is the input of the latest completed `todowrite` call before the revert boundary. */
export function sessionTodos(messages: ReadonlyArray<SessionMessageInfo>, boundary?: string): Todo[] {
  const boundaryIndex = boundary ? messages.findIndex((message) => message.id === boundary) : -1
  const tool = messages
    .slice(0, boundaryIndex === -1 ? messages.length : boundaryIndex)
    .flatMap((message) => (message.type === "assistant" ? message.content : []))
    .findLast(
      (item): item is SessionMessageAssistantTool & { state: SessionMessageToolStateCompleted } =>
        item.type === "tool" && item.name === "todowrite" && item.state.status === "completed",
    )
  return parseTodos(tool?.state.input.todos)
}
