import { expect, setDefaultTimeout } from "bun:test"
import { Global } from "@opencode/util/global"
import { ensembleStateFile, readEnsembleState, writeEnsembleState } from "@opencode/util/ensemble-state"
import { Context, Effect, Option } from "effect"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerAuth } from "../src/auth"
import { serveRoutes } from "./fixture/routes"

setDefaultTimeout(30_000)

const password = "secret"
const basic = `Basic ${btoa("opencode:secret")}`
const sessionToken = ServerAuth.issueSession({ password: Option.some(password), username: "opencode" })!
const pairingBasic = `Basic ${btoa(`opencode:${sessionToken}`)}`

const boot = (input: { password?: string | null; content?: string } = {}) =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped("ensemble-mission-control-")
    const server = yield* serveRoutes(
      {
        password: input.password === null ? undefined : (input.password ?? password),
        app: { version: "test" },
        database: { path: ":memory:" },
        models: { fetch: false },
        fs: { filewatcher: false },
        config: { directory: dir.path, project: false, content: input.content },
      },
      [Global.node.replace(tempGlobalLayer)],
    )
    const stateFile = ensembleStateFile(Context.get(server.context, Global.Service).state)
    const request = (
      method: string,
      route: string,
      body?: unknown,
      headers: Record<string, string | undefined> = { authorization: basic },
    ) =>
      Effect.promise(async () => {
        const response = await server.fetch(`http://127.0.0.1:4096${route}`, {
          method,
          headers: {
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...headers,
          },
          body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
        })
        const text = await response.text()
        let json: any
        try {
          json = JSON.parse(text)
        } catch {
          json = undefined
        }
        return { status: response.status, headers: response.headers, text, json }
      })
    return { server, dir, stateFile, request }
  })

