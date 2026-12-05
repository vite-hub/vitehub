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

it("fails the budget when a median is above it or a size has no budget", () => {
  const result = (definitions: number, response: number, rediscover: number) => ({ definitions, rediscover: { median: rediscover }, response: { median: response } })
  const rows = checkBudget([result(10, 900, 40), result(100, 1300, 60), result(1000, 2000, 90)], {
    10: { rediscover: 50, response: 1000 },
    100: { rediscover: 50, response: 1300 },
  })

  expect(rows.map(({ definitions, metric, ok }) => `${definitions} ${metric} ${ok}`)).toEqual([
    "10 response true",
    "10 rediscover true",
    "100 response true",
    "100 rediscover false",
    "1000 response false",
    "1000 rediscover false",
  ])
  const table = formatBudget(rows).split("\n")
  expect(table[0]).toMatch(/Definitions\s+metric\s+median\s+budget\s+result/)
  expect(table[4]).toMatch(/100\s+rediscover\s+60 ms\s+50 ms\s+over by 10 ms/)
  expect(table[5]).toMatch(/1000\s+response\s+2000 ms\s+none\s+no budget/)
})
