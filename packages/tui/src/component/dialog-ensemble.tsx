import { createMemo, createSignal } from "solid-js"
import {
  MAX_ENSEMBLE_MODELS,
  addEnsembleModel,
  clearEnsembleModels,
  markEnsembleLeader,
  removeEnsembleModel,
  ensembleStateFile,
  setEnsembleChatroom,
  type EnsembleState,
} from "@opencode/util/ensemble-state"
import * as fuzzysort from "fuzzysort"
import { useLocal } from "../context/local"
import { useTuiPaths } from "../context/runtime"
import { DialogSelect } from "../ui/dialog-select"
import { useData } from "../context/data"
import { useLocation } from "../context/location"
import { modelPreferenceKey } from "../model-preference"
import { updateEnsembleTeam, useEnsembleTeam } from "../ensemble-team"

type ModelRef = { providerID: string; modelID: string }

export function DialogEnsemble() {
  const local = useLocal()
  const data = useData()
  const location = useLocation()
  const [query, setQuery] = createSignal("")
  const team = useEnsembleTeam()
  const paths = useTuiPaths()

  const providers = createMemo(
    () => new Map((data.location.provider.list(location.ref) ?? []).map((item) => [item.id, item])),
  )
  const models = createMemo(() => data.location.model.list(location.ref) ?? [])

  function apply(next: EnsembleState) {
    updateEnsembleTeam(next, ensembleStateFile(paths.state))
  }

  const options = createMemo(() => {
    const current = team()
    const list = models()
      .filter((model) => model.status !== "deprecated")
      .map((model) => {
        const provider = providers().get(model.providerID)
        const value: ModelRef = { providerID: model.providerID, modelID: model.id }
        const ref = modelPreferenceKey(value)
        const count = current.models.filter((item) => item === ref).length
        const footer = ref === current.leader ? "leader" : count > 0 ? `×${count}` : undefined
        return {
          value,
          ref,
          title: model.name,
          category: provider?.name ?? model.providerID,
          footer,
          searchFooter: footer,
          onSelect() {
            apply(addEnsembleModel(team(), ref))
          },
        }
      })
    const needle = query().trim()
    if (!needle) return list
    return fuzzysort.go(needle, list, { keys: ["title", "category", "ref"] }).map((item) => item.obj)
  })

  const title = createMemo(() => {
    const current = team()
    const leader = current.leader ? ` · leader ${current.leader}` : ""
    const room = current.chatroom === false ? "off" : "on"
    return `Ensemble models · ${current.models.length}/${MAX_ENSEMBLE_MODELS} selected${leader} · chat room ${room} — enter adds, esc done`
  })

  return (
    <DialogSelect<ModelRef>
      searchInTitle
      titlePlaceholder="Search models"
      options={options()}
      actions={[
        {
          command: "ensemble.dialog.remove",
          title: "remove slot",
          onTrigger: (option) => {
            const value = option?.value
            if (!value) return
            apply(removeEnsembleModel(team(), modelPreferenceKey(value)))
          },
        },
        {
          command: "ensemble.dialog.clear",
          title: "لغو همه",
          selection: "none",
          disabled: () => team().models.length === 0,
          onTrigger: () => apply(clearEnsembleModels(team())),
        },
        {
          command: "ensemble.dialog.leader",
          title: (option) => {
            const value = option?.value
            return value && modelPreferenceKey(value) === team().leader ? "leader" : "mark leader"
          },
          onTrigger: (option) => {
            const value = option?.value
            if (!value) return
            const ref = modelPreferenceKey(value)
            if (ref === team().leader) return
            apply(markEnsembleLeader(team(), ref))
            local.model.set(value, { recent: true })
          },
        },
        {
          command: "ensemble.dialog.chatroom",
          title: () => (team().chatroom === false ? "chat room off" : "chat room on"),
          onTrigger: () => apply(setEnsembleChatroom(team(), team().chatroom === false)),
        },
      ]}
      onFilter={setQuery}
      flat={true}
      skipFilter={true}
      title={title()}
      current={local.model.current()}
    />
  )
}
