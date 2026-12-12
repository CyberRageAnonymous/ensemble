import { Plugin } from "@opencode/plugin/tui"
import { createMemo, For, Show } from "solid-js"
import { useEnsembleTeam } from "../../ensemble-team"

type RoomEntry = {
  label: string
  senderID: string
  body: string
  time: number
}

function parseRoom(text: string): Omit<RoomEntry, "time"> | undefined {
  const match = text.match(/^\[ensemble room\] (.+?) \(([^)]+)\) wrote:\n\n([\s\S]*?)(?:\n\nReply with the ensemble_room tool|$)/)
  if (!match) return undefined
  return { label: match[1], senderID: match[2], body: match[3].trim() }
}

function snippet(text: string) {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > 90 ? `${line.slice(0, 89)}…` : line
}

export function SidebarChatRoom(props: { context: Plugin.Context; sessionID: string }) {
  const theme = props.context.theme
  const team = useEnsembleTeam()
  const session = createMemo(() => props.context.data.session.get(props.sessionID))

  const rootOf = (id: string) => {
    let info = props.context.data.session.get(id)
    const seen = new Set<string>()
    while (info?.parentID && !seen.has(info.id)) {
      seen.add(info.id)
      info = props.context.data.session.get(info.parentID)
    }
    return info?.id
  }

  const entries = createMemo<RoomEntry[]>(() => {
    const current = session()
    if (!current) return []
    const root = rootOf(current.id)
    const byKey = new Map<string, RoomEntry>()
    for (const info of props.context.data.session.list()) {
      if (rootOf(info.id) !== root) continue
      for (const message of props.context.data.session.message.list(info.id)) {
        if (!("content" in message)) continue
        for (const part of message.content) {
          if (part.type !== "text") continue
          const parsed = parseRoom(part.text)
          if (!parsed) continue
          const key = `${parsed.senderID}|${parsed.body}`
          const prev = byKey.get(key)
          if (!prev || message.time.created < prev.time) byKey.set(key, { ...parsed, time: message.time.created })
        }
      }
    }
    return [...byKey.values()].sort((a, b) => a.time - b.time).slice(-8)
  })

  return (
    <Show when={team().models.length > 0}>
      <box>
        <text fg={theme.text.base}>
          <b>Chat room</b>
        </text>
        <Show
          when={entries().length > 0}
          fallback={<text fg={theme.text.muted}>{team().chatroom === false ? "off" : "No room messages yet"}</text>}
        >
          <For each={entries()}>
            {(entry) => (
              <box flexDirection="column">
                <text fg={theme.text.muted} wrapMode="none">
                  {entry.label}
                </text>
                <text fg={theme.text.base} wrapMode="none">
                  {snippet(entry.body)}
                </text>
              </box>
            )}
          </For>
        </Show>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "opencode.sidebar.chatroom",
  setup(context) {
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <SidebarChatRoom context={context} sessionID={props.sessionID} />,
    })
  },
})
