import { Session } from "@opencode/core/session"
import type { SessionMessage } from "@opencode/schema/session-message"
import {
  PENTEST_GUARDRAILS,
  ensembleStateFile,
  readEnsembleState,
  setEnsemblePentest,
  setEnsemblePentestContext,
  writeEnsembleState,
  type EnsembleState,
} from "@opencode/util/ensemble-state"
import { analyzePlan, parsePlanTasks, type PlanAnalysis, type PlanTask } from "@opencode/util/plan-graph"
import { Global } from "@opencode/util/global"
import { withTimestampedFallback } from "@opencode/util/session-title-fallback"
import { Clock, DateTime, Effect, Result } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { ServerAuth } from "./auth"
import { authorizedRequest, unauthorizedResponse } from "./middleware/authorization"

const SESSION_LIMIT = 50
const MESSAGE_SESSION_LIMIT = 12
const MESSAGE_PAGE_LIMIT = 80

const TOOL_ALIASES: Readonly<Record<string, string>> = {
  bash: "shell",
  task: "subagent",
  apply_patch: "patch",
}

export interface MissionWorker {
  readonly id: string
  readonly parentID: string | null
  readonly rootID: string
  readonly leader: boolean
  readonly agent: string
  readonly title: string
  readonly model: string | null
  readonly status: "running" | "idle"
  readonly tokens: number
  readonly cost: number
  readonly tool: string | null
  readonly elapsed: number | null
  readonly created: number
  readonly updated: number
}

export interface MissionPlan extends PlanAnalysis {
  readonly sourceSessionID: string | null
  readonly sourceSessionTitle: string | null
  readonly done: number
  readonly total: number
}

export interface MissionControlSnapshot {
  readonly team: {
    readonly models: readonly string[]
    readonly leader: string | null
    readonly chatroom: boolean
    readonly pentest: boolean
  }
  readonly workers: readonly MissionWorker[]
  readonly plan: MissionPlan
  readonly pentest: {
    readonly enabled: boolean
    readonly scope: string | null
    readonly authorization: string | null
    readonly evidence: string | null
    readonly report: string | null
    readonly guardrails: readonly string[]
  }
  readonly now: number
}

