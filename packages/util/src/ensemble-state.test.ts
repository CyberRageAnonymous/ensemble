import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MAX_ENSEMBLE_MODELS,
  addEnsembleModel,
  clearEnsembleModels,
  ensembleLeader,
  ensembleModelKey,
  isEnsembleModel,
  markEnsembleLeader,
  readEnsembleState,
  removeEnsembleModel,
  setEnsembleAuthorization,
  setEnsembleChatroom,
  setEnsembleEvidence,
  setEnsemblePentest,
  setEnsemblePentestContext,
  setEnsembleReport,
  setEnsembleScope,
  writeEnsembleState,
  type EnsembleState,
} from "./ensemble-state.js"

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "ensemble-state-"))
  return join(dir, "ensemble.json")
}

test("round-trips through the state file and tolerates a missing or broken one", () => {
  const file = scratch()
  try {
    expect(readEnsembleState(file)).toEqual({ models: [], chatroom: true })
    writeEnsembleState({ models: ["openai/gpt-5", "anthropic/claude-sonnet-4"], leader: "openai/gpt-5" }, file)
    expect(readEnsembleState(file)).toEqual({
      models: ["openai/gpt-5", "anthropic/claude-sonnet-4"],
      leader: "openai/gpt-5",
      chatroom: true,
    })
    writeFileSync(file, "not json", "utf8")
    expect(readEnsembleState(file)).toEqual({ models: [], chatroom: true })
    writeFileSync(file, JSON.stringify({ models: ["a/b", 42, ""], leader: "missing/model" }), "utf8")
    expect(readEnsembleState(file)).toEqual({ models: ["a/b"], chatroom: true })
  } finally {
    rmSync(join(file, ".."), { recursive: true, force: true })
  }
})

test("adds slots with duplicates and caps at five models", () => {
  let state: EnsembleState = { models: [] }
  state = addEnsembleModel(state, "openai/gpt-5")
  state = addEnsembleModel(state, "openai/gpt-5")
  expect(state.models).toEqual(["openai/gpt-5", "openai/gpt-5"])
  state = removeEnsembleModel(state, "openai/gpt-5")
  expect(state.models).toEqual(["openai/gpt-5"])
  for (const ref of ["a/1", "b/2", "c/3", "d/4"]) state = addEnsembleModel(state, ref)
  expect(state.models).toHaveLength(MAX_ENSEMBLE_MODELS)
  const capped = addEnsembleModel(state, "overflow/model")
  expect(capped.models).toEqual(state.models)
})

test("leader survives duplicate removal but clears with its last slot", () => {
  let state: EnsembleState = { models: [] }
  state = markEnsembleLeader(state, "openai/gpt-5")
  state = addEnsembleModel(state, "openai/gpt-5")
  state = addEnsembleModel(state, "anthropic/claude-sonnet-4")
  expect(state.leader).toBe("openai/gpt-5")
  state = removeEnsembleModel(state, "openai/gpt-5")
  expect(state.leader).toBe("openai/gpt-5")
  state = removeEnsembleModel(state, "openai/gpt-5")
  expect(state.leader).toBeUndefined()
  expect(state.models).toEqual(["anthropic/claude-sonnet-4"])
})

test("model identity drops variants, rejects malformed refs, and matches team membership", () => {
  expect(ensembleModelKey("openai/gpt-5")).toBe("openai/gpt-5")
  expect(ensembleModelKey("openai/gpt-5#high")).toBe("openai/gpt-5")
  expect(ensembleModelKey("openrouter/vendor/model#max")).toBe("openrouter/vendor/model")
  for (const malformed of ["", "no-slash", "/model", "provider/", "provider#x/model", "provider/model#", "provider/model#a#b"]) {
    expect(ensembleModelKey(malformed)).toBeUndefined()
  }

  const state: EnsembleState = { models: ["test/strong#max", "openrouter/vendor/model", "broken"], leader: "test/strong#max" }
  expect(isEnsembleModel(state, "test/strong")).toBe(true)
  expect(isEnsembleModel(state, "test/strong#low")).toBe(true)
  expect(isEnsembleModel(state, "openrouter/vendor/model#fast")).toBe(true)
  expect(isEnsembleModel(state, "test/removed")).toBe(false)
  expect(isEnsembleModel(state, "broken")).toBe(false)
  expect(isEnsembleModel({ models: [] }, "test/strong")).toBe(false)
})

