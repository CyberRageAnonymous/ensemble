import { createMemo, For, Show } from "solid-js"
import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useData } from "../context/data"
import { useTheme } from "../context/theme"
import { useConfig } from "../config"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { getScrollAcceleration } from "../util/scroll"
import { Locale } from "../util/locale"
import { DIALOG_INSET, DialogBleed, DialogFooter, DialogHeader, DialogLayout } from "../ui/dialog"
import { collectRoomEntries, sessionRoot } from "../util/chatroom"

export function DialogChatRoom(props: { sessionID: string }) {
  const data = useData()
  const theme = useTheme().surface("dialog")
  const overlay = useTheme()
  const config = useConfig().data
  const dimensions = useTerminalDimensions()
  const maxHeight = createMemo(() => Math.max(8, Math.floor(dimensions().height * 0.6)))
  let scroll: ScrollBoxRenderable | undefined

  const entries = createMemo(() => {
    const rootID = sessionRoot((id) => data.session.get(id), props.sessionID)
    if (!rootID) return []
    return collectRoomEntries({
      sessions: data.session.list(),
      get: (id) => data.session.get(id),
      listMessages: (id) => data.session.message.list(id),
      rootID,
    })
  })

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
            <text attributes={TextAttributes.BOLD} fg={theme.text.base} flexShrink={0}>
              Chat room
            </text>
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
          <box paddingLeft={DIALOG_INSET} paddingRight={DIALOG_INSET} paddingTop={1} paddingBottom={1}>
            <Show
              when={entries().length > 0}
              fallback={<text fg={theme.text.muted}>No room messages yet</text>}
            >
              <For each={entries()}>
                {(entry) => (
                  <box flexDirection="column" paddingBottom={1}>
                    <text fg={theme.text.muted} wrapMode="none">
                      {entry.label} · {Locale.time(entry.time)}
                    </text>
                    <text fg={theme.text.base}>{entry.body}</text>
                  </box>
                )}
              </For>
            </Show>
          </box>
        </scrollbox>
      </DialogBleed>
    </DialogLayout>
  )
}
