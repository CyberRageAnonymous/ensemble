/** Dependency-map analysis shared by the TUI Mission Control and the web/mobile dashboard. */

export type PlanTaskStatus = "pending" | "in_progress" | "completed" | "cancelled"

export interface PlanTask {
  readonly id?: string
  readonly content: string
  readonly status: PlanTaskStatus
  readonly dependsOn?: readonly string[]
  readonly model?: string
  readonly owner?: string
  readonly estimate?: string | number
}

export interface PlanNode {
  readonly id: string
  readonly content: string
  readonly status: PlanTaskStatus
  readonly dependsOn: readonly string[]
  readonly model?: string
  readonly owner?: string
  readonly estimate?: string | number
  readonly estimateMinutes?: number
}

export interface PlanEdge {
  readonly from: string
  readonly to: string
}

export interface PlanInvalidDependency {
  readonly task: string
  readonly dependency: string
}

export interface PlanAnalysis {
  readonly nodes: readonly PlanNode[]
  readonly edges: readonly PlanEdge[]
  /** Deterministic topological order. Nodes that participate in a cycle are omitted. */
  readonly order: readonly string[]
  readonly criticalPath: readonly string[]
  readonly criticalPathMinutes: number
  /** Longest remaining dependency path, treating completed and cancelled tasks as zero duration. */
  readonly etaMinutes: number
  /** Formatted ETA, or an em dash when no task carries an estimate. */
  readonly eta: string
  readonly criticalPathLabel: string
  readonly ready: readonly string[]
  readonly cycles: readonly string[]
  readonly invalidDependencies: readonly PlanInvalidDependency[]
}

const MINUTE = 1
const HOUR = 60
const DAY = 24 * 60

/** Parse "30m", "2h", "1h 30m", "2 days" or a number of minutes into minutes. */
export function parseEstimateMinutes(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined
  if (typeof value !== "string") return undefined
  const input = value.trim()
  if (!input) return undefined
  if (/^\d+(?:\.\d+)?$/.test(input)) return Number(input)
  const units: Record<string, number> = {
    m: MINUTE,
    min: MINUTE,
    mins: MINUTE,
    minute: MINUTE,
    minutes: MINUTE,
    h: HOUR,
    hr: HOUR,
    hrs: HOUR,
    hour: HOUR,
    hours: HOUR,
    d: DAY,
    day: DAY,
    days: DAY,
  }
  let total = 0
  let matched = false
  for (const match of input.matchAll(/(\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g)) {
    const unit = units[match[2].toLowerCase()]
    if (unit === undefined) continue
    total += Number(match[1]) * unit
    matched = true
  }
  return matched ? total : undefined
}

export function formatEstimate(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes * 10) / 10)
  if (rounded < 60) return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}m`
  if (rounded % 60 === 0) return `${rounded / 60}h`
  const hours = Math.floor(rounded / 60)
  const rest = Math.round(rounded % 60)
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

function normalizeDependencies(value: readonly string[] | undefined): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
}

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  let index = 2
  while (taken.has(`${base}#${index}`)) index += 1
  return `${base}#${index}`
}

function longestPath(
  nodes: readonly PlanNode[],
  order: readonly string[],
  incoming: ReadonlyMap<string, readonly string[]>,
  outgoing: ReadonlyMap<string, readonly string[]>,
  weight: (node: PlanNode) => number,
) {
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const path = new Map<string, readonly string[]>()
  const duration = new Map<string, number>()
  for (const id of order) {
    const node = byId.get(id)!
    let bestPath: readonly string[] = [id]
    let bestDuration = weight(node)
    for (const parent of incoming.get(id) ?? []) {
      const parentPath = path.get(parent)
      if (!parentPath) continue
      const candidateDuration = (duration.get(parent) ?? 0) + weight(node)
      const candidatePath = [...parentPath, id]
      if (
        candidateDuration > bestDuration ||
        (candidateDuration === bestDuration && candidatePath.length > bestPath.length)
      ) {
        bestDuration = candidateDuration
        bestPath = candidatePath
      }
    }
    path.set(id, bestPath)
    duration.set(id, bestDuration)
  }
  let critical: readonly string[] = []
  let criticalMinutes = 0
  for (const id of order) {
    const candidate = path.get(id) ?? [id]
    const minutes = duration.get(id) ?? 0
    if (
      critical.length === 0 ||
      minutes > criticalMinutes ||
      (minutes === criticalMinutes && candidate.length > critical.length)
    ) {
      critical = candidate
      criticalMinutes = minutes
    }
  }
  return {
    path: critical,
    minutes: criticalMinutes,
    byId,
  }
}

