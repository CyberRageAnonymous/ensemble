import { expect, test } from "bun:test"
import { analyzePlan, formatEstimate, parseEstimateMinutes, parsePlanTasks } from "./plan-graph.js"

test("parses common estimate formats", () => {
  expect(parseEstimateMinutes("30m")).toBe(30)
  expect(parseEstimateMinutes("1h 30m")).toBe(90)
  expect(parseEstimateMinutes("2 days")).toBe(2880)
  expect(parseEstimateMinutes("45")).toBe(45)
  expect(parseEstimateMinutes(15)).toBe(15)
  expect(parseEstimateMinutes("soon")).toBeUndefined()
  expect(formatEstimate(30)).toBe("30m")
  expect(formatEstimate(60)).toBe("1h")
  expect(formatEstimate(90)).toBe("1h 30m")
})

test("builds a dependency map with critical path, ready work, owners and ETA", () => {
  const plan = analyzePlan([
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
    {
      id: "api",
      content: "Test API",
      status: "pending",
      dependsOn: ["recon"],
      owner: "API",
      estimate: 20,
    },
    {
      id: "report",
      content: "Write report",
      status: "pending",
      dependsOn: ["web", "api"],
      owner: "Lead",
      estimate: "15m",
    },
    {
      id: "optional",
      content: "Optional cleanup",
      status: "pending",
      dependsOn: ["missing"],
      estimate: "5m",
    },
  ])

  expect(plan.order).toEqual(["recon", "web", "api", "report", "optional"])
  expect(plan.edges).toEqual([
    { from: "recon", to: "web" },
    { from: "recon", to: "api" },
    { from: "web", to: "report" },
    { from: "api", to: "report" },
  ])
  expect(plan.criticalPath).toEqual(["recon", "web", "report"])
  expect(plan.criticalPathLabel).toBe("Recon → Test web app → Write report")
  expect(plan.criticalPathMinutes).toBe(85)
  expect(plan.etaMinutes).toBe(75)
  expect(plan.eta).toBe("1h 15m")
  expect(plan.ready).toEqual(["api", "optional"])
  expect(plan.invalidDependencies).toEqual([{ task: "optional", dependency: "missing" }])
  expect(plan.nodes.find((node) => node.id === "web")).toMatchObject({
    model: "provider/strong",
    owner: "Web",
    estimateMinutes: 60,
  })
  expect(plan.cycles).toEqual([])
})

test("detects cycles and unknown estimates while resolving content dependencies", () => {
  const cycle = analyzePlan([
    { content: "A", status: "pending", dependsOn: ["B"] },
    { id: "B", content: "B", status: "pending", dependsOn: ["A"] },
    { content: "Unknown", status: "pending", dependsOn: ["missing"] },
  ])
  expect(cycle.cycles).toEqual(["task-1", "B"])
  expect(cycle.invalidDependencies).toEqual([{ task: "task-3", dependency: "missing" }])
  expect(cycle.ready).toEqual(["task-3"])
  expect(analyzePlan([]).eta).toBe("—")
  expect(analyzePlan([{ content: "No estimate", status: "pending" }]).eta).toBe("—")
  expect(analyzePlan([{ content: "Done", status: "completed", estimate: "1h" }]).eta).toBe("0m")
})

test("parses todowrite input into plan tasks with DAG metadata", () => {
  expect(
    parsePlanTasks([
      { content: "Recon", status: "completed", id: "recon", owner: "Scout", estimate: "15m" },
      { content: "Exploit", status: "in_progress", dependsOn: "recon", model: "provider/strong", estimate: 45 },
      { content: "Skip bad", status: "weird" },
      null,
      { content: "", status: "pending" },
    ]),
  ).toEqual([
    { content: "Recon", status: "completed", id: "recon", owner: "Scout", estimate: "15m" },
    {
      content: "Exploit",
      status: "in_progress",
      dependsOn: ["recon"],
      model: "provider/strong",
      estimate: 45,
    },
    { content: "Skip bad", status: "pending" },
  ])
})
