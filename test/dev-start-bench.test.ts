import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createServer, normalizePath } from "vite"
import { expect, it, vi } from "vitest"

import { checkBudget, formatBudget, measureRouteUpdate } from "../scripts/bench/dev-start.mjs"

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

it("gates the response on its ratio to the listen time and fails with the raw times", () => {
  const result = (definitions: number, listen: number, response: number, rediscover: number) => ({ definitions, listen: { median: listen }, rediscover: { median: rediscover }, response: { median: response } })
  const budget = {
    10: { rediscover: 50, response: 6000, responseOverListen: 2.8 },
    100: { rediscover: 50, response: 6000, responseOverListen: 2.8 },
  }
  const gate = (...results: ReturnType<typeof result>[]) => checkBudget(results, budget).map(({ definitions, metric, ok }) => `${definitions} ${metric} ${ok}`)

  expect(gate(result(10, 1000, 2400, 10), result(10, 1900, 4560, 10))).toEqual(["10 response/listen true", "10 response true", "10 rediscover true", "10 response/listen true", "10 response true", "10 rediscover true"])
  expect(gate(result(10, 1000, 2900, 10))).toContain("10 response/listen false")

  const rows = checkBudget([result(10, 1000, 2400, 10), result(100, 1500, 4500, 60), result(1000, 1000, 2000, 5)], budget)
  expect(rows.filter(row => !row.ok).map(({ definitions, metric }) => `${definitions} ${metric}`)).toEqual(["100 response/listen", "100 rediscover", "1000 response/listen", "1000 response", "1000 rediscover"])
  const table = formatBudget(rows).split("\n")
  expect(table[0]).toMatch(/Definitions\s+metric\s+value\s+limit\s+result\s+raw times/)
  expect(table[4]).toMatch(/100\s+response\/listen\s+3\s+2\.8\s+over by 0\.2\s+response 4500 ms, listen 1500 ms/)
  expect(table[6]).toMatch(/100\s+rediscover\s+60 ms\s+50 ms\s+over by 10 ms/)
  expect(table[7]).toMatch(/1000\s+response\/listen\s+2\s+none\s+no budget/)
})
