import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createServer, normalizePath } from "vite"
import { expect, it, vi } from "vitest"

import { checkBudget, formatBudget, generateApp, measureRouteUpdate, sampleRuns, waitForStartup } from "../scripts/bench/dev-start.mjs"
import { summarize } from "../scripts/bench/lib.mjs"

it.each([false, true])("keeps the fallback AI emulator out of startup with configFile=%s", async (configFile) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-dev-start-"))
  try {
    generateApp(root, 10, { configFile })
    const config = await readFile(join(root, configFile ? "vitehub.config.ts" : "vite.config.ts"), "utf8")
    expect(config).toContain("agent: { models: { emulate: false } }")
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})

it.each([
  { warmup: 0, instrumented: [false, false, true] },
  { warmup: 1, instrumented: [true, false, false] },
  { warmup: 2, instrumented: [false, true, false, false] },
])("keeps instrumentation out of timed runs with $warmup warmups", async ({ warmup, instrumented }) => {
  const run = vi.fn(async (_root: string, count: boolean) => ({ counts: count ? { reads: 10 } : undefined, rediscoverMs: count ? 50 : 15 }))
  const [{ counts, runs }] = await sampleRuns(["app"], warmup, 2, run)
  expect(counts).toEqual({ reads: 10 })
  expect(runs.map(sample => sample.rediscoverMs)).toEqual([15, 15])
  expect(run.mock.calls.map(([, count]) => count)).toEqual(instrumented)
})

it("gives both CI sizes equal time in each slot without dropping slow samples", async () => {
  let index = 0
  const apps = await sampleRuns(["small", "large"], 1, 20, async (root, count) => ({
    counts: count ? root : undefined,
    listenMs: count ? 0 : ++index % 2 === 0 ? 2132.8 : 2000,
  }))
  expect(apps.map(app => app.counts)).toEqual(["small", "large"])
  for (const { runs } of apps) {
    expect(runs).toHaveLength(20)
    expect(runs.filter(run => run.listenMs === 2132.8)).toHaveLength(10)
  }
})

it("shares periodic runner load across both CI sizes", async () => {
  let slot = 0
  const apps = await sampleRuns(["small", "large"], 1, 12, async (root, count) => ({
    counts: count ? root : undefined,
    listenMs: count ? 0 : [2000, 2111.4, 2111.4, 2000][slot++ % 4],
  }))
  for (const { runs } of apps) {
    const times = runs.map(run => run.listenMs)
    expect(times.filter(time => time === 2111.4)).toHaveLength(6)
    expect(times).toHaveLength(12)
  }
})

it("spreads a late runner slowdown across sizes and keeps each size’s samples separate", async () => {
  let index = 0
  const apps = await sampleRuns(["small", "large"], 1, 9, async (root, count) => ({
    counts: count ? root : undefined,
    listenMs: count ? 0 : ++index > 12 ? 2123.5 : 2000,
  }))
  expect(apps.map(app => app.counts)).toEqual(["small", "large"])
  for (const { runs } of apps) {
    expect(runs.map(run => run.listenMs)).toEqual([2000, 2000, 2000, 2000, 2000, 2000, 2123.5, 2123.5, 2123.5])
  }
})

it("samples only the edited route after the last environment's hot update hooks", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-dev-start-"))
  const route = normalizePath(join(root, "route.ts"))
  const unrelated = normalizePath(join(root, "unrelated.ts"))
  const otherDispatched = Promise.withResolvers<void>()
  const routeHookStarted = Promise.withResolvers<void>()
  const releaseRouteHook = Promise.withResolvers<void>()
  let hookFinished = false
  const sample = vi.fn(() => hookFinished)
  const measurement = measureRouteUpdate(route, sample)
  const server = await createServer({
    root,
    configFile: false,
    server: {
      middlewareMode: true,
      watch: null,
      ws: false,
      async hotUpdateEnvironments(server, hmr) {
        await Promise.all(Object.values(server.environments).map(hmr))
        otherDispatched.resolve()
      },
    },
    plugins: [{
      name: "bench-test:ssr-only",
      enforce: "post",
      applyToEnvironment: environment => environment.name === "ssr",
      hotUpdate: {
        order: "post",
        async handler({ file }) {
          if (file !== route) return
          routeHookStarted.resolve()
          await releaseRouteHook.promise
          hookFinished = true
        },
      },
    }, measurement.plugin],
  })

  try {
    const idle = Object.values(server.environments).map(environment => vi.spyOn(environment, "waitForRequestsIdle"))
    await waitForStartup(server)
    for (const wait of idle) expect(wait).toHaveBeenCalled()
    const settled = measurement.arm()
    server.watcher.emit("change", unrelated)
    await otherDispatched.promise
    expect(sample).not.toHaveBeenCalled()

    server.watcher.emit("change", route)
    await routeHookStarted.promise
    expect(sample).not.toHaveBeenCalled()
    releaseRouteHook.resolve()
    await expect(settled).resolves.toBe(true)
    expect(sample).toHaveBeenCalledTimes(1)
  }
  finally {
    releaseRouteHook.resolve()
    await server.close()
    await rm(root, { force: true, recursive: true })
  }
})

