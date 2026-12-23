import { RGBA, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { analyzePlan, formatEstimate } from "@opencode/util/plan-graph"
import { withTimestampedFallback } from "@opencode/util/session-title-fallback"
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { useConfig } from "../config"
import { useData } from "../context/data"
import { useRoute } from "../context/route"
import { useTheme } from "../context/theme"
import { useEnsembleTeam } from "../ensemble-team"
import { SplitBorder } from "../ui/border"
import { DIALOG_INSET, DialogBleed, DialogHeader, DialogLayout } from "../ui/dialog"
import { collectRoomEntries, loadRoomFamily, roomAccent, roomSnippet } from "../util/chatroom"
import { Locale } from "../util/locale"
import { missionWorkers } from "../util/mission-control"
import { getScrollAcceleration } from "../util/scroll"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { sessionTodos, todoMarker } from "../util/todo"
import { formatDollars, formatReset, usageLevel } from "../util/usage-limits"
import { useUsageLimits } from "./usage"

const TABLE_GUTTER = 80
const COMPACT_ROOM = 6

export function DialogMissionControl(props: { sessionID?: string }) {
  const data = useData()
  const route = useRoute()
  const team = useEnsembleTeam()
  const theme = useTheme().surface("dialog")
  const config = useConfig().data
  const dimensions = useTerminalDimensions()
  const limits = useUsageLimits()
  const [now, setNow] = createSignal(Date.now())
  let scroll: ScrollBoxRenderable | undefined

  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    onCleanup(() => clearInterval(timer))
    limits.load(true)
  })

  const fallbackSessionID = createMemo(() => {
    const active = data.session.active().map((id) => data.session.root(id))
    const running = active.find((id, index) => active.indexOf(id) === index)
    if (running) return running
    return data.session.list().find((info) => !info.parentID)?.id
  })

  const rootID = createMemo(() => {
    const routed = props.sessionID ?? (route.data.type === "session" ? route.data.sessionID : undefined)
    const id = routed ?? fallbackSessionID()
    return id ? data.session.root(id) : undefined
  })

  const rootInfo = createMemo(() => {
    const root = rootID()
    return root ? data.session.get(root) : undefined
  })

  createEffect(
    on(
      rootID,
      (root) => {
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
      },
    ),
  )

  const workers = createMemo(() => {
    const root = rootID()
    if (!root) return []
    return missionWorkers({
      sessionID: root,
      family: data.session.family(root),
      get: (id) => data.session.get(id),
      status: (id) => data.session.status(id),
      messages: (id) => data.session.message.list(id),
      now: now(),
    })
  })

  const runningCount = createMemo(() => workers().filter((worker) => worker.status === "running").length)
  const familyCost = createMemo(() => workers().reduce((total, worker) => total + worker.cost, 0))
  const totalTokens = createMemo(() => workers().reduce((total, worker) => total + worker.tokens, 0))
  const teamModels = createMemo(() => [...new Set(team().models)])
  const leaderRef = createMemo(() => team().leader ?? team().models[0])

  const usageRows = createMemo(() =>
    teamModels().flatMap((ref) => {
      const model = limits.models().find((item) => `${item.providerID}/${item.id}` === ref)
      if (!model) return []
      const usage = limits.usage(model)
      if (!usage) return []
      return [{ ref, usage, level: usageLevel(usage, model) }]
    }),
  )

  const goMeters = createMemo(() => {
    const go = limits.go()
    if (!go) return []
    return [
      { name: "5-hour", meter: go.rolling },
      { name: "Weekly", meter: go.weekly },
      { name: "Monthly", meter: go.monthly },
    ]
  })

  const messages = createMemo(() => {
    const root = rootID()
    return root ? data.session.message.list(root) : []
  })
  const todos = createMemo(() => sessionTodos(messages(), rootInfo()?.revert?.messageID))
  const doneTodos = createMemo(() => todos().filter((todo) => todo.status === "completed").length)
  const plan = createMemo(() => analyzePlan(todos()))
  const todoDetails = (index: number) => {
    const node = plan().nodes[index]
    if (!node) return ""
    return [
      node.dependsOn.length > 0 ? `after ${node.dependsOn.join(", ")}` : undefined,
      node.model ? `model ${node.model}` : undefined,
      node.owner ? `owner ${node.owner}` : undefined,
      node.estimateMinutes === undefined ? undefined : `est ${formatEstimate(node.estimateMinutes)}`,
    ]
      .filter(Boolean)
      .join(" · ")
  }

  const roomEntries = createMemo(() => {
    const root = rootID()
    if (!root) return []
    return collectRoomEntries({
      sessions: data.session.list(),
      get: (id) => data.session.get(id),
      listMessages: (id) => data.session.message.list(id),
      rootID: root,
    }).slice(-COMPACT_ROOM)
  })

  const wide = () => dimensions().width >= TABLE_GUTTER + 16
  const titleWidth = () => Math.max(8, dimensions().width - TABLE_GUTTER)
  const roomWidth = () => Math.max(12, dimensions().width - 2 - DIALOG_INSET * 2 - 8)

  useKeyboard((event) => {
    if (!scroll) return
    if (event.name === "up" || event.name === "k") return scroll.scrollBy(-1)
    if (event.name === "down" || event.name === "j") return scroll.scrollBy(1)
    if (event.name === "pageup") return scroll.scrollBy(-Math.max(1, dimensions().height - 4))
    if (event.name === "pagedown") return scroll.scrollBy(Math.max(1, dimensions().height - 4))
    if (event.name === "home") return scroll.scrollTo(0)
    if (event.name === "end") return scroll.scrollTo(scroll.scrollHeight)
  })

  return (
    <DialogLayout
      grow
      header={
        <DialogHeader
          titleView={
            <box flexDirection="row" gap={2} flexShrink={0}>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
                Mission control
              </text>
              <text fg={theme.text.muted} wrapMode="none">
                {workers().length} {workers().length === 1 ? "session" : "sessions"} · {runningCount()} running
              </text>
            </box>
          }
        />
      }
      footer={{ actions: { secondary: [{ title: "scroll", key: "j/k ↑/↓" }] } }}
    >
      <DialogBleed>
        <scrollbox
          ref={(element: ScrollBoxRenderable) => (scroll = element)}
          flexGrow={1}
          minHeight={0}
          contentOptions={{ minHeight: 0 }}
          scrollbarOptions={{ visible: false }}
          scrollAcceleration={getScrollAcceleration(config)}
        >
          <Show
            when={rootID()}
            fallback={
              <box paddingLeft={DIALOG_INSET} paddingRight={DIALOG_INSET} paddingTop={1}>
                <text fg={theme.text.muted}>No session to monitor yet.</text>
              </box>
            }
          >
            <box paddingLeft={DIALOG_INSET} paddingRight={DIALOG_INSET} paddingTop={1} paddingBottom={1} gap={1}>
              <box>
                <Show when={rootInfo()} fallback={<text fg={theme.text.muted}>Loading session…</text>}>
                  {(info) => (
                    <text
                      fg={theme.text.base}
                      attributes={TextAttributes.BOLD}
                      wrapMode="none"
                      truncate
                    >
                      {withTimestampedFallback(info())}
                    </text>
                  )}
                </Show>
                <text fg={theme.text.muted} wrapMode="none" truncate>
                  Ensemble: {teamModels().length > 0
                    ? `${teamModels().length} ${teamModels().length === 1 ? "model" : "models"}${leaderRef() ? ` · leader ${leaderRef()}` : ""}`
                    : "off"}{" "}
                  · chat room {team().chatroom === false ? "off" : "on"} · pentest {team().pentest === true ? "on" : "off"}
                </text>
                <Show when={team().pentest === true}>
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    Scope: {team().scope ?? "not set"} · Authorization: {team().authorization ?? "not set"} ·
                    Evidence: {team().evidence ?? "not set"} · Report: {team().report ?? "not set"}
                  </text>
                </Show>
              </box>

              <box>
                <text fg={theme.text.muted}>
                  <b>WORKERS</b>
                </text>
                <Show
                  when={workers().length > 0}
                  fallback={<text fg={theme.text.muted}>Waiting for session data…</text>}
                >
                  <Show
                    when={wide()}
                    fallback={
                      <For each={workers()}>
                        {(worker) => (
                          <box paddingTop={1}>
                            <text wrapMode="none" truncate>
                              <span
                                style={{
                                  fg:
                                    worker.status === "running"
                                      ? theme.text.feedback.info.base
                                      : theme.text.muted,
                                }}
                              >
                                {worker.status === "running" ? "●" : "○"}
                              </span>{" "}
                              <span
                                style={{
                                  fg: theme.text.base,
                                  attributes: worker.leader ? TextAttributes.BOLD : undefined,
                                }}
                              >
                                {Locale.truncateWidth(
                                  `${worker.leader ? "leader · " : ""}${worker.agent}: ${worker.title}`,
                                  Math.max(12, dimensions().width - 2 - DIALOG_INSET * 2),
                                )}
                              </span>
                            </text>
                            <text fg={theme.text.muted} wrapMode="none" truncate>
                              {"  "}
                              {Locale.truncateWidth(
                                [
                                  worker.model ?? "no model",
                                  `${Locale.number(worker.tokens)} tokens`,
                                  formatDollars(worker.cost),
                                  worker.status,
                                  worker.tool ?? "—",
                                  worker.elapsed === undefined ? "—" : Locale.duration(worker.elapsed),
                                ].join(" · "),
                                Math.max(12, dimensions().width - 2 - DIALOG_INSET * 2 - 2),
                              )}
                            </text>
                          </box>
                        )}
                      </For>
                    }
                  >
                    <box paddingTop={1}>
                      <box flexDirection="row" gap={1}>
                        <box width={9}>
                          <text fg={theme.text.muted}>STATUS</text>
                        </box>
                        <box flexGrow={1} minWidth={0}>
                          <text fg={theme.text.muted}>AGENT · SESSION</text>
                        </box>
                        <box width={26}>
                          <text fg={theme.text.muted}>MODEL</text>
                        </box>
                        <box width={7} justifyContent="flex-end">
                          <text fg={theme.text.muted}>TOKENS</text>
                        </box>
                        <box width={7} justifyContent="flex-end">
                          <text fg={theme.text.muted}>COST</text>
                        </box>
                        <box width={10}>
                          <text fg={theme.text.muted}>TOOL</text>
                        </box>
                        <box width={7} justifyContent="flex-end">
                          <text fg={theme.text.muted}>ELAPSED</text>
                        </box>
                      </box>
                      <For each={workers()}>
                        {(worker) => (
                          <box flexDirection="row" gap={1}>
                            <box width={9}>
                              <text
                                fg={
                                  worker.status === "running"
                                    ? theme.text.feedback.info.base
                                    : theme.text.muted
                                }
                                wrapMode="none"
                              >
                                {worker.status === "running" ? "● running" : "○ idle"}
                              </text>
                            </box>
                            <box flexGrow={1} minWidth={0}>
                              <text
                                fg={theme.text.base}
                                attributes={worker.leader ? TextAttributes.BOLD : undefined}
                                wrapMode="none"
                              >
                                {Locale.truncateWidth(
                                  `${worker.leader ? "leader · " : ""}${worker.agent}: ${worker.title}`,
                                  titleWidth(),
                                )}
                              </text>
                            </box>
                            <box width={26}>
                              <text fg={theme.text.muted} wrapMode="none">
                                {Locale.truncateWidth(worker.model ?? "—", 26)}
                              </text>
                            </box>
                            <box width={7} justifyContent="flex-end">
                              <text fg={theme.text.muted} wrapMode="none">
                                {Locale.number(worker.tokens)}
                              </text>
                            </box>
                            <box width={7} justifyContent="flex-end">
                              <text fg={theme.text.muted} wrapMode="none">
                                {formatDollars(worker.cost)}
                              </text>
                            </box>
                            <box width={10}>
                              <text fg={worker.tool ? theme.text.base : theme.text.muted} wrapMode="none">
                                {Locale.truncateWidth(worker.tool ?? "—", 10)}
                              </text>
                            </box>
                            <box width={7} justifyContent="flex-end">
                              <text fg={theme.text.muted} wrapMode="none">
                                {worker.elapsed === undefined ? "—" : Locale.duration(worker.elapsed)}
                              </text>
                            </box>
                          </box>
                        )}
                      </For>
                    </box>
                  </Show>
                </Show>
              </box>

              <box>
                <box flexDirection="row" gap={1}>
                  <text fg={theme.text.muted}>
                    <b>PLAN</b>
                  </text>
                  <text fg={theme.text.muted}>
                    {doneTodos()}/{todos().length} done
                    {todos().length > 0 ? ` · ETA ${plan().eta}` : ""}
                  </text>
                </box>
                <Show
                  when={todos().length > 0}
                  fallback={<text fg={theme.text.muted}>No plan yet</text>}
                >
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    DAG {plan().edges.length} deps · critical path: {plan().criticalPathLabel}
                  </text>
                  <Show when={plan().cycles.length > 0}>
                    <text fg={theme.text.feedback.error.base} wrapMode="none" truncate>
                      Cycle detected: {plan().cycles.join(", ")}
                    </text>
                  </Show>
                  <For each={todos().slice(0, 8)}>
                    {(todo, index) => (
                      <box flexDirection="row" gap={1}>
                        <text
                          fg={
                            todo.status === "completed"
                              ? theme.text.feedback.success.base
                              : todo.status === "in_progress"
                                ? theme.text.feedback.info.base
                                : theme.text.muted
                          }
                          wrapMode="none"
                        >
                          {todoMarker(todo.status)}
                        </text>
                        <text
                          fg={todo.status === "completed" ? theme.text.muted : theme.text.base}
                          wrapMode="none"
                        >
                          {Locale.truncateWidth(
                            todoDetails(index()) ? `${todo.content} · ${todoDetails(index())}` : todo.content,
                            Math.max(16, dimensions().width - 2 - DIALOG_INSET * 2 - 4),
                          )}
                        </text>
                      </box>
                    )}
                  </For>
                </Show>
              </box>

              <box>
                <text fg={theme.text.muted}>
                  <b>BUDGET</b>
                </text>
                <text fg={theme.text.base} wrapMode="none" truncate>
                  {formatDollars(familyCost())} spent
                  <span style={{ fg: theme.text.muted }}>
                    {" "}
                    · {Locale.number(totalTokens())} tokens · {workers().length}{" "}
                    {workers().length === 1 ? "session" : "sessions"}
                  </span>
                </text>
                <Show when={goMeters().length > 0}>
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    Go:{" "}
                    {goMeters()
                      .map((item) => `${item.name} ${Math.round(item.meter.percent)}%`)
                      .join(" · ")}
                  </text>
                </Show>
                <For each={usageRows()}>
                  {(row) => (
                    <text
                      fg={
                        row.level === "out" || row.level === "reached"
                          ? theme.text.feedback.error.base
                          : row.level === "low"
                            ? theme.text.feedback.warning.base
                            : theme.text.muted
                      }
                      wrapMode="none"
                      truncate
                    >
                      {row.ref}: {formatDollars(row.usage.left)} left · resets {formatReset(row.usage.resetsAt)}
                    </text>
                  )}
                </For>
                <Show when={!limits.info()}>
                  <text fg={theme.text.muted}>
                    {limits.info() === null ? "No usage limits for this workspace" : "Loading usage limits…"}
                  </text>
                </Show>
              </box>

              <box>
                <box flexDirection="row" gap={1}>
                  <text fg={theme.text.muted}>
                    <b>ROOM</b>
                  </text>
                  <text fg={theme.text.muted}>
                    chat room {team().chatroom === false ? "off" : "on"}
                  </text>
                </box>
                <Show
                  when={roomEntries().length > 0}
                  fallback={
                    <text fg={theme.text.muted}>
                      {team().chatroom === false ? "Chat room is off" : "No room messages yet"}
                    </text>
                  }
                >
                  <For each={roomEntries()}>
                    {(entry) => {
                      const accent = () =>
                        RGBA.fromHex(roomAccent(entry.senderID, rootID() ?? entry.senderID))
                      return (
                        <box
                          border={["left"]}
                          customBorderChars={SplitBorder.customBorderChars}
                          borderColor={accent()}
                          paddingLeft={1}
                          flexShrink={0}
                        >
                          <text wrapMode="none">
                            <span style={{ fg: accent(), attributes: TextAttributes.BOLD }}>{entry.label}</span>
                            <span style={{ fg: theme.text.muted }}> · {Locale.time(entry.time)}</span>
                          </text>
                          <text fg={theme.text.base} wrapMode="none">
                            {Locale.truncateWidth(roomSnippet(entry.body), roomWidth())}
                          </text>
                        </box>
                      )
                    }}
                  </For>
                </Show>
              </box>
            </box>
          </Show>
        </scrollbox>
      </DialogBleed>
    </DialogLayout>
  )
}
