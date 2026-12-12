import { createSignal } from "solid-js"
import { readEnsembleState, writeEnsembleState, type EnsembleState } from "@opencode/util/ensemble-state"

// One reactive handle on the persisted ensemble team so the picker, the
// sidebar context box and the subagents tab all agree on it live.
const [team, setTeam] = createSignal<EnsembleState>(readEnsembleState())

export function useEnsembleTeam() {
  return team
}

export function updateEnsembleTeam(next: EnsembleState) {
  setTeam(next)
  try {
    writeEnsembleState(next)
  } catch {
    // the in-memory team still applies to this session; the file will catch up on the next change
  }
}
