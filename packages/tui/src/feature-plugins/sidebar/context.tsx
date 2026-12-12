import { Plugin } from "@opencode/plugin/tui"
import { createMemo, Show } from "solid-js"
import { contextUsage } from "../../util/session"
import { useEnsembleTeam } from "../../ensemble-team"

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
  const runningModels = createMemo(() => {
    const current = session()
    const counts = new Map<string, number>()
    if (!current) return counts
    const data = props.context.data
    const rootOf = (id: string) => {
      let info = data.session.get(id)
      const seen = new Set<string>()
      while (info?.parentID && !seen.has(info.id)) {
        seen.add(info.id)
        info = data.session.get(info.parentID)
      }
      return info?.id
    }
    const root = rootOf(current.id)
    for (const info of data.session.list()) {
      if (rootOf(info.id) !== root || data.session.status(info.id) !== "running" || !info.model) continue
      const ref = `${info.model.providerID}/${info.model.id}`
      counts.set(ref, (counts.get(ref) ?? 0) + 1)
    }
    return counts
  })
  const activeModels = createMemo(() => teamModels().filter((ref) => runningModels().has(ref)).length)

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
        <text fg={theme.text.muted}>Chat room: {team().chatroom === false ? "off" : "on"}</text>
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
