import type { SessionInfo, SessionMessageInfo } from "@opencode/client"

export type RoomEntry = {
  label: string
  senderID: string
  body: string
  time: number
  sessionID: string
  messageID: string
}

export function messageRoomText(message: SessionMessageInfo): string | undefined {
  if (message.type === "user") return message.text
  if (!("content" in message)) return undefined
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
}

export function isRoomMessage(message: SessionMessageInfo) {
  return message.type === "user" && message.text.startsWith("[ensemble room]")
}

const WORKER_ACCENTS = ["#38bdf8", "#34d399", "#fbbf24", "#f472b6", "#60a5fa", "#a78bfa"]

export function roomAccent(senderID: string, rootID: string) {
  if (senderID === rootID) return "#8b5cf6"
  let hash = 0
  for (const ch of senderID) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return WORKER_ACCENTS[hash % WORKER_ACCENTS.length]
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

export type RoomDataLike = {
  list: () => readonly SessionInfo[]
  get: (id: string) => SessionInfo | undefined
  sync: (id: string, options?: { children?: boolean }) => Promise<unknown>
  messageSync: (id: string) => Promise<unknown>
  messageMore: (id: string) => boolean
  messageLoadMore: (id: string) => Promise<unknown>
}

// The store only holds the newest page per session after a reopen, so older room
// notes look gone even though they are still in the transcripts. Pull every
// family session in and page back through the rest.
export async function loadRoomFamily(data: RoomDataLike, rootID: string, full = false) {
  await data.sync(rootID, { children: true }).catch(() => {})
  const ids = data
    .list()
    .filter((info) => sessionRoot(data.get, info.id) === rootID)
    .map((info) => info.id)
  if (!ids.includes(rootID)) ids.unshift(rootID)
  for (const id of ids) {
    await data.messageSync(id).catch(() => {})
    if (!full) continue
    let guard = 0
    while (data.messageMore(id) && guard++ < 50) {
      await data.messageLoadMore(id).catch(() => {})
    }
  }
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
      const text = messageRoomText(message)
      if (!text) continue
      const parsed = parseRoomMessage(text)
      if (!parsed) continue
      const key = `${parsed.senderID}|${parsed.body}`
      const prev = byKey.get(key)
      if (!prev || message.time.created < prev.time)
        byKey.set(key, { ...parsed, time: message.time.created, sessionID: info.id, messageID: message.id })
    }
  }
  return [...byKey.values()].sort((a, b) => a.time - b.time)
}