test("leader falls back when missing or removed from the team", () => {
  expect(ensembleLeader({ models: [] })).toBeUndefined()
  expect(ensembleLeader({ models: ["a/1", "b/2"], leader: "b/2" })).toBe("b/2")
  expect(ensembleLeader({ models: ["a/1", "b/2"], leader: "gone/3" })).toBe("a/1")
  expect(ensembleLeader({ models: ["a/1#high", "b/2"], leader: "a/1" })).toBe("a/1")
})

test("clear all removes every slot and the leader while keeping the rest of the state", () => {
  const cleared = clearEnsembleModels({
    models: ["a/1", "a/1", "b/2"],
    leader: "b/2",
    chatroom: false,
    pentest: true,
    scope: "app.example.com",
    authorization: "SOW-1",
    evidence: "evidence/",
    report: "report.md",
  })
  expect(cleared).toEqual({
    models: [],
    chatroom: false,
    pentest: true,
    scope: "app.example.com",
    authorization: "SOW-1",
    evidence: "evidence/",
    report: "report.md",
  })
  expect("leader" in cleared).toBe(false)
  expect(clearEnsembleModels({ models: [], chatroom: true })).toEqual({ models: [], chatroom: true })
})

test("chatroom defaults on, persists off, and survives team edits", () => {
  const file = scratch()
  try {
    let state = setEnsembleChatroom({ models: ["a/b"] }, false)
    expect(state.chatroom).toBe(false)
    state = addEnsembleModel(state, "c/d")
    state = markEnsembleLeader(state, "c/d")
    expect(state.chatroom).toBe(false)
    writeEnsembleState(state, file)
    expect(readEnsembleState(file).chatroom).toBe(false)
    expect(readEnsembleState(file).leader).toBe("c/d")
    writeEnsembleState({ models: ["a/b"] }, file)
    expect(readEnsembleState(file).chatroom).toBe(true)
  } finally {
    rmSync(join(file, ".."), { recursive: true, force: true })
  }
})

test("written file keeps only valid refs and a valid leader", () => {
  const file = scratch()
  try {
    writeEnsembleState({ models: ["a/b", "a/b", "c/d"], leader: "gone/model" }, file)
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
    expect(parsed.models).toEqual(["a/b", "a/b", "c/d"])
    expect(parsed.leader).toBeUndefined()
  } finally {
    rmSync(join(file, ".."), { recursive: true, force: true })
  }
})

test("pentest mode and engagement metadata round-trip without changing existing state shape", () => {
  const file = scratch()
  try {
    writeEnsembleState({ models: ["a/b"] }, file)
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ models: ["a/b"], chatroom: true })
    expect(readEnsembleState(file)).toEqual({ models: ["a/b"], chatroom: true })

    let state: EnsembleState = { models: ["a/b"], leader: "a/b", chatroom: false }
    state = setEnsemblePentest(state, true)
    state = setEnsembleScope(state, "  app.example.com and staging.example.com  ")
    state = setEnsembleAuthorization(state, "SOW-2026-42")
    state = setEnsembleEvidence(state, "/tmp/engagement/evidence")
    state = setEnsembleReport(state, "Markdown report with CVSS and reproduction steps")
    expect(state).toMatchObject({
      pentest: true,
      scope: "app.example.com and staging.example.com",
      authorization: "SOW-2026-42",
      evidence: "/tmp/engagement/evidence",
      report: "Markdown report with CVSS and reproduction steps",
    })
    writeEnsembleState(state, file)
    expect(readEnsembleState(file)).toEqual({
      models: ["a/b"],
      leader: "a/b",
      chatroom: false,
      pentest: true,
      scope: "app.example.com and staging.example.com",
      authorization: "SOW-2026-42",
      evidence: "/tmp/engagement/evidence",
      report: "Markdown report with CVSS and reproduction steps",
    })

    state = setEnsemblePentestContext(state, { scope: "", evidence: "  " })
    expect(state.scope).toBeUndefined()
    expect(state.evidence).toBeUndefined()
    expect(state.authorization).toBe("SOW-2026-42")
    state = setEnsemblePentest(state, false)
    expect(state.pentest).toBeUndefined()
    expect("pentest" in state).toBe(false)
    expect(state.scope).toBeUndefined()
    writeEnsembleState(state, file)
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
    expect(parsed.pentest).toBeUndefined()
    expect(parsed.authorization).toBe("SOW-2026-42")
    expect(readEnsembleState(file).pentest).toBeUndefined()
  } finally {
    rmSync(join(file, ".."), { recursive: true, force: true })
  }
})
