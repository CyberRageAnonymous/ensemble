import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MAX_ENSEMBLE_MODELS,
  addEnsembleModel,
  markEnsembleLeader,
  readEnsembleState,
  removeEnsembleModel,
  writeEnsembleState,
} from "./ensemble-state.js"

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "ensemble-state-"))
  return join(dir, "ensemble.json")
}

test("round-trips through the state file and tolerates a missing or broken one", () => {
  const file = scratch()
  try {
    expect(readEnsembleState(file)).toEqual({ models: [] })
    writeEnsembleState({ models: ["openai/gpt-5", "anthropic/claude-sonnet-4"], leader: "openai/gpt-5" }, file)
    expect(readEnsembleState(file)).toEqual({
      models: ["openai/gpt-5", "anthropic/claude-sonnet-4"],
      leader: "openai/gpt-5",
    })
    writeFileSync(file, "not json", "utf8")
    expect(readEnsembleState(file)).toEqual({ models: [] })
    writeFileSync(file, JSON.stringify({ models: ["a/b", 42, ""], leader: "missing/model" }), "utf8")
    expect(readEnsembleState(file)).toEqual({ models: ["a/b"] })
  } finally {
    rmSync(join(file, ".."), { recursive: true, force: true })
  }
})

test("adds slots with duplicates and caps at five models", () => {
  let state = { models: [] as string[] }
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
  let state = { models: [] as string[], leader: undefined as string | undefined }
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
