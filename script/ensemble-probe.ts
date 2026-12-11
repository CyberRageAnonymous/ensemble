#!/usr/bin/env bun
// Probes which custom-provider config shapes actually reach a local OpenAI-compatible
// endpoint, then (with the first working shape) exercises ensemble delegation.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

type Hit = { model: string; ens: boolean; cap: boolean }
const hits: Hit[] = []
let mode: "probe" | "delegate" = "probe"
let workerRef = "fake/worker-1"

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    if (req.method === "GET" && url.pathname.includes("/models")) {
      return Response.json({ data: [{ id: "leader-1" }, { id: "worker-1" }] })
    }
    if (req.method !== "POST") return new Response(null, { status: 404 })
    const text = await req.text()
    let body: { model?: string; messages?: { role?: string }[] } = {}
    try {
      body = JSON.parse(text)
    } catch {}
    const model = body.model ?? ""
    hits.push({ model, ens: text.includes("Ensemble mode is on"), cap: text.includes("already has 10 subagents running") })
    const turns = (body.messages ?? []).filter((m) => m.role === "assistant").length
    const done = (content: string, finish: string, extra: object = {}) =>
      Response.json({
        id: "x",
        model,
        choices: [{ message: { role: "assistant", content, ...extra }, finish_reason: finish }],
        usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
      })
    const streamDone = (content: string, finish: string, extra: { tool_calls?: { id: string; name: string; arguments: string }[] } = {}) => {
      const chunks: object[] = []
      if (extra.tool_calls) {
        extra.tool_calls.forEach((call, index) => {
          chunks.push({ choices: [{ delta: { role: "assistant", tool_calls: [{ index, id: call.id, type: "function", function: { name: call.name, arguments: "" } }] }, finish_reason: null }] })
        })
        extra.tool_calls.forEach((call, index) => {
          chunks.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: call.arguments } }] }, finish_reason: null }] })
        })
      } else {
        chunks.push({ choices: [{ delta: { role: "assistant", content }, finish_reason: null }] })
      }
      chunks.push({ choices: [{ delta: {}, finish_reason: finish }] })
      chunks.push({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } })
      const textBody = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n"
      return new Response(textBody, { headers: { "content-type": "text/event-stream" } })
    }
    const wantsStream = (body as { stream?: boolean }).stream === true
    if (model.endsWith("worker-1")) {
      if (mode === "delegate") await Bun.sleep(6000)
      return wantsStream ? streamDone("worker done", "stop") : done("worker done", "stop")
    }
    if (mode === "delegate" && turns === 0) {
      const calls = Array.from({ length: 11 }, (_, i) => ({
        id: `c${i + 1}`,
        name: "subagent",
        arguments: JSON.stringify({
          agent: "general",
          description: `job ${i + 1}`,
          prompt: "do a small job",
          model: workerRef,
        }),
      }))
      return wantsStream
        ? streamDone("delegating", "tool_calls", { tool_calls: calls })
        : done("delegating", "tool_calls", {
            tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
          })
    }
    return wantsStream
      ? streamDone(mode === "delegate" ? "leader done" : "hi from fake", "stop")
      : done(mode === "delegate" ? "leader done" : "hi from fake", "stop")
  },
})
const baseURL = `http://127.0.0.1:${server.port}/v1`
console.log(`fake provider at ${baseURL}`)

const KEY = "testkey123"
const permissions = ["subagent", "edit", "write", "bash", "read"].map((action) => ({
  action,
  resource: "*",
  effect: "allow",
}))

type Shape = {
  name: string
  leaderRef: string
  workerRef: string
  config: () => object
  env?: Record<string, string>
  debug?: boolean
}

const fakeModels = {
  "leader-1": {
    name: "Leader 1",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: { input: 0, output: 0 },
    limit: { context: 100_000, output: 10_000 },
  },
  "worker-1": {
    name: "Worker 1",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: { input: 0, output: 0 },
    limit: { context: 100_000, output: 10_000 },
  },
}

const shapes: Shape[] = [
  {
    // Mirrors the repo's own verifierConfig fixture (packages/cli/test/acp/subprocess.ts).
    name: "fake-provider-fixture-shape",
    leaderRef: "fake/leader-1",
    workerRef: "fake/worker-1",
    config: () => ({
      update: "disable",
      model: "fake/leader-1",
      providers: {
        fake: {
          name: "Fake",
          package: "aisdk:@ai-sdk/openai-compatible",
          settings: { baseURL, apiKey: KEY },
          models: fakeModels,
        },
      },
      permissions,
    }),
  },
  {
    name: "openai-override-providers-plural",
    leaderRef: "openai/leader-1",
    workerRef: "openai/worker-1",
    config: () => ({
      update: "disable",
      model: "openai/leader-1",
      providers: { openai: { settings: { baseURL, apiKey: KEY }, models: fakeModels } },
      permissions,
    }),
    env: { OPENAI_API_KEY: KEY },
    debug: true,
  },
]