export interface PentestUpdate {
  readonly enabled?: boolean
  readonly toggle?: boolean
  readonly scope?: string | null
  readonly authorization?: string | null
  readonly evidence?: string | null
  readonly report?: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function millis(value: DateTime.Utc): number {
  return DateTime.toEpochMillis(value)
}

function optionalMillis(value: DateTime.Utc | undefined): number | undefined {
  return value === undefined ? undefined : DateTime.toEpochMillis(value)
}

function sessionTokens(info: Session.Info) {
  return (
    info.tokens.input +
    info.tokens.output +
    info.tokens.reasoning +
    info.tokens.cache.read +
    info.tokens.cache.write
  )
}

function sessionElapsed(info: Session.Info, now: number) {
  const busy = optionalMillis(info.time.busy)
  if (busy === undefined) return
  const idle = optionalMillis(info.time.idle)
  if (busy > (idle ?? -1)) return Math.max(0, now - busy)
  if (idle === undefined || idle < busy) return
  return idle - busy
}

function activeTool(messages: readonly SessionMessage.Info[]) {
  const latest = messages.find((message) => message.type === "assistant")
  if (latest?.type !== "assistant") return
  const tool = latest.content.findLast(
    (part) => part.type === "tool" && (part.state.status === "streaming" || part.state.status === "running"),
  )
  if (tool?.type !== "tool") return
  return TOOL_ALIASES[tool.name] ?? tool.name
}

function sessionTitle(info: Session.Info) {
  return withTimestampedFallback({
    title: info.title,
    parentID: info.parentID,
    time: { created: millis(info.time.created) },
  })
}

function latestPlan(info: Session.Info, messages: readonly SessionMessage.Info[]) {
  let scoped: readonly SessionMessage.Info[] = messages
  const boundary = info.revert?.messageID
  if (boundary !== undefined) {
    const index = messages.findIndex((message) => message.id === boundary)
    if (index >= 0) scoped = messages.slice(index + 1)
  }
  for (const message of scoped) {
    if (message.type !== "assistant") continue
    for (let index = message.content.length - 1; index >= 0; index--) {
      const part = message.content[index]
      if (part?.type !== "tool" || part.name !== "todowrite" || part.state.status !== "completed") continue
      if (!isRecord(part.state.input)) continue
      return {
        sessionID: info.id as string,
        sessionTitle: sessionTitle(info),
        at: millis(message.time.created),
        tasks: parsePlanTasks(part.state.input.todos),
      }
    }
  }
  return undefined
}

export function parsePentestUpdate(value: unknown): PentestUpdate {
  if (!isRecord(value)) return {}
  const input: {
    enabled?: boolean
    toggle?: boolean
    scope?: string | null
    authorization?: string | null
    evidence?: string | null
    report?: string | null
  } = {}
  if (typeof value.enabled === "boolean") input.enabled = value.enabled
  else if (value.enabled === "true") input.enabled = true
  else if (value.enabled === "false") input.enabled = false
  if (value.toggle === true || value.toggle === "true") input.toggle = true
  for (const key of ["scope", "authorization", "evidence", "report"] as const) {
    if (!(key in value)) continue
    const field = value[key]
    if (field === null) input[key] = null
    else if (typeof field === "string") input[key] = field
  }
  return input
}

/** Apply a pentest mode change to the shared ensemble state file. Omit `enabled` to toggle in one call. */
export function updatePentest(input: PentestUpdate, file: string = ensembleStateFile()): EnsembleState {
  const current = readEnsembleState(file)
  const enabled = typeof input.enabled === "boolean" ? input.enabled : current.pentest !== true
  let next = setEnsemblePentest(current, enabled)
  const context: { scope?: string; authorization?: string; evidence?: string; report?: string } = {}
  for (const key of ["scope", "authorization", "evidence", "report"] as const) {
    const value = input[key]
    if (typeof value === "string") context[key] = value
    else if (value === null) context[key] = ""
  }
  if (Object.keys(context).length > 0) next = setEnsemblePentestContext(next, context)
  writeEnsembleState(next, file)
  return next
}

/** Read the live team, worker, plan and pentest state shown by the Mission Control dashboard. */
export const snapshot = Effect.fn("MissionControl.snapshot")(function* (
  sessions: Session.Interface,
  stateFile: string = ensembleStateFile(),
) {
  const now = yield* Clock.currentTimeMillis
  const state = yield* Effect.sync(() => readEnsembleState(stateFile))

  const listed = yield* sessions.list({ order: "desc", limit: SESSION_LIMIT }).pipe(
    Effect.catch(() => Effect.succeed({ data: [] as Session.Info[], cursor: {} })),
  )
  const active = yield* sessions.active
  const infos = listed.data
  const byId = new Map(infos.map((info) => [info.id, info] as const))

  const rootOf = (info: Session.Info) => {
    let current = info
    const seen = new Set<string>()
    while (current.parentID) {
      if (seen.has(current.id)) break
      seen.add(current.id)
      const parent = byId.get(current.parentID)
      if (!parent) break
      current = parent
    }
    return current
  }

  const wanted = new Set<Session.Info["id"]>()
  for (const info of infos) if (active.has(info.id)) wanted.add(info.id)
  for (const info of infos.filter((item) => !item.parentID).slice(0, MESSAGE_SESSION_LIMIT)) wanted.add(info.id)
  const messageEntries = yield* Effect.forEach(
    [...wanted],
    (sessionID) =>
      sessions.messages({ sessionID, order: "desc", limit: MESSAGE_PAGE_LIMIT }).pipe(
        Effect.map((messages) => [sessionID, messages] as const),
        Effect.catch(() => Effect.succeed([sessionID, [] as SessionMessage.Info[]] as const)),
      ),
    { concurrency: 4 },
  )
  const messagesById = new Map(messageEntries)

  const workers = infos
    .flatMap((info): MissionWorker[] => {
      const root = rootOf(info)
      const status = active.has(info.id) ? ("running" as const) : ("idle" as const)
      const tool = status === "running" ? activeTool(messagesById.get(info.id) ?? []) : undefined
      return [
        {
          id: info.id,
          parentID: info.parentID ?? null,
          rootID: root.id,
          leader: !info.parentID,
          agent: info.agent ?? "subagent",
          title: sessionTitle(info),
          model: info.model ? `${info.model.providerID}/${info.model.id}` : null,
          status,
          tokens: sessionTokens(info),
          cost: info.cost,
          tool: tool ?? null,
          elapsed: sessionElapsed(info, now) ?? null,
          created: millis(info.time.created),
          updated: millis(info.time.updated),
        },
      ]
    })
    .toSorted((a, b) => {
      if ((a.status === "running") !== (b.status === "running")) return a.status === "running" ? -1 : 1
      if (a.leader !== b.leader) return a.leader ? -1 : 1
      return b.updated - a.updated
    })

  let best:
    | { sessionID: string; sessionTitle: string; at: number; tasks: readonly PlanTask[] }
    | undefined
  const planSources = [...infos.filter((info) => !info.parentID), ...infos.filter((info) => info.parentID)]
  for (const info of planSources) {
    const messages = messagesById.get(info.id)
    if (!messages || messages.length === 0) continue
    const candidate = latestPlan(info, messages)
    if (!candidate) continue
    if (!best || candidate.at > best.at) best = candidate
  }
  const tasks = best?.tasks ?? []
  const analysis = analyzePlan(tasks)
  const plan: MissionPlan = {
    sourceSessionID: best?.sessionID ?? null,
    sourceSessionTitle: best?.sessionTitle ?? null,
    done: tasks.filter((task) => task.status === "completed").length,
    total: tasks.length,
    ...analysis,
  }

  return {
    team: {
      models: state.models,
      leader: state.leader ?? state.models[0] ?? null,
      chatroom: state.chatroom !== false,
      pentest: state.pentest === true,
    },
    workers,
    plan,
    pentest: {
      enabled: state.pentest === true,
      scope: state.scope ?? null,
      authorization: state.authorization ?? null,
      evidence: state.evidence ?? null,
      report: state.report ?? null,
      guardrails: PENTEST_GUARDRAILS,
    },
    now,
  } satisfies MissionControlSnapshot
})

type Handler = (
  request: HttpServerRequest.HttpServerRequest,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, never>

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const

const JSON_HEADERS = { "cache-control": "no-store" } as const

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* ServerAuth.Config
    const sessions = yield* Session.Service
    const global = yield* Global.Service
    const stateFile = ensembleStateFile(global.state)
    const guard = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        if (!ServerAuth.required(auth)) return true
        return yield* authorizedRequest(request, auth)
      }).pipe(Effect.orElseSucceed(() => false))

    const page: Handler = (request) =>
      Effect.gen(function* () {
        if (!(yield* guard(request))) return unauthorizedResponse(request)
        return HttpServerResponse.setHeaders(HttpServerResponse.html(DASHBOARD_HTML), SECURITY_HEADERS)
      })

    const state: Handler = (request) =>
      Effect.gen(function* () {
        if (!(yield* guard(request))) return unauthorizedResponse(request)
        const body = yield* snapshot(sessions, stateFile)
        return HttpServerResponse.jsonUnsafe(body, { headers: JSON_HEADERS })
      })

    const pentest: Handler = (request) =>
      Effect.gen(function* () {
        if (!(yield* guard(request))) return unauthorizedResponse(request)
        const raw = yield* request.json.pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!isRecord(raw)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Expected a JSON object body" },
            { status: 400, headers: JSON_HEADERS },
          )
        }
        const input = parsePentestUpdate(raw)
        const result = yield* Effect.try({
          try: () => updatePentest(input, stateFile),
          catch: (error) => (error instanceof Error ? error.message : String(error)),
        }).pipe(Effect.result)
        if (Result.isFailure(result)) {
          return HttpServerResponse.jsonUnsafe(
            { error: `Could not write ensemble state: ${result.failure}` },
            { status: 500, headers: JSON_HEADERS },
          )
        }
        const body = yield* snapshot(sessions, stateFile)
        return HttpServerResponse.jsonUnsafe(body, { headers: JSON_HEADERS })
      })

    yield* router.add("GET", "/mission-control", page)
    yield* router.add("GET", "/dashboard", page)
    yield* router.add("GET", "/api/mission-control", state)
    yield* router.add("POST", "/api/mission-control/pentest", pentest)
  }),
)

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b1020">
<title>Mission Control · ensemble × OpenCode</title>
<style>
:root {
  color-scheme: dark;
  --bg: #0b1020;
  --panel: #121a2e;
  --panel-2: #18223b;
  --border: #27324f;
  --text: #e2e8f0;
  --muted: #94a3b8;
  --accent: #8b5cf6;
  --accent-2: #22d3ee;
  --ok: #34d399;
  --warn: #fbbf24;
  --danger: #fb7185;
  --radius: 16px;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  background: radial-gradient(1200px 600px at 15% -10%, #1e1b4b55, transparent 60%),
    radial-gradient(1000px 500px at 100% 0%, #08334455, transparent 55%), var(--bg);
  color: var(--text);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  min-height: 100vh;
}
main { max-width: 1180px; margin: 0 auto; padding: 20px 16px 48px; }
a { color: var(--accent-2); }
.top { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; justify-content: space-between; margin-bottom: 18px; }
.brand { font-size: 12px; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); }
.brand b { color: var(--accent-2); }
h1 { font-size: clamp(24px, 4vw, 34px); letter-spacing: -.02em; margin: 2px 0 0; }
h2 { font-size: 15px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 0; }
h3 { font-size: 14px; margin: 0; }
.muted { color: var(--muted); }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.top-actions { display: flex; align-items: center; gap: 8px; }
.btn {
  appearance: none; background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
  border-radius: 10px; padding: 8px 12px; font: inherit; cursor: pointer; min-height: 38px;
}
.btn:hover { border-color: var(--accent); }
.btn:disabled { opacity: .55; cursor: wait; }
.btn.primary { background: linear-gradient(135deg, #7c3aed, #0891b2); border-color: transparent; font-weight: 600; }
.btn.pentest-on { background: linear-gradient(135deg, #be123c, #9a3412); border-color: transparent; font-weight: 600; }
.card { background: linear-gradient(180deg, #151f36ef, #111a2ceb); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; box-shadow: 0 18px 50px #02061755; }
.card + .card { margin-top: 16px; }
.grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); margin-top: 16px; align-items: start; }
.grid > .card + .card { margin-top: 0; }
.section-head { display: flex; flex-wrap: wrap; gap: 8px 12px; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.pill { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border); border-radius: 999px; padding: 3px 10px; font-size: 12px; color: var(--muted); background: #0f172acc; }
.pill.ok { color: var(--ok); border-color: #065f46; }
.pill.warn { color: var(--warn); border-color: #78350f; }
.pill.danger { color: var(--danger); border-color: #881337; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); display: inline-block; }
.dot.running { background: var(--ok); box-shadow: 0 0 0 4px #34d39922; animation: pulse 1.8s ease-in-out infinite; }
@keyframes pulse { 50% { box-shadow: 0 0 0 7px #34d39900; } }
.error { margin: 0 0 16px; border: 1px solid #881337; background: #4c0519aa; color: #fecdd3; padding: 10px 12px; border-radius: 12px; }
.team-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); margin-top: 10px; }
.models { display: flex; flex-wrap: wrap; gap: 6px; }
.model { border: 1px solid var(--border); border-radius: 9px; padding: 5px 8px; font-size: 12px; background: #0f172a; overflow-wrap: anywhere; }
.model.leader { border-color: var(--accent); color: #ddd6fe; background: #4c1d9522; }
.meta-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; font-size: 13px; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; overflow-wrap: anywhere; }
.pentest-status { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.pentest-field { display: grid; gap: 4px; margin-top: 10px; }
.pentest-field label { font-size: 12px; color: var(--muted); }
.pentest-field input, .pentest-field textarea {
  width: 100%; background: #0b1222; color: var(--text); border: 1px solid var(--border);
  border-radius: 10px; padding: 8px 10px; font: inherit; font-size: 14px;
}
.pentest-field textarea { min-height: 62px; resize: vertical; }
.pentest-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; }
.guardrails { margin: 12px 0 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.guardrails li { font-size: 12px; color: var(--muted); padding-left: 18px; position: relative; }
.guardrails li::before { content: "◆"; position: absolute; left: 0; color: var(--accent); font-size: 9px; top: 3px; }
.progress { height: 8px; border-radius: 999px; background: #0b1222; border: 1px solid var(--border); overflow: hidden; margin: 10px 0 12px; }
.progress > span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent), var(--accent-2)); }
.critical-chain { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 8px 0 12px; }
.critical-chain .node { border: 1px solid #6d28d9; background: #4c1d9522; border-radius: 10px; padding: 4px 8px; font-size: 12px; }
.critical-chain .arrow { color: var(--muted); }
.task-list { display: grid; gap: 8px; margin-top: 10px; }
.task { border: 1px solid var(--border); border-radius: 12px; padding: 10px; background: #0f172acc; }
.task.completed { opacity: .72; }
.task-top { display: flex; gap: 8px; align-items: flex-start; }
.task-status { flex: 0 0 auto; font-size: 12px; width: 18px; text-align: center; margin-top: 1px; }
.task-status.completed { color: var(--ok); }
.task-status.in_progress { color: var(--accent-2); }
.task-status.pending { color: var(--muted); }
.task-status.cancelled { color: var(--danger); }
.task-content { font-weight: 600; overflow-wrap: anywhere; }
.task.completed .task-content { text-decoration: line-through; }
.task-id { color: var(--muted); font-size: 11px; }
.tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.tag { font-size: 11px; border: 1px solid var(--border); border-radius: 999px; padding: 2px 7px; color: var(--muted); background: #0b1222; overflow-wrap: anywhere; }
.tag.owner { color: #99f6e4; border-color: #115e59; }
.tag.model { color: #ddd6fe; border-color: #5b21b6; }
.tag.dep { color: #fde68a; border-color: #78350f; }
.tag.est { color: #bae6fd; border-color: #075985; }
.dag-meta { display: grid; gap: 4px; margin-top: 8px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.worker-grid { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
.worker { border: 1px solid var(--border); border-radius: 13px; padding: 12px; background: #0f172acc; }
.worker.running { border-color: #115e59; }
.worker-head { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 6px; }
.worker-title { font-weight: 600; overflow-wrap: anywhere; }
.worker-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 10px; margin-top: 8px; font-size: 12px; }
.worker-stats div { min-width: 0; }
.worker-stats .label { color: var(--muted); font-size: 10px; text-transform: uppercase; letter-spacing: .08em; display: block; }
.worker-stats .value { overflow-wrap: anywhere; }
.empty { color: var(--muted); font-size: 13px; padding: 6px 0; }
footer { margin-top: 26px; text-align: center; color: var(--muted); font-size: 12px; }
@media (max-width: 620px) {
  main { padding: 14px 10px 32px; }
  .card { padding: 13px; border-radius: 14px; }
  .grid { grid-template-columns: 1fr; }
  .btn { flex: 1 1 auto; }
}
</style>
</head>
<body>
<main>
  <header class="top">
    <div>
      <div class="brand"><b>ensemble</b> × OpenCode</div>
      <h1>Mission Control</h1>
    </div>
    <div class="top-actions">
      <span id="connection" class="pill" aria-live="polite">connecting…</span>
      <button id="refresh" class="btn" type="button">Refresh</button>
    </div>
  </header>
  <div id="error" class="error" role="alert" hidden></div>
  <section class="card" aria-labelledby="team-heading">
    <div class="section-head"><h2 id="team-heading">Team</h2><span id="team-mode" class="pill"></span></div>
    <div id="team"></div>
  </section>
  <div class="grid">
    <section class="card" aria-labelledby="pentest-heading">
      <div class="section-head"><h2 id="pentest-heading">Pentest mode</h2><span id="pentest-badge" class="pill"></span></div>
      <div id="pentest"></div>
    </section>
    <section class="card" aria-labelledby="plan-heading">
      <div class="section-head"><h2 id="plan-heading">Plan</h2><span id="plan-summary" class="pill"></span></div>
      <div id="plan"></div>
    </section>
  </div>
  <section class="card" style="margin-top:16px" aria-labelledby="workers-heading">
    <div class="section-head"><h2 id="workers-heading">Workers</h2><span id="worker-summary" class="pill"></span></div>
    <div id="workers" class="worker-grid"></div>
  </section>
  <footer>ensemble × OpenCode · Mission Control · live refresh</footer>
</main>
<script>
(function () {
  var authToken = new URLSearchParams(location.search).get("auth_token");
  var snapshot = null;
  var busy = false;
  var formDirty = false;
  var $ = function (id) { return document.getElementById(id); };
  function apiUrl(path) {
    if (!authToken) return path;
    return path + (path.indexOf("?") === -1 ? "?" : "&") + "auth_token=" + encodeURIComponent(authToken);
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function append(parent, tag, className, text) {
    var node = el(tag, className, text);
    parent.appendChild(node);
    return node;
  }
  function fmtNumber(value) {
    if (typeof value !== "number" || !isFinite(value)) return "0";
    return value >= 1000000 ? (value / 1000000).toFixed(1) + "M"
      : value >= 1000 ? (value / 1000).toFixed(1) + "K"
      : String(value);
  }
  function fmtMoney(value) {
    var num = typeof value === "number" && isFinite(value) ? value : 0;
    if (num > 0 && num < 0.01) return "<$0.01";
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency", currency: "USD",
        minimumFractionDigits: Number.isInteger(num) ? 0 : 2,
        maximumFractionDigits: 2
      }).format(num);
    } catch (error) {
      return "$" + num.toFixed(2);
    }
  }
  function fmtDuration(ms) {
    if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return "—";
    if (ms < 1000) return Math.round(ms) + "ms";
    if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
    if (ms < 3600000) return Math.floor(ms / 60000) + "m " + Math.floor((ms % 60000) / 1000) + "s";
    if (ms < 86400000) return Math.floor(ms / 3600000) + "h " + Math.floor((ms % 3600000) / 60000) + "m";
    return Math.floor(ms / 86400000) + "d " + Math.floor((ms % 86400000) / 3600000) + "h";
  }
  function fmtMinutes(minutes) {
    if (typeof minutes !== "number" || !isFinite(minutes)) return "";
    var rounded = Math.max(0, Math.round(minutes * 10) / 10);
    if (rounded < 60) return (Number.isInteger(rounded) ? rounded : rounded.toFixed(1)) + "m";
    var hours = Math.floor(rounded / 60);
    var rest = Math.round(rounded % 60);
    return rest === 0 ? hours + "h" : hours + "h " + rest + "m";
  }
  function titleCase(value) {
    return String(value || "").replace(/\\b\\w/g, function (c) { return c.toUpperCase(); });
  }
  function setError(message) {
    var box = $("error");
    if (!message) { box.hidden = true; box.textContent = ""; return; }
    box.hidden = false;
    box.textContent = message;
  }
  function setConnection(ok) {
    var pill = $("connection");
    pill.className = "pill " + (ok ? "ok" : "danger");
    pill.textContent = ok ? "● live" : "○ offline";
  }
  async function request(path, options) {
    var response = await fetch(apiUrl(path), Object.assign({ credentials: "same-origin" }, options || {}));
    if (!response.ok) {
      var message = "Request failed (" + response.status + ")";
      if (response.status === 401) message = "Authentication required. Reload the page and sign in with the OpenCode server password or a pairing link.";
      try {
        var body = await response.json();
        if (body && body.error) message = String(body.error);
      } catch (error) {}
      throw new Error(message);
    }
    return response.json();
  }

  function renderTeam(data) {
    var root = $("team");
    clear(root);
    var team = data.team || {};
    var workers = data.workers || [];
    var running = workers.filter(function (w) { return w.status === "running"; }).length;
    var mode = $("team-mode");
    mode.className = "pill " + (team.pentest ? "warn" : "");
    mode.textContent = team.pentest ? "pentest engagement" : "normal mode";
    $("team-mode").textContent = mode.textContent;

    var grid = append(root, "div", "team-grid");
    var modelsBox = append(grid, "div");
    append(modelsBox, "div", "muted", "Team models").style.fontSize = "12px";
    var models = append(modelsBox, "div", "models");
    if (!team.models || team.models.length === 0) {
      append(models, "span", "empty", "No team configured — use /ensemble in the TUI.");
    } else {
      team.models.forEach(function (ref) {
        var leader = ref === team.leader;
        var chip = append(models, "span", "model" + (leader ? " leader" : ""), ref);
        if (leader) chip.title = "Team leader";
      });
    }
    var info = append(grid, "dl", "kv");
    var add = function (key, value) {
      append(info, "dt", "", key);
      append(info, "dd", "", value);
    };
    add("Leader", team.leader || "—");
    add("Chat room", team.chatroom ? "on" : "off");
    add("Pentest", team.pentest ? "on" : "off");
    add("Sessions", String(workers.length) + " · " + String(running) + " running");
    var box = append(grid, "div");
    append(box, "div", "muted", "Fleet").style.fontSize = "12px";
    var summary = append(box, "div", "meta-row");
    append(summary, "span", "pill " + (running > 0 ? "ok" : ""), running + " running");
    append(summary, "span", "pill", workers.length + " total");
    append(summary, "span", "pill", team.pentest ? "host access" : "workspace scoped");
  }

  var pentestBuilt = false;
  var pentestRefs = {};
  var pentestFields = [
    ["scope", "Scope", "Authorized targets, domains, IP ranges and exclusions", "input"],
    ["authorization", "Authorization", "Written authorization / SOW / engagement ID reference", "input"],
    ["evidence", "Evidence", "Where screenshots, logs and command transcripts are stored", "input"],
    ["report", "Report", "Report format, recipients and remediation expectations", "textarea"]
  ];

  function renderPentest(data) {
    var root = $("pentest");
    var pentest = data.pentest || {};
    var badge = $("pentest-badge");
    badge.className = "pill " + (pentest.enabled ? "danger" : "");
    badge.textContent = pentest.enabled ? "ON" : "OFF";

    if (!pentestBuilt) {
      clear(root);
      var statusRow = append(root, "div", "pentest-status");
      var dot = append(statusRow, "span", "dot");
      var statusTitle = append(statusRow, "strong", "");
      var statusText = append(statusRow, "span", "muted");

      var actions = append(root, "div", "pentest-actions");
      var toggle = append(actions, "button", "btn");
      toggle.type = "button";
      toggle.addEventListener("click", async function () {
        toggle.disabled = true;
        try {
          var next = await request("/api/mission-control/pentest", {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ toggle: true })
          });
          formDirty = false;
          render(next);
          setError(null);
        } catch (error) {
          setError(error && error.message ? error.message : String(error));
        } finally {
          toggle.disabled = false;
        }
      });

      append(root, "div", "muted", "Engagement guardrails").style.fontSize = "12px";
      var list = append(root, "ul", "guardrails");
      (pentest.guardrails || []).forEach(function (item) { append(list, "li", "", item); });

      pentestFields.forEach(function (field) {
        var wrap = append(root, "div", "pentest-field");
        var label = append(wrap, "label", "", field[1]);
        label.htmlFor = "pentest-" + field[0];
        var input = append(wrap, field[3], "");
        input.id = "pentest-" + field[0];
        input.placeholder = field[2];
        input.addEventListener("input", function () { formDirty = true; });
      });

      var save = append(actions, "button", "btn", "Save engagement details");
      save.type = "button";
      save.addEventListener("click", async function () {
        save.disabled = true;
        try {
          var next = await request("/api/mission-control/pentest", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              enabled: !!pentestRefs.enabled,
              scope: $("pentest-scope").value,
              authorization: $("pentest-authorization").value,
              evidence: $("pentest-evidence").value,
              report: $("pentest-report").value
            })
          });
          formDirty = false;
          render(next);
          setError(null);
        } catch (error) {
          setError(error && error.message ? error.message : String(error));
        } finally {
          save.disabled = false;
        }
      });

      pentestRefs = { dot: dot, statusTitle: statusTitle, statusText: statusText, toggle: toggle };
      pentestBuilt = true;
    }

    pentestRefs.enabled = !!pentest.enabled;
    pentestRefs.dot.className = "dot" + (pentest.enabled ? " running" : "");
    pentestRefs.statusTitle.textContent = pentest.enabled ? "Pentest mode active" : "Pentest mode off";
    pentestRefs.statusText.textContent = pentest.enabled
      ? "Host shell, filesystem and network access enabled for authorized targets."
      : "Normal workspace and permission restrictions apply.";
    pentestRefs.toggle.className = "btn " + (pentest.enabled ? "pentest-on" : "primary");
    pentestRefs.toggle.textContent = pentest.enabled ? "Disable pentest mode" : "Enable pentest mode";

    if (!formDirty) {
      pentestFields.forEach(function (field) {
        var input = $("pentest-" + field[0]);
        if (input && document.activeElement !== input) input.value = pentest[field[0]] || "";
      });
    }
  }

  function renderPlan(data) {
    var root = $("plan");
    clear(root);
    var plan = data.plan || {};
    var nodes = plan.nodes || [];
    $("plan-summary").textContent = plan.total > 0
      ? plan.done + "/" + plan.total + " done · ETA " + (plan.eta || "—")
      : "no plan yet";
    var pct = plan.total > 0 ? Math.max(0, Math.min(100, Math.round((plan.done / plan.total) * 100))) : 0;
    var progress = append(root, "div", "progress");
    var fill = append(progress, "span", "");
    fill.style.width = pct + "%";
    var meta = append(root, "div", "meta-row");
    append(meta, "span", "pill", "ETA " + (plan.eta || "—"));
    append(meta, "span", "pill", "DAG " + String((plan.edges || []).length) + " deps");
    append(meta, "span", "pill", (plan.done || 0) + "/" + (plan.total || 0) + " done");
    if (plan.sourceSessionTitle) append(meta, "span", "pill", "source: " + plan.sourceSessionTitle);

    if (nodes.length === 0) {
      append(root, "div", "empty", "No plan yet. The agent publishes a plan with todowrite, including dependencies, model, owner and estimates.");
      return;
    }

    var chain = append(root, "div", "critical-chain");
    append(chain, "span", "muted", "Critical path:").style.fontSize = "12px";
    var pathNodes = plan.criticalPath || [];
    if (pathNodes.length === 0) {
      append(chain, "span", "muted", "—");
    } else {
      pathNodes.forEach(function (id, index) {
        if (index > 0) append(chain, "span", "arrow", "→");
        var node = nodes.find(function (item) { return item.id === id; });
        append(chain, "span", "node", node ? node.content : id);
      });
    }
    var dag = append(root, "div", "dag-meta");
    if (plan.criticalPathLabel) append(dag, "div", "", "Critical path: " + plan.criticalPathLabel);
    if ((plan.edges || []).length > 0) {
      append(dag, "div", "", "Edges: " + plan.edges.map(function (edge) {
        return edge.from + " → " + edge.to;
      }).join(" · "));
    }
    if ((plan.ready || []).length > 0) append(dag, "div", "", "Ready: " + plan.ready.join(", "));
    if ((plan.cycles || []).length > 0) {
      var cycle = append(dag, "div", "", "Cycle detected: " + plan.cycles.join(", "));
      cycle.style.color = "var(--danger)";
    }
    if ((plan.invalidDependencies || []).length > 0) {
      var invalid = append(dag, "div", "", "Unknown dependencies: " + plan.invalidDependencies.map(function (item) {
        return item.task + " → " + item.dependency;
      }).join(" · "));
      invalid.style.color = "var(--warn)";
    }

    var list = append(root, "div", "task-list");
    var marker = { completed: "✓", in_progress: "●", pending: "○", cancelled: "✕" };
    var ordered = (plan.order && plan.order.length > 0)
      ? plan.order.map(function (id) { return nodes.find(function (n) { return n.id === id; }); }).filter(Boolean)
      : nodes;
    nodes.forEach(function (node) { if (ordered.indexOf(node) === -1) ordered.push(node); });
    ordered.forEach(function (node) {
      var card = append(list, "div", "task " + node.status);
      var top = append(card, "div", "task-top");
      append(top, "span", "task-status " + node.status, marker[node.status] || "○");
      var body = append(top, "div", "");
      body.style.minWidth = "0";
      append(body, "div", "task-content", node.content);
      append(body, "div", "task-id mono", node.id);
      var tags = append(card, "div", "tags");
      if (node.dependsOn && node.dependsOn.length > 0) {
        append(tags, "span", "tag dep", "after " + node.dependsOn.join(", "));
      }
      if (node.model) append(tags, "span", "tag model", "model " + node.model);
      if (node.owner) append(tags, "span", "tag owner", "owner " + node.owner);
      if (node.estimate !== undefined && node.estimate !== "") {
        append(tags, "span", "tag est", "est " + (node.estimateMinutes !== undefined ? fmtMinutes(node.estimateMinutes) : String(node.estimate)));
      }
      append(tags, "span", "tag", node.status.replace("_", " "));
    });
  }

  function renderWorkers(data) {
    var root = $("workers");
    clear(root);
    var workers = data.workers || [];
    var running = workers.filter(function (w) { return w.status === "running"; }).length;
    $("worker-summary").textContent = workers.length + " sessions · " + running + " running";
    if (workers.length === 0) {
      append(root, "div", "empty", "No sessions to monitor yet.");
      return;
    }
    workers.forEach(function (worker) {
      var card = append(root, "div", "worker " + worker.status);
      var head = append(card, "div", "worker-head");
      append(head, "span", "dot" + (worker.status === "running" ? " running" : ""));
      append(head, "span", "pill " + (worker.status === "running" ? "ok" : ""), worker.status);
      if (worker.leader) append(head, "span", "pill warn", "leader");
      append(head, "span", "muted", titleCase(worker.agent));
      append(card, "div", "worker-title", worker.title);
      append(card, "div", "mono muted", worker.id);
      var stats = append(card, "div", "worker-stats");
      var stat = function (label, value) {
        var box = append(stats, "div", "");
        append(box, "span", "label", label);
        append(box, "span", "value", value);
      };
      stat("Model", worker.model || "—");
      stat("Tool", worker.tool || "—");
      stat("Tokens", fmtNumber(worker.tokens));
      stat("Cost", fmtMoney(worker.cost));
      stat("Elapsed", worker.elapsed === null ? "—" : fmtDuration(worker.elapsed));
      stat("Family", worker.rootID === worker.id ? "root" : worker.rootID);
    });
  }

  function render(data) {
    if (!data) return;
    snapshot = data;
    renderTeam(data);
    renderPentest(data);
    renderPlan(data);
    renderWorkers(data);
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      var data = await request("/api/mission-control");
      render(data);
      setConnection(true);
      setError(null);
    } catch (error) {
      setConnection(false);
      setError(error && error.message ? error.message : String(error));
    } finally {
      busy = false;
    }
  }

  $("refresh").addEventListener("click", refresh);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) refresh();
  });
  refresh();
  setInterval(function () {
    if (!document.hidden) refresh();
  }, 2000);
})();
</script>
</body>
</html>
`
