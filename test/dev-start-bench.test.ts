import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createServer, normalizePath } from "vite"
import { expect, it, vi } from "vitest"

import { measureRouteUpdate } from "../scripts/bench/dev-start.mjs"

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
