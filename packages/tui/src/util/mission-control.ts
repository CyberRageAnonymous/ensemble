import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import { withTimestampedFallback } from "@opencode/util/session-title-fallback"
import { Locale } from "./locale"
import { canonicalToolName } from "./tool-display"

export type MissionWorker = {
  id: string
  agent: string
  title: string
  model?: string
  status: "running" | "idle"
  tokens: number
  cost: number
  tool?: string
  elapsed?: number
  leader: boolean
}

export function sessionTokens(info: SessionInfo) {
  return info.tokens.input + info.tokens.output + info.tokens.reasoning + info.tokens.cache.read + info.tokens.cache.write
}

/** How long the session's current execution has run, or how long its last one took. */
export function sessionElapsed(info: SessionInfo, now: number) {
  const busy = info.time.busy
  if (busy === undefined) return
  if (busy > (info.time.idle ?? -1)) return Math.max(0, now - busy)
  const idle = info.time.idle
  if (idle === undefined || idle < busy) return
  return idle - busy
}

/** The tool a running assistant message is currently executing, if any. */
export function activeTool(messages: readonly SessionMessageInfo[]) {
  const latest = messages.findLast((message) => message.type === "assistant")
  if (latest?.type !== "assistant") return
  const tool = latest.content.findLast(
    (part) => part.type === "tool" && (part.state.status === "streaming" || part.state.status === "running"),
  )
  if (tool?.type !== "tool") return
  return canonicalToolName(tool.name)
}

export function missionWorkers(input: {
  sessionID: string
  family: readonly string[]
  get: (id: string) => SessionInfo | undefined
  status: (id: string) => "running" | "idle"
  messages: (id: string) => readonly SessionMessageInfo[]
  now: number
}): MissionWorker[] {
  const ids = input.family.includes(input.sessionID) ? input.family : [input.sessionID, ...input.family]
  return ids
    .flatMap((id): MissionWorker[] => {
      const info = input.get(id)
      if (!info) return []
      const status = input.status(id)
      return [
        {
          id,
          agent: Locale.titlecase(info.agent ?? "subagent"),
          title: withTimestampedFallback(info),
          model: info.model ? `${info.model.providerID}/${info.model.id}` : undefined,
          status,
          tokens: sessionTokens(info),
          cost: info.cost,
          tool: status === "running" ? activeTool(input.messages(id)) : undefined,
          elapsed: sessionElapsed(info, input.now),
          leader: id === input.sessionID,
        },
      ]
    })
    .toSorted((a, b) => {
      if (a.leader !== b.leader) return a.leader ? -1 : 1
      if ((a.status === "running") !== (b.status === "running")) return a.status === "running" ? -1 : 1
      const updatedA = input.get(a.id)?.time.updated ?? 0
      const updatedB = input.get(b.id)?.time.updated ?? 0
      return updatedB - updatedA
    })
}
