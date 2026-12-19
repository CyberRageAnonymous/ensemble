import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, For, on, Show } from "solid-js"
import { RGBA } from "@opentui/core"
import { useEnsembleTeam } from "../../ensemble-team"
import { collectRoomEntries, loadRoomFamily, roomAccent, roomSnippet, sessionRoot } from "../../util/chatroom"
import { DialogChatRoom } from "../../component/dialog-chatroom"
import { useData } from "../../context/data"

export function SidebarChatRoom(props: { context: Plugin.Context; sessionID: string }) {
  const theme = props.context.theme
  const data = useData()
  const team = useEnsembleTeam()
  const session = createMemo(() => props.context.data.session.get(props.sessionID))
  const rootID = createMemo(() => {
    const current = session()
    return current ? sessionRoot((id) => props.context.data.session.get(id), current.id) : undefined
  })

  const entries = createMemo(() => {
    const root = rootID()
    if (!root) return []
    return collectRoomEntries({
      sessions: props.context.data.session.list(),
      get: (id) => props.context.data.session.get(id),
      listMessages: (id) => props.context.data.session.message.list(id),
      rootID: root,
    }).slice(-8)
  })

  createEffect(
    on(rootID, (root) => {
      if (!root) return
      void loadRoomFamily(
        {
          list: () => data.session.list(),
          get: (id) => data.session.get(id),
          sync: (id, options) => data.session.sync(id, options),
          messageSync: (id) => data.session.message.sync(id),
          messageMore: (id) => data.session.message.more(id),
          messageLoadMore: (id) => data.session.message.loadMore(id),
        },
        root,
        false,
      )
    }),
  )

  return (
    <Show when={team().models.length > 0}>
      <box
        onMouseUp={() => {
          props.context.ui.dialog.show(() => <DialogChatRoom sessionID={props.sessionID} />)
          props.context.ui.dialog.set({ size: "large", centered: true })
        }}
      >
        <text fg={theme.text.muted}>
          <b>CHAT ROOM</b>
        </text>
        <Show
          when={entries().length > 0}
          fallback={<text fg={theme.text.muted}>{team().chatroom === false ? "off" : "No room messages yet"}</text>}
        >
          <For each={entries()}>
            {(entry) => (
              <box flexDirection="row" gap={1} minWidth={0}>
                <text fg={RGBA.fromHex(roomAccent(entry.senderID, rootID() ?? entry.senderID))} wrapMode="none">
                  ●
                </text>
                <box flexDirection="column" flexGrow={1} minWidth={0}>
                  <text fg={theme.text.muted} wrapMode="none">
                    {entry.label}
                  </text>
                  <text fg={theme.text.base} wrapMode="none" truncate flexShrink={1}>
                    {roomSnippet(entry.body)}
                  </text>
                </box>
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
