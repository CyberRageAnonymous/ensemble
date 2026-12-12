import { Plugin } from "@opencode/plugin/tui"
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { contextUsage } from "../../util/session"
import { useEnsembleTeam } from "../../ensemble-team"
import { Spinner } from "../../component/spinner"

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
})

export function SidebarContext(props: { context: Plugin.Context; sessionID: string }) {
  const theme = props.context.theme
  const msg = createMemo(() => props.context.data.session.message.list(props.sessionID))
  const session = createMemo(() => props.context.data.session.get(props.sessionID))
  const cost = createMemo(() => props.context.data.session.cost(props.sessionID))

  const state = createMemo(() =>
    contextUsage(msg(), props.context.data.location.model.list(session()?.location), session()?.revert?.messageID),
  )

  const team = useEnsembleTeam()
  const teamModels = createMemo(() => [...new Set(team().models)])
  const rootOf = (id: string) => {
    let info = props.context.data.session.get(id)
    const seen = new Set<string>()
    while (info?.parentID && !seen.has(info.id)) {
      seen.add(info.id)
      info = props.context.data.session.get(info.parentID)
    }
    return info?.id
  }
  const runningModels = createMemo(() => {
    const current = session()
    const counts = new Map<string, number>()
    if (!current) return counts
    const data = props.context.data
    const root = rootOf(current.id)
    for (const info of data.session.list()) {
      if (rootOf(info.id) !== root || data.session.status(info.id) !== "running" || !info.model) continue
      const ref = `${info.model.providerID}/${info.model.id}`
      counts.set(ref, (counts.get(ref) ?? 0) + 1)
    }
    return counts
  })
  const activeModels = createMemo(() => teamModels().filter((ref) => runningModels().has(ref)).length)

  // The spinner beside the chat room line turns while room traffic is fresh (30s from the last
  // [ensemble room] note in any family session), so the user can see the room is actually alive.
  const [now, setNow] = createSignal(Date.now())
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const roomLatest = createMemo(() => {
    if (teamModels().length === 0) return undefined
    const current = session()
    if (!current) return undefined
    const root = rootOf(current.id)
    let latest: number | undefined
    for (const info of props.context.data.session.list()) {
      if (rootOf(info.id) !== root) continue
      for (const message of props.context.data.session.message.list(info.id)) {
        if (!("content" in message)) continue
        for (const part of message.content) {
          if (part.type !== "text" || !part.text.includes("[ensemble room]")) continue
          if (latest === undefined || message.time.created > latest) latest = message.time.created
        }
      }
    }
    return latest
  })
  const roomSpin = createMemo(() => {
    const latest = roomLatest()
    return latest !== undefined && now() - latest < 30_000
  })

  return (
    <Show when={state() || cost() > 0 || teamModels().length > 0}>
      <box>
        <text fg={theme.text.base}>
          <b>Context</b>
        </text>
      <Show when={state() || cost() > 0}>
        <Show when={state()}>
          {(value) => (
            <>
              <text fg={theme.text.muted}>{value().tokens.toLocaleString()} tokens</text>
              <Show when={value().percent !== undefined}>
                <text fg={theme.text.muted}>{value().percent}% used</text>
              </Show>
            </>
          )}
        </Show>
        <Show when={cost() > 0}>
          <text fg={theme.text.muted}>{money.format(cost())} spent</text>
        </Show>
      </Show>
      <Show when={teamModels().length > 0}>
        <box flexDirection="row" gap={1}>
          <Show when={roomSpin()}>
            <Spinner />
          </Show>
          <text fg={theme.text.muted}>Chat room: {team().chatroom === false ? "off" : "on"}</text>
        </box>
        <text fg={theme.text.muted}>
          Models: {activeModels()}/{teamModels().length} running
        </text>
      </Show>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "opencode.sidebar.context",
  setup(context) {
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <SidebarContext context={context} sessionID={props.sessionID} />,
    })
  },
})
