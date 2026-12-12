import fs from "node:fs"
import path from "node:path"
import { Path } from "./global.js"

/** Ensemble team selection persisted next to the other client state: up to five models ("providerID/modelID", repeats allowed); one of them leads. The chat room lets the leader and its subagents message each other; it defaults to on. */
export interface EnsembleState {
  readonly models: readonly string[]
  readonly leader?: string
  readonly chatroom?: boolean
}

export const MAX_ENSEMBLE_MODELS = 5
export const MAX_ENSEMBLE_SUBAGENTS = 10

export function ensembleStateFile(): string {
  return path.join(Path.state, "ensemble.json")
}

function clean(models: unknown): string[] {
  if (!Array.isArray(models)) return []
  return models
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .slice(0, MAX_ENSEMBLE_MODELS)
}

export function readEnsembleState(file: string = ensembleStateFile()): EnsembleState {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { models?: unknown; leader?: unknown; chatroom?: unknown }
    const models = clean(parsed.models)
    const leader =
      typeof parsed.leader === "string" && models.includes(parsed.leader) ? parsed.leader : undefined
    const chatroom = parsed.chatroom !== false
    return { models, chatroom, ...(leader === undefined ? {} : { leader }) }
  } catch {
    return { models: [], chatroom: true }
  }
}

export function writeEnsembleState(state: EnsembleState, file: string = ensembleStateFile()): void {
  const models = clean(state.models)
  const leader = state.leader !== undefined && models.includes(state.leader) ? state.leader : undefined
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(
    tmp,
    `${JSON.stringify({ models, chatroom: state.chatroom !== false, ...(leader === undefined ? {} : { leader }) }, null, 2)}\n`,
  )
  fs.renameSync(tmp, file)
}

/** Append one slot for the ref (repeats allowed) until the five-model cap. */
export function addEnsembleModel(state: EnsembleState, ref: string): EnsembleState {
  if (state.models.length >= MAX_ENSEMBLE_MODELS) return state
  return { ...state, models: [...state.models, ref] }
}

/** Remove the last slot of the ref; the leader clears when its last slot goes away. */
export function removeEnsembleModel(state: EnsembleState, ref: string): EnsembleState {
  const index = state.models.lastIndexOf(ref)
  if (index < 0) return state
  const models = state.models.filter((_, i) => i !== index)
  const leader = state.leader !== undefined && models.includes(state.leader) ? state.leader : undefined
  return leader === undefined ? { ...state, models, leader: undefined } : { ...state, models, leader }
}

export function markEnsembleLeader(state: EnsembleState, ref: string): EnsembleState {
  if (!state.models.includes(ref)) {
    if (state.models.length >= MAX_ENSEMBLE_MODELS) return state
    return { ...state, models: [...state.models, ref], leader: ref }
  }
  return { ...state, leader: ref }
}

export function setEnsembleChatroom(state: EnsembleState, on: boolean): EnsembleState {
  return { ...state, chatroom: on }
}