/** Build the task DAG, critical path and ETA from plan tasks. Dependencies may name a task id or its content. */
export function analyzePlan(tasks: ReadonlyArray<PlanTask>): PlanAnalysis {
  const taken = new Set<string>()
  const nodes: PlanNode[] = []
  const rawDependencies: string[][] = []
  for (const [index, task] of tasks.entries()) {
    const explicit = typeof task.id === "string" && task.id.trim() ? task.id.trim() : `task-${index + 1}`
    const id = uniqueId(explicit, taken)
    taken.add(id)
    const dependsOn = normalizeDependencies(task.dependsOn)
    rawDependencies.push(dependsOn)
    nodes.push({
      id,
      content: task.content,
      status: task.status,
      dependsOn: [],
      ...(task.model ? { model: task.model } : {}),
      ...(task.owner ? { owner: task.owner } : {}),
      ...(task.estimate === undefined || task.estimate === "" ? {} : { estimate: task.estimate }),
      ...(parseEstimateMinutes(task.estimate) === undefined
        ? {}
        : { estimateMinutes: parseEstimateMinutes(task.estimate) }),
    })
  }

  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const byContent = new Map<string, string>()
  for (const node of nodes) if (!byContent.has(node.content)) byContent.set(node.content, node.id)

  const incoming = new Map<string, string[]>()
  const outgoing = new Map<string, string[]>()
  for (const node of nodes) {
    incoming.set(node.id, [])
    outgoing.set(node.id, [])
  }
  const edges: PlanEdge[] = []
  const invalidDependencies: PlanInvalidDependency[] = []
  const resolved = new Map<string, string[]>()
  for (const [index, node] of nodes.entries()) {
    const dependencies: string[] = []
    for (const reference of rawDependencies[index]) {
      const target = byId.has(reference) ? reference : byContent.get(reference)
      if (!target) {
        invalidDependencies.push({ task: node.id, dependency: reference })
        continue
      }
      if (target === node.id) {
        invalidDependencies.push({ task: node.id, dependency: reference })
        continue
      }
      if (!dependencies.includes(target)) dependencies.push(target)
    }
    resolved.set(node.id, dependencies)
  }
  const finalNodes = nodes.map((node) => ({ ...node, dependsOn: resolved.get(node.id) ?? [] }))
  for (const node of finalNodes) {
    for (const dependency of node.dependsOn) {
      incoming.get(node.id)!.push(dependency)
      outgoing.get(dependency)!.push(node.id)
      edges.push({ from: dependency, to: node.id })
    }
  }

  // Kahn's algorithm; always take the earliest task in input order for a stable result.
  const indexOf = new Map(finalNodes.map((node, index) => [node.id, index] as const))
  const remainingIncoming = new Map(finalNodes.map((node) => [node.id, (incoming.get(node.id) ?? []).length] as const))
  const available = finalNodes.filter((node) => remainingIncoming.get(node.id) === 0).map((node) => node.id)
  const order: string[] = []
  while (available.length > 0) {
    available.sort((a, b) => indexOf.get(a)! - indexOf.get(b)!)
    const id = available.shift()!
    order.push(id)
    for (const next of outgoing.get(id) ?? []) {
      const count = (remainingIncoming.get(next) ?? 0) - 1
      remainingIncoming.set(next, count)
      if (count === 0) available.push(next)
    }
  }
  const cycles = finalNodes.filter((node) => !order.includes(node.id)).map((node) => node.id)

  const full = longestPath(finalNodes, order, incoming, outgoing, (node) => node.estimateMinutes ?? 0)
  const etaWeight = (node: PlanNode) =>
    node.status === "completed" || node.status === "cancelled" ? 0 : (node.estimateMinutes ?? 0)
  const remaining = longestPath(finalNodes, order, incoming, outgoing, etaWeight)
  const hasEstimate = finalNodes.some((node) => node.estimateMinutes !== undefined)
  const ready = finalNodes
    .filter(
      (node) =>
        node.status === "pending" &&
        node.dependsOn.every((dependency) => byId.get(dependency)?.status === "completed"),
    )
    .map((node) => node.id)

  const label = (path: readonly string[]) =>
    path
      .map((id) => byId.get(id)?.content ?? id)
      .filter(Boolean)
      .join(" → ")

  return {
    nodes: finalNodes,
    edges,
    order,
    criticalPath: full.path,
    criticalPathMinutes: full.minutes,
    etaMinutes: remaining.minutes,
    eta: hasEstimate ? formatEstimate(remaining.minutes) : "—",
    criticalPathLabel: label(full.path) || "—",
    ready,
    cycles,
    invalidDependencies,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const PLAN_STATUSES = new Set<unknown>(["pending", "in_progress", "completed", "cancelled"])

function planText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function planDependencies(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.map(planText).filter((item): item is string => item !== undefined)
    return items.length > 0 ? items : undefined
  }
  if (typeof value === "string") {
    const items = value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
    return items.length > 0 ? items : undefined
  }
  return undefined
}

/** Parse `todowrite` input (`todos`) into plan tasks, tolerating older or malformed entries. */
export function parsePlanTasks(value: unknown): PlanTask[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item): PlanTask[] => {
    if (!isRecord(item) || typeof item.content !== "string" || !item.content) return []
    const id = planText(item.id)
    const dependsOn = planDependencies(item.dependsOn)
    const model = planText(item.model)
    const owner = planText(item.owner)
    const estimate =
      typeof item.estimate === "number" && Number.isFinite(item.estimate) ? item.estimate : planText(item.estimate)
    const status = PLAN_STATUSES.has(item.status) ? (item.status as PlanTaskStatus) : "pending"
    return [
      {
        content: item.content,
        status,
        ...(id === undefined ? {} : { id }),
        ...(dependsOn === undefined ? {} : { dependsOn }),
        ...(model === undefined ? {} : { model }),
        ...(owner === undefined ? {} : { owner }),
        ...(estimate === undefined ? {} : { estimate }),
      },
    ]
  })
}
