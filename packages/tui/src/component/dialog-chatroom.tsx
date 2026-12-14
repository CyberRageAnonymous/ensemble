import { createEffect, createMemo, For, on, Show } from "solid-js"
import { RGBA, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useData } from "../context/data"
import { useTheme } from "../context/theme"
import { useConfig } from "../config"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { getScrollAcceleration } from "../util/scroll"
import { Locale } from "../util/locale"
import { DIALOG_INSET, DialogBleed, DialogFooter, DialogHeader, DialogLayout } from "../ui/dialog"
import { SplitBorder } from "../ui/border"
import { collectRoomEntries, loadRoomFamily, roomAccent, sessionRoot } from "../util/chatroom"
import { useEnsembleTeam } from "../ensemble-team"

export function DialogChatRoom(props: { sessionID: string }) {
  const data = useData()
  const team = useEnsembleTeam()
  const theme = useTheme().surface("dialog")
  const overlay = useTheme()
  const config = useConfig().data
  const dimensions = useTerminalDimensions()
  const maxHeight = createMemo(() => Math.max(8, Math.floor(dimensions().height * 0.6)))
  let scroll: ScrollBoxRenderable | undefined

  const rootID = createMemo(() => sessionRoot((id) => data.session.get(id), props.sessionID))
  const entries = createMemo(() => {
    const root = rootID()
    if (!root) return []
    return collectRoomEntries({
      sessions: data.session.list(),
      get: (id) => data.session.get(id),
      listMessages: (id) => data.session.message.list(id),
      rootID: root,
    })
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
        true,
      )
    }),
  )

  useKeyboard((event) => {
    if (!scroll) return
    if (event.name === "up" || event.name === "k") return scroll.scrollBy(-1)
    if (event.name === "down" || event.name === "j") return scroll.scrollBy(1)
    if (event.name === "pageup") return scroll.scrollBy(-maxHeight())
    if (event.name === "pagedown") return scroll.scrollBy(maxHeight())
    if (event.name === "home") return scroll.scrollTo(0)
    if (event.name === "end") return scroll.scrollTo(scroll.scrollHeight)
  })

  return (
    <DialogLayout
      header={
        <DialogHeader
          titleView={
            <box flexDirection="row" gap={2} flexShrink={0}>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
                Chat room
              </text>
              <text fg={theme.text.muted} wrapMode="none">
                {entries().length} messages
              </text>
              <Show when={team().chatroom === false}>
                <text fg={theme.text.muted} wrapMode="none">
                  off
                </text>
              </Show>
            </box>
          }
        />
      }
      legacyFooter={<DialogFooter actions={{ secondary: [{ title: "scroll", key: "j/k ↑/↓" }] }} />}
    >
      <DialogBleed>
        <scrollbox
          ref={(element: ScrollBoxRenderable) => (scroll = element)}
          maxHeight={maxHeight()}
          contentOptions={{ minHeight: 0 }}
          backgroundColor={overlay.background.raised.high}
          scrollbarOptions={{ visible: false }}
          scrollAcceleration={getScrollAcceleration(config)}
        >
          <box paddingLeft={DIALOG_INSET} paddingRight={DIALOG_INSET} paddingTop={1} paddingBottom={1} gap={1}>
            <Show when={entries().length > 0} fallback={<text fg={theme.text.muted}>No room messages yet</text>}>
              <For each={entries()}>
                {(entry) => {
                  const accent = RGBA.fromHex(roomAccent(entry.senderID, rootID() ?? entry.senderID))
                  return (
                    <box
                      border={["left"]}
                      customBorderChars={SplitBorder.customBorderChars}
                      borderColor={accent}
                      paddingLeft={1}
                      paddingRight={1}
                      flexDirection="column"
                    >
                      <text wrapMode="none">
                        <span style={{ fg: accent, attributes: TextAttributes.BOLD }}>{entry.label}</span>
                        <span style={{ fg: theme.text.muted }}> · {Locale.time(entry.time)}</span>
                      </text>
                      <text fg={theme.text.base}>{entry.body}</text>
                    </box>
                  )
                }}
              </For>
            </Show>
          </box>
        </scrollbox>
      </DialogBleed>
    </DialogLayout>
  )
}
