import fs from "node:fs"
import path from "node:path"
import { Path } from "./global.js"

/**
 * Team of up to five models ("providerID/modelID", repeats ok); one leads. Chat room on by default.
 *
 * Pentest mode and its engagement guardrails are optional so existing state files keep their exact shape:
 * absent optional fields mean off/empty. `scope`, `authorization`, `evidence` and `report` hold the engagement
 * scope, written authorization reference, evidence location/notes and reporting instructions.
 */
export interface EnsembleState {
  readonly models: readonly string[]
  readonly leader?: string
  readonly chatroom?: boolean
  readonly pentest?: boolean
  readonly scope?: string
  readonly authorization?: string
  readonly evidence?: string
  readonly report?: string
}

/** Engagement guardrails shown in Mission Control and injected into pentest mode. */
export const PENTEST_GUARDRAILS = [
  "Test only targets and systems listed in the authorized scope.",
  "Confirm written authorization is recorded before any active testing.",
  "Stay inside the engagement window; report out-of-scope findings instead of testing them.",
  "Minimize impact: no destructive actions, denial of service, or data exfiltration beyond proof of access.",
  "Log evidence with timestamps, requests, and outputs; redact secrets and personal data in reports.",
  "Report each finding with severity, reproduction steps, impact, and remediation guidance.",
] as const

export const MAX_ENSEMBLE_MODELS = 5
export const MAX_ENSEMBLE_SUBAGENTS = 10

export function ensembleStateFile(state: string = Path.state): string {
  return path.join(state, "ensemble.json")
}

/**
 * The provider/model identity of an ensemble ref, dropping any `#variant` suffix.
 * Returns undefined for malformed refs so they can never match a real model.
 */
export function ensembleModelKey(ref: string): string | undefined {
  const slash = ref.indexOf("/")
  if (slash <= 0) return undefined
  const providerID = ref.slice(0, slash)
  if (providerID.includes("#")) return undefined
  const rest = ref.slice(slash + 1)
  const hash = rest.indexOf("#")
  const modelID = hash === -1 ? rest : rest.slice(0, hash)
  const variant = hash === -1 ? undefined : rest.slice(hash + 1)
  if (!modelID || (variant !== undefined && (!variant || variant.includes("#")))) return undefined
  return `${providerID}/${modelID}`
}

/** Whether a model ref belongs to the current team, ignoring variants and malformed refs. */
export function isEnsembleModel(state: EnsembleState, ref: string): boolean {
  const key = ensembleModelKey(ref)
  return key !== undefined && state.models.some((model) => ensembleModelKey(model) === key)
}

/** The designated leader when still on the team, otherwise the first selected model. */
export function ensembleLeader(state: EnsembleState): string | undefined {
  if (state.models.length === 0) return undefined
  if (state.leader !== undefined && isEnsembleModel(state, state.leader)) return state.leader
  return state.models[0]
}

function clean(models: unknown): string[] {
  if (!Array.isArray(models)) return []
  return models
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .slice(0, MAX_ENSEMBLE_MODELS)
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function optionalFields(state: {
  readonly leader?: string
  readonly pentest?: boolean
  readonly scope?: unknown
  readonly authorization?: unknown
  readonly evidence?: unknown
  readonly report?: unknown
  readonly models: readonly string[]
}) {
  const leader = state.leader !== undefined && state.models.includes(state.leader) ? state.leader : undefined
  const scope = text(state.scope)
  const authorization = text(state.authorization)
  const evidence = text(state.evidence)
  const report = text(state.report)
  return {
    ...(leader === undefined ? {} : { leader }),
    ...(state.pentest === true ? { pentest: true } : {}),
    ...(scope === undefined ? {} : { scope }),
    ...(authorization === undefined ? {} : { authorization }),
    ...(evidence === undefined ? {} : { evidence }),
    ...(report === undefined ? {} : { report }),
  }
}

export function readEnsembleState(file: string = ensembleStateFile()): EnsembleState {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>
    const models = clean(parsed.models)
    const chatroom = parsed.chatroom !== false
    return {
      models,
      chatroom,
      ...optionalFields({
        models,
        leader: typeof parsed.leader === "string" ? parsed.leader : undefined,
        pentest: parsed.pentest === true,
        scope: parsed.scope,
        authorization: parsed.authorization,
        evidence: parsed.evidence,
        report: parsed.report,
      }),
    }
  } catch {
    return { models: [], chatroom: true }
  }
}

export function writeEnsembleState(state: EnsembleState, file: string = ensembleStateFile()): void {
  const models = clean(state.models)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(
    tmp,
    `${JSON.stringify(
      {
        models,
        chatroom: state.chatroom !== false,
        ...optionalFields({ ...state, models }),
      },
      null,
      2,
    )}\n`,
  )
  fs.renameSync(tmp, file)
}

/** add a slot (repeats ok) until the five cap */
export function addEnsembleModel(state: EnsembleState, ref: string): EnsembleState {
  if (state.models.length >= MAX_ENSEMBLE_MODELS) return state
  return { ...state, models: [...state.models, ref] }
}

/** remove the last slot; the leader clears when its last one goes */
export function removeEnsembleModel(state: EnsembleState, ref: string): EnsembleState {
  const index = state.models.lastIndexOf(ref)
  if (index < 0) return state
  const models = state.models.filter((_, i) => i !== index)
  const leader = state.leader !== undefined && models.includes(state.leader) ? state.leader : undefined
  return leader === undefined ? { ...state, models, leader: undefined } : { ...state, models, leader }
}

/** remove every slot and clear the leader, keeping chat room, pentest and engagement settings */
export function clearEnsembleModels(state: EnsembleState): EnsembleState {
  const { models: _models, leader: _leader, ...rest } = state
  return { ...rest, models: [] }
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

/** Turn pentest mode on or off. Turning it off restores normal workspace and permission restrictions. */
export function setEnsemblePentest(state: EnsembleState, on: boolean): EnsembleState {
  if (on) return { ...state, pentest: true }
  const { pentest: _pentest, ...rest } = state
  return rest
}

export type EnsemblePentestContext = Pick<EnsembleState, "scope" | "authorization" | "evidence" | "report">

/** Update any supplied pentest engagement metadata, preserving unrelated fields. */
export function setEnsemblePentestContext(state: EnsembleState, context: EnsemblePentestContext): EnsembleState {
  const { scope: _scope, authorization: _authorization, evidence: _evidence, report: _report, ...rest } = state
  return { ...rest, ...optionalFields({ ...state, ...context }) }
}

export function setEnsembleScope(state: EnsembleState, scope: string): EnsembleState {
  return setEnsemblePentestContext(state, { scope })
}

export function setEnsembleAuthorization(state: EnsembleState, authorization: string): EnsembleState {
  return setEnsemblePentestContext(state, { authorization })
}

export function setEnsembleEvidence(state: EnsembleState, evidence: string): EnsembleState {
  return setEnsemblePentestContext(state, { evidence })
}

export function setEnsembleReport(state: EnsembleState, report: string): EnsembleState {
  return setEnsemblePentestContext(state, { report })
}
