#!/usr/bin/env bun
// Probes which custom-provider config shapes actually reach a local OpenAI-compatible
// endpoint, then (with the first working shape) exercises ensemble delegation:
// a leader fanning out to worker models via the subagent tool, capped at ten at once.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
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
    if (model.endsWith("worker-1")) {
      if (mode === "delegate") await Bun.sleep(6000)
      return done("worker done", "stop")
    }
    if (mode === "delegate" && turns === 0) {
      const calls = Array.from({ length: 11 }, (_, i) => ({
        id: `c${i + 1}`,
        type: "function",
        function: {
          name: "subagent",
          arguments: JSON.stringify({
            agent: "general",
            description: `job ${i + 1}`,
            prompt: "do a small job",
            model: workerRef,
          }),
        },
      }))
      return done("delegating", "tool_calls", { tool_calls: calls })
    }
    return done(mode === "delegate" ? "leader done" : "hi from fake", "stop")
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
  config: (port: number) => object
  env?: Record<string, string>
}

const shapes: Shape[] = [
  {
    name: "fake-provider-per-model-package",
    leaderRef: "fake/leader-1",
    workerRef: "fake/worker-1",
    config: () => ({
      model: "fake/leader-1",
      provider: {
        fake: {
          package: "aisdk:@ai-sdk/openai-compatible",
          name: "Fake",
          settings: { baseURL, apiKey: KEY },
          models: {
            "leader-1": { name: "Leader 1", package: "aisdk:@ai-sdk/openai-compatible" },
            "worker-1": { name: "Worker 1", package: "aisdk:@ai-sdk/openai-compatible" },
          },
        },
      },
      permissions,
    }),
  },
  {
    name: "fake-provider-only",
    leaderRef: "fake/leader-1",
    workerRef: "fake/worker-1",
    config: () => ({
      model: "fake/leader-1",
      provider: {
        fake: {
          package: "aisdk:@ai-sdk/openai-compatible",
          name: "Fake",
          settings: { baseURL, apiKey: KEY },
          models: { "leader-1": { name: "Leader 1" }, "worker-1": { name: "Worker 1" } },
        },
      },
      permissions,
    }),
  },
  {
    name: "fake-provider-no-prefix",
    leaderRef: "fake/leader-1",
    workerRef: "fake/worker-1",
    config: () => ({
      model: "fake/leader-1",
      provider: {
        fake: {
          package: "@ai-sdk/openai-compatible",
          name: "Fake",
          settings: { baseURL, apiKey: KEY },
          models: { "leader-1": { name: "Leader 1" }, "worker-1": { name: "Worker 1" } },
        },
      },
      permissions,
    }),
  },
  {
    name: "openai-override",
    leaderRef: "openai/leader-1",
    workerRef: "openai/worker-1",
    config: () => ({
      model: "openai/leader-1",
      provider: {
        openai: {
          settings: { baseURL, apiKey: KEY },
          models: { "leader-1": { name: "Leader 1" }, "worker-1": { name: "Worker 1" } },
        },
      },
      permissions,
    }),
    env: { OPENAI_API_KEY: KEY },
  },
]

const root = join(import.meta.dir, "..")

async function runCli(input: {
  config: object
  state?: object
  prompt: string
  modelRef: string
  env?: Record<string, string>
  timeoutMs: number
}): Promise<{ out: string; code: number | null }> {
  const home = mkdtempSync(join(tmpdir(), "ensemble-probe-"))
  const configDir = join(home, "config", "ensemble")
  const stateDir = join(home, "state", "ensemble")
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, "opencode.json"), JSON.stringify(input.config))
  if (input.state) {
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, "ensemble.json"), JSON.stringify(input.state))
  }
  const proc = Bun.spawn(
    [process.execPath, "run", "--cwd", "packages/cli", "src/index.ts", "run", input.prompt, "--model", input.modelRef, "--standalone"],
    {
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
    },
  )
  const timer = setTimeout(() => proc.kill(), input.timeoutMs)
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  clearTimeout(timer)
  const code = await proc.exited
  rmSync(home, { recursive: true, force: true })
  return { out: `${stdout}\n${stderr}`.slice(-3000), code }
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
  const { out } = await runCli({
    config: shape.config(server.port!),
    prompt: "say hi",
    modelRef: shape.leaderRef,
    env: shape.env,
    timeoutMs: 120_000,
  })
  const reached = hits.slice(before).some((h) => h.model.endsWith("leader-1"))
  console.log(`SHAPE ${shape.name}: serverHit=${reached} :: ${tailLines(out)}`)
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
  config: winner.config(server.port!),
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