const root = join(import.meta.dir, "..")

function logTail(home: string): string {
  const dir = join(home, "data", "ensemble", "log")
  if (!existsSync(dir)) return "(no log dir)"
  const lines: string[] = []
  for (const file of readdirSync(dir)) {
    const text = readFileSync(join(dir, file), "utf8")
    for (const line of text.split("\n")) {
      if (/baseURL|127\.0\.0\.1|api\.openai|api\.groq|api\.deepseek/i.test(line)) lines.push(line.slice(0, 240))
    }
  }
  return lines.slice(-8).join("\n  ")
}

async function runCli(input: {
  config: object
  state?: object
  prompt: string
  modelRef: string
  env?: Record<string, string>
  timeoutMs: number
  debug?: boolean
}): Promise<{ out: string; code: number | null; logs: string }> {
  const home = mkdtempSync(join(tmpdir(), "ensemble-probe-"))
  const configDir = join(home, "config", "ensemble")
  const stateDir = join(home, "state", "ensemble")
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, "opencode.json"), JSON.stringify(input.config))
  if (input.state) {
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, "ensemble.json"), JSON.stringify(input.state))
  }
  const args = [process.execPath, "run", "--cwd", "packages/cli", "src/index.ts", "run", input.prompt, "--model", input.modelRef, "--standalone"]
  if (input.debug) args.push("--print-logs", "--log-level", "debug")
  const proc = Bun.spawn(args, {
    cwd: root,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"),
      XDG_STATE_HOME: join(home, "state"),
      XDG_CACHE_HOME: join(home, "cache"),
      OPENCODE_CHANNEL: "local",
      ...(input.env ?? {}),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const timer = setTimeout(() => proc.kill(), input.timeoutMs)
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  clearTimeout(timer)
  const code = await proc.exited
  const logs = input.debug ? logTail(home) : ""
  rmSync(home, { recursive: true, force: true })
  return { out: `${stdout}\n${stderr}`.slice(-3000), code, logs }
}

function tailLines(out: string, n = 6) {
  return out
    .split("\n")
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trim())
    .filter(Boolean)
    .slice(-n)
    .join(" | ")
}

let winner: Shape | undefined
for (const shape of shapes) {
  mode = "probe"
  const before = hits.length
  const { out, logs } = await runCli({
    config: shape.config(),
    prompt: "say hi",
    modelRef: shape.leaderRef,
    env: shape.env,
    timeoutMs: 120_000,
    debug: shape.debug,
  })
  const reached = hits.slice(before).some((h) => h.model.endsWith("leader-1"))
  console.log(`SHAPE ${shape.name}: serverHit=${reached} :: ${tailLines(out)}`)
  if (logs) console.log(`  logs: ${logs}`)
  if (reached) {
    winner = shape
    break
  }
}

if (!winner) {
  console.log("RESULT FAIL no provider shape reached the fake server")
  server.stop(true)
  process.exit(1)
}
console.log(`winning shape: ${winner.name}`)

mode = "delegate"
workerRef = winner.workerRef
const before = hits.length
const leader = await runCli({
  config: winner.config(),
  state: { models: [winner.leaderRef, winner.workerRef, winner.workerRef], leader: winner.leaderRef },
  prompt: "delegate eleven small jobs to the workers",
  modelRef: winner.leaderRef,
  env: winner.env,
  timeoutMs: 300_000,
})
const mine = hits.slice(before)
const checks: [string, boolean][] = [
  ["leader finished", leader.out.includes("leader done")],
  ["workers received delegated calls (>=10)", mine.filter((h) => h.model.endsWith("worker-1")).length >= 10],
  ["ensemble guidance in leader prompt", mine.some((h) => h.model.endsWith("leader-1") && h.ens)],
  ["cap stopped the eleventh subagent", mine.some((h) => h.cap)],
]
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"} ${name}`)
console.log("leader output tail:", tailLines(leader.out, 10))
server.stop(true)
const allOk = checks.every(([, ok]) => ok)
console.log(allOk ? "RESULT OK" : "RESULT FAIL")
process.exit(allOk ? 0 : 1)
