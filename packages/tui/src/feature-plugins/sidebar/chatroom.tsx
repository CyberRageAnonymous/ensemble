import { Plugin } from "@opencode/plugin/tui"
import { createMemo, For, Show } from "solid-js"
import { useEnsembleTeam } from "../../ensemble-team"
import { collectRoomEntries, roomSnippet, sessionRoot } from "../../util/chatroom"
import { DialogChatRoom } from "../../component/dialog-chatroom"

export function SidebarChatRoom(props: { context: Plugin.Context; sessionID: string }) {
  const theme = props.context.theme
  const team = useEnsembleTeam()
  const session = createMemo(() => props.context.data.session.get(props.sessionID))

  const entries = createMemo(() => {
    const current = session()
    if (!current) return []
    const rootID = sessionRoot((id) => props.context.data.session.get(id), current.id)
    if (!rootID) return []
    return collectRoomEntries({
      sessions: props.context.data.session.list(),
      get: (id) => props.context.data.session.get(id),
      listMessages: (id) => props.context.data.session.message.list(id),
      rootID,
    }).slice(-8)
  })

  return (
    <Show when={team().models.length > 0}>
      <box
        onMouseUp={() => {
          props.context.ui.dialog.show(() => <DialogChatRoom sessionID={props.sessionID} />)
          props.context.ui.dialog.set({ size: "large", centered: true })
        }}
      >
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
                  {roomSnippet(entry.body)}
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