function stats(definitions: number, rediscover: number, pairs: [listenMs: number, responseMs: number][]) {
  const samples = pairs.map(([listenMs, responseMs]) => ({ listenMs, responseMs }))
  return {
    definitions,
    listen: summarize(samples.map(sample => sample.listenMs)),
    rediscover: { median: rediscover },
    response: summarize(samples.map(sample => sample.responseMs)),
    samples,
  }
}

it("gates the response on its ratio to the listen time and fails with the raw times", () => {
  const result = (definitions: number, listen: number, response: number, rediscover: number) => stats(definitions, rediscover, [[listen, response]])
  const budget = {
    10: { listen: 2100, rediscover: 50, response: 6000, responseOverListen: 2.8 },
    100: { listen: 2100, rediscover: 50, response: 6000, responseOverListen: 2.8 },
  }
  const gate = (...results: ReturnType<typeof result>[]) => checkBudget(results, budget).map(({ definitions, metric, ok }) => `${definitions} ${metric} ${ok}`)

  const passing = ["10 response/listen true", "10 listen true", "10 response true", "10 rediscover true"]
  expect(gate(result(10, 1000, 2400, 10))).toEqual(passing)
  expect(gate(result(10, 1900, 4560, 10))).toEqual(passing)
  expect(gate(result(10, 1000, 2900, 10))).toContain("10 response/listen false")

  const rows = checkBudget([result(10, 1000, 2400, 10), result(100, 1500, 4500, 60), result(1000, 1000, 2000, 5)], budget)
  expect(rows.filter(row => !row.ok).map(({ definitions, metric }) => `${definitions} ${metric}`)).toEqual(["100 response/listen", "100 rediscover", "1000 response/listen", "1000 listen", "1000 response", "1000 rediscover"])
  const table = formatBudget(rows).split("\n")
  expect(table[0]).toMatch(/Definitions\s+metric\s+value\s+limit\s+result\s+raw times/)
  expect(table[5]).toMatch(/100\s+response\/listen\s+3\s+2\.8\s+over by 0\.2\s+response 4500 ms, listen 1500 ms/)
  expect(table[8]).toMatch(/100\s+rediscover\s+60 ms\s+50 ms\s+over by 10 ms/)
  expect(table[9]).toMatch(/1000\s+response\/listen\s+2\s+none\s+no budget/)
})

it("compares the unrounded median of the paired ratios", () => {
  const budget = { 10: { responseOverListen: 2.8 } }
  const paired = stats(10, 10, [[1000, 2830], [1010, 2870], [1020, 2850], [1030, 2940], [1040, 2840]])
  expect(paired.response.median / paired.listen.median).toBeLessThan(2.8)
  expect(checkBudget([paired], budget)[0]).toMatchObject({ metric: "response/listen", value: 2.83, ok: false })

  const rows = checkBudget([stats(10, 10, [[1000, 2804]])], budget)
  expect(rows[0]).toMatchObject({ value: 2.804, ok: false })
  expect(formatBudget([rows[0]])).toContain("over by <0.01")
  expect(checkBudget([stats(10, 10, [[1000, 2800]])], budget)[0].ok).toBe(true)
  expect(checkBudget([stats(10, 10, [[1000, 2700], [1000, 2900]])], budget)[0]).toMatchObject({ value: 2.8, ok: true })
})

it("catches a pre-listen regression even if the response ratio improves", async () => {
  const budget = JSON.parse(await readFile(new URL("../scripts/bench/dev-start.budget.json", import.meta.url), "utf8"))
  const baseline = checkBudget([stats(10, 10, [[1600, 3900]])], budget)
  expect(baseline.every(row => row.ok)).toBe(true)
  const regressed = checkBudget([stats(10, 10, [[2400, 4700]])], budget)
  expect(regressed[0].value).toBeLessThan(baseline[0].value)
  expect(regressed.filter(row => !row.ok).map(row => row.metric)).toEqual(["listen"])
})

it.each([10, 100])("checks the paired ratio after lazy loading for %i Definitions", async (definitions) => {
  const budget = JSON.parse(await readFile(new URL("../scripts/bench/dev-start.budget.json", import.meta.url), "utf8"))
  const ratio = (listen: number, response: number) => checkBudget([stats(definitions, 13.3, [[listen, response]])], budget)[0]
  expect(ratio(756.8, 2389.3).ok).toBe(true)
  expect(ratio(1222.3, 3921.9).ok).toBe(true)
  expect(ratio(1222.3, 3921.9 * 1.15).ok).toBe(false)
  expect(ratio(750, 2700)).toMatchObject({ value: 3.6, ok: true })
  expect(ratio(750, 2701).ok).toBe(false)
  expect(checkBudget([stats(definitions, 13.3, [[1601, 3900]])], budget).filter(row => !row.ok).map(row => row.metric)).toEqual(["listen"])
})
