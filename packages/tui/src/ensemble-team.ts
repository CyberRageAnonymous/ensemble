import { createSignal } from "solid-js"
import { readEnsembleState, writeEnsembleState, type EnsembleState } from "@opencode/util/ensemble-state"

// shared team state: picker, sidebar and subagents tab all read this
const [team, setTeam] = createSignal<EnsembleState>(readEnsembleState())

export function useEnsembleTeam() {
  return team
}

export function updateEnsembleTeam(next: EnsembleState, file?: string) {
  setTeam(next)
  try {
    if (file) writeEnsembleState(next, file)
    else writeEnsembleState(next)
  } catch {
    // the in-memory team still applies to this session; the file will catch up on the next change
  }
}
