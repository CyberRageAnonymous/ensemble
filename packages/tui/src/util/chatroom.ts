import type { SessionInfo, SessionMessageInfo } from "@opencode/client"

export type RoomEntry = {
  label: string
  senderID: string
  body: string
  time: number
  sessionID: string
  messageID: string
}

export function parseRoomMessage(text: string): Omit<RoomEntry, "time" | "sessionID" | "messageID"> | undefined {
  const match = text.match(
    /^\[ensemble room\] (.+?) \(([^)]+)\) wrote:\n\n([\s\S]*?)(?:\n\nReply with the ensemble_room tool|$)/,
  )
  if (!match) return undefined
  return { label: match[1], senderID: match[2], body: match[3].trim() }
}

export function roomSnippet(text: string) {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > 90 ? `${line.slice(0, 89)}…` : line
}

export function sessionRoot(get: (id: string) => SessionInfo | undefined, id: string) {
  let info = get(id)
  const seen = new Set<string>()
  while (info?.parentID && !seen.has(info.id)) {
    seen.add(info.id)
    info = get(info.parentID)
  }
  return info?.id
}

// One post lands as a copy in every recipient's transcript; keep the earliest copy only.
export function collectRoomEntries(input: {
  sessions: readonly SessionInfo[]
  get: (id: string) => SessionInfo | undefined
  listMessages: (id: string) => readonly SessionMessageInfo[]
  rootID: string
}): RoomEntry[] {
  const byKey = new Map<string, RoomEntry>()
  for (const info of input.sessions) {
    if (sessionRoot(input.get, info.id) !== input.rootID) continue
    for (const message of input.listMessages(info.id)) {
      if (!("content" in message)) continue
      for (const part of message.content) {
        if (part.type !== "text") continue
        const parsed = parseRoomMessage(part.text)
        if (!parsed) continue
        const key = `${parsed.senderID}|${parsed.body}`
        const prev = byKey.get(key)
        if (!prev || message.time.created < prev.time)
          byKey.set(key, { ...parsed, time: message.time.created, sessionID: info.id, messageID: message.id })
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.time - b.time)
}