const seed = Effect.gen(function* () {
  const server = yield* boot()
  const templateResponse = yield* server.request("POST", "/api/session", { location: { directory: server.dir.path } })
  expect(templateResponse.status).toBe(200)
  const template = templateResponse.json.data
  const rootID = template.id.replace(/^ses_/, "ses_mcroot") + "_1"
  const childID = template.id.replace(/^ses_/, "ses_mcchild") + "_1"
  const rootImport = yield* server.request("POST", "/api/experimental/session/import", {
    location: { directory: server.dir.path },
    info: {
      ...template,
      id: rootID,
      title: "Ship mission control",
      agent: "build",
      model: { providerID: "provider", id: "first" },
      cost: 1.25,
      tokens: { input: 1000, output: 500, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { ...template.time, created: 1000, updated: 5000 },
    },
    messages: [
      { id: "msg_mc_user", type: "user", text: "Plan the engagement", time: { created: 1000 } },
      {
        id: "msg_mc_old",
        type: "assistant",
        agent: "build",
        model: { providerID: "provider", id: "first" },
        content: [
          {
            type: "tool",
            id: "tool_mc_old_todo",
            name: "todowrite",
            state: {
              status: "completed",
              input: { todos: [{ content: "Old plan", status: "pending", id: "old" }] },
              content: [{ type: "text", text: "Old plan updated" }],
            },
            time: { created: 1500, completed: 1510 },
          },
        ],
        time: { created: 1500, completed: 1520 },
      },
      {
        id: "msg_mc_plan",
        type: "assistant",
        agent: "build",
        model: { providerID: "provider", id: "first" },
        content: [
          {
            type: "tool",
            id: "tool_mc_todo",
            name: "todowrite",
            state: {
              status: "completed",
              input: {
                todos: [
                  {
                    id: "recon",
                    content: "Recon",
                    status: "completed",
                    owner: "Scout",
                    model: "provider/fast",
                    estimate: "10m",
                  },
                  {
                    id: "web",
                    content: "Test web app",
                    status: "in_progress",
                    dependsOn: ["recon"],
                    owner: "Web",
                    model: "provider/strong",
                    estimate: "1h",
                  },
                  { id: "api", content: "Test API", status: "pending", dependsOn: ["recon"], owner: "API", estimate: 20 },
                  {
                    id: "report",
                    content: "Report",
                    status: "pending",
                    dependsOn: ["web", "api"],
                    owner: "Lead",
                    estimate: "30m",
                  },
                ],
              },
              content: [{ type: "text", text: "Plan updated" }],
            },
            time: { created: 2500, completed: 2510 },
          },
        ],
        time: { created: 2500, completed: 2520 },
      },
    ],
  })
  expect(rootImport.status).toBe(200)
  const childImport = yield* server.request("POST", "/api/experimental/session/import", {
    location: { directory: server.dir.path },
    info: {
      ...template,
      id: childID,
      parentID: rootID,
      title: "Scout subagent",
      agent: "explore",
      model: { providerID: "provider", id: "second" },
      cost: 0.75,
      tokens: { input: 200, output: 100, reasoning: 10, cache: { read: 1, write: 1 } },
      time: { ...template.time, created: 2000, updated: 6000 },
    },
    messages: [
      {
        id: "msg_mc_child_plan",
        type: "assistant",
        agent: "explore",
        model: { providerID: "provider", id: "second" },
        content: [
          {
            type: "tool",
            id: "tool_mc_child_todo",
            name: "todowrite",
            state: {
              status: "completed",
              input: { todos: [{ content: "Child plan", status: "pending", id: "child" }] },
              content: [{ type: "text", text: "Child plan updated" }],
            },
            time: { created: 3000, completed: 3010 },
          },
        ],
        time: { created: 3000, completed: 3020 },
      },
    ],
  })
  expect(childImport.status).toBe(200)
  yield* Effect.sync(() =>
    writeEnsembleState(
      { models: ["provider/first", "provider/second"], leader: "provider/first", chatroom: true },
      server.stateFile,
    ),
  )
  return { ...server, rootID, childID }
})

it.live("serves an authenticated mobile dashboard and live snapshot with the plan dependency map", () =>
  Effect.gen(function* () {
    const server = yield* seed

    const anonymousPage = yield* server.request("GET", "/mission-control", undefined, {})
    expect(anonymousPage.status).toBe(401)
    expect(anonymousPage.headers.get("www-authenticate")).toContain("Basic")
    const anonymousApi = yield* server.request("GET", "/api/mission-control", undefined, {})
    expect(anonymousApi.status).toBe(401)
    expect(anonymousApi.json).toEqual({ _tag: "UnauthorizedError", message: "Authentication required" })

    const page = yield* server.request("GET", "/mission-control")
    expect(page.status).toBe(200)
    expect(page.headers.get("content-type")).toContain("text/html")
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'")
    expect(page.text).toContain("Mission Control · ensemble × OpenCode")
    expect(page.text).toContain('name="viewport"')
    expect(page.text).toContain("Pentest mode")
    expect(page.text).toContain("Engagement guardrails")
    expect(page.text).toContain("pentest-scope")
    expect(page.text).toContain("pentest-authorization")
    expect(page.text).toContain("pentest-evidence")
    expect(page.text).toContain("pentest-report")
    expect(page.text).toContain("setInterval")
    expect((yield* server.request("GET", "/dashboard")).status).toBe(200)

    const pairingPage = yield* server.request("GET", "/mission-control", undefined, { authorization: pairingBasic })
    expect(pairingPage.status).toBe(200)
    const query = btoa(`opencode:${sessionToken}`)
    const tokenApi = yield* server.request("GET", `/api/mission-control?auth_token=${encodeURIComponent(query)}`, undefined, {})
    expect(tokenApi.status).toBe(200)

    const response = yield* server.request("GET", "/api/mission-control")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const snapshot = response.json

    expect(snapshot.team).toEqual({
      models: ["provider/first", "provider/second"],
      leader: "provider/first",
      chatroom: true,
      pentest: false,
    })
    expect(snapshot.pentest).toEqual({
      enabled: false,
      scope: null,
      authorization: null,
      evidence: null,
      report: null,
      guardrails: expect.arrayContaining([expect.stringContaining("authorized scope")]),
    })
    expect(snapshot.pentest.guardrails).toHaveLength(6)
    expect(typeof snapshot.now).toBe("number")

    const root = snapshot.workers.find((worker: any) => worker.id === server.rootID)
    const child = snapshot.workers.find((worker: any) => worker.id === server.childID)
    expect(root).toMatchObject({
      id: server.rootID,
      parentID: null,
      rootID: server.rootID,
      leader: true,
      agent: "build",
      title: "Ship mission control",
      model: "provider/first",
      status: "idle",
      tokens: 1500,
      cost: 1.25,
      tool: null,
    })
    expect(child).toMatchObject({
      id: server.childID,
      parentID: server.rootID,
      rootID: server.rootID,
      leader: false,
      agent: "explore",
      title: "Scout subagent",
      model: "provider/second",
      tokens: 312,
      cost: 0.75,
    })
    expect(typeof root.created).toBe("number")
    expect(typeof root.updated).toBe("number")

    expect(snapshot.plan).toMatchObject({
      sourceSessionID: server.rootID,
      sourceSessionTitle: "Ship mission control",
      total: 4,
      done: 1,
      order: ["recon", "web", "api", "report"],
      criticalPath: ["recon", "web", "report"],
      criticalPathMinutes: 100,
      criticalPathLabel: "Recon → Test web app → Report",
      etaMinutes: 90,
      eta: "1h 30m",
      ready: ["api"],
      cycles: [],
      invalidDependencies: [],
      edges: [
        { from: "recon", to: "web" },
        { from: "recon", to: "api" },
        { from: "web", to: "report" },
        { from: "api", to: "report" },
      ],
    })
    expect(snapshot.plan.nodes).toEqual([
      {
        id: "recon",
        content: "Recon",
        status: "completed",
        dependsOn: [],
        model: "provider/fast",
        owner: "Scout",
        estimate: "10m",
        estimateMinutes: 10,
      },
      {
        id: "web",
        content: "Test web app",
        status: "in_progress",
        dependsOn: ["recon"],
        model: "provider/strong",
        owner: "Web",
        estimate: "1h",
        estimateMinutes: 60,
      },
      {
        id: "api",
        content: "Test API",
        status: "pending",
        dependsOn: ["recon"],
        owner: "API",
        estimate: 20,
        estimateMinutes: 20,
      },
      {
        id: "report",
        content: "Report",
        status: "pending",
        dependsOn: ["web", "api"],
        owner: "Lead",
        estimate: "30m",
        estimateMinutes: 30,
      },
    ])
  }),
)

it.live("toggles pentest mode and persists engagement guardrail context from the dashboard", () =>
  Effect.gen(function* () {
    const server = yield* boot()
    yield* Effect.sync(() =>
      writeEnsembleState({ models: ["provider/first"], leader: "provider/first", chatroom: true }, server.stateFile),
    )

    const anonymous = yield* server.request("POST", "/api/mission-control/pentest", { toggle: true }, {})
    expect(anonymous.status).toBe(401)
    expect(readEnsembleState(server.stateFile).pentest).toBeUndefined()

    const invalid = yield* server.request("POST", "/api/mission-control/pentest", "not json")
    expect(invalid.status).toBe(400)
    expect(invalid.json).toEqual({ error: "Expected a JSON object body" })
    expect(readEnsembleState(server.stateFile).pentest).toBeUndefined()

    const enabled = yield* server.request("POST", "/api/mission-control/pentest", {
      toggle: true,
      scope: "app.example.test and 10.0.0.0/24 (excluding 10.0.0.5)",
      authorization: "SOW-2026-01 · signed 2026-12-01",
      evidence: "engagements/acme/evidence",
      report: "Markdown to security@example.test within 24h",
    })
    expect(enabled.status).toBe(200)
    expect(enabled.json.pentest).toMatchObject({
      enabled: true,
      scope: "app.example.test and 10.0.0.0/24 (excluding 10.0.0.5)",
      authorization: "SOW-2026-01 · signed 2026-12-01",
      evidence: "engagements/acme/evidence",
      report: "Markdown to security@example.test within 24h",
    })
    expect(enabled.json.team.pentest).toBe(true)
    expect(readEnsembleState(server.stateFile)).toEqual({
      models: ["provider/first"],
      leader: "provider/first",
      chatroom: true,
      pentest: true,
      scope: "app.example.test and 10.0.0.0/24 (excluding 10.0.0.5)",
      authorization: "SOW-2026-01 · signed 2026-12-01",
      evidence: "engagements/acme/evidence",
      report: "Markdown to security@example.test within 24h",
    })

    const disabled = yield* server.request("POST", "/api/mission-control/pentest", { enabled: false })
    expect(disabled.status).toBe(200)
    expect(disabled.json.pentest.enabled).toBe(false)
    expect(disabled.json.pentest.scope).toBe("app.example.test and 10.0.0.0/24 (excluding 10.0.0.5)")
    expect(readEnsembleState(server.stateFile).pentest).toBeUndefined()
    expect(readEnsembleState(server.stateFile).scope).toBe("app.example.test and 10.0.0.0/24 (excluding 10.0.0.5)")

    const cleared = yield* server.request("POST", "/api/mission-control/pentest", {
      enabled: true,
      scope: "",
      authorization: null,
    })
    expect(cleared.status).toBe(200)
    expect(cleared.json.pentest).toMatchObject({
      enabled: true,
      scope: null,
      authorization: null,
      evidence: "engagements/acme/evidence",
    })
    expect(readEnsembleState(server.stateFile).scope).toBeUndefined()
    expect(readEnsembleState(server.stateFile).authorization).toBeUndefined()
    expect(readEnsembleState(server.stateFile).pentest).toBe(true)
  }),
)

it.live("leaves dashboard routes open when the server has no password", () =>
  Effect.gen(function* () {
    const server = yield* boot({ password: null })
    const response = yield* server.request("GET", "/api/mission-control", undefined, {})
    expect(response.status).toBe(200)
    expect(response.json.team.models).toEqual([])
    expect((yield* server.request("GET", "/mission-control", undefined, {})).status).toBe(200)
  }),
)

it.live("remote access policy denies dashboard routes for paired devices", () =>
  Effect.gen(function* () {
    const deny = JSON.stringify({ policies: [{ action: "experimental.server.pair", resource: "*", effect: "deny" }] })
    const server = yield* boot({ content: deny })
    const expected = {
      _tag: "ForbiddenError",
      message: "Blocked by configuration policy: remote access is turned off",
    }
    const paired = yield* server.request("GET", "/api/mission-control", undefined, { authorization: pairingBasic })
    expect(paired.status).toBe(403)
    expect(paired.json).toEqual(expected)
    const page = yield* server.request("GET", "/mission-control", undefined, { authorization: pairingBasic })
    expect(page.status).toBe(403)
    expect((yield* server.request("GET", "/api/mission-control")).status).toBe(200)
  }),
)
