import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { createServer as createNetServer } from "node:net"
import { join, resolve } from "node:path"

import { findViteHubNitroDevEnvironment } from "@vite-hub/internal/dev-endpoint"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { createServer, resolveConfig } from "vite"
import { describe, expect, it, onTestFinished } from "vitest"

import { vitehub } from "../src/index.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"

import type { Plugin, UserConfig } from "vite"

const options = { agent: false, console: false, database: false, env: false, host: "node" } as const

function reactRouterStandIn(root: string): Plugin {
  return {
    name: "react-router",
    resolveId(id) {
      if (id === "virtual:react-router/server-build") return join(root, "app/server-build.ts")
      if (id === "react-router") return join(root, "app/react-router.ts")
    },
  }
}

async function frameworkApp(): Promise<string> {
  const root = await tempDir(".framework-entry-", import.meta.dirname)
  await mkdir(join(root, "app"))
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}\n')
  await writeFile(join(root, "app/server-build.ts"), 'export const routes = "first"\n')
  await writeFile(join(root, "app/react-router.ts"), `
    export function createRequestHandler(build, mode) {
      return (request, loadContext) => Response.json({ loadContext: loadContext ?? null, mode, path: new URL(request.url).pathname, routes: build.routes })
    }
  `)
  await writeFile(join(root, "app/entry-server.ts"), 'export default { fetch: () => Response.json({ entry: "app" }) }\n')
  return root
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createNetServer().listen(0, "127.0.0.1", () => {
      const address = probe.address()
      probe.close(() => done(typeof address === "object" && address ? address.port : 0))
    })
  })
}

async function devPage(root: string, config: UserConfig = {}): Promise<() => Promise<unknown>> {
  const server = await createServer({
    ...config,
    appType: "custom", root, configFile: false, logLevel: "silent",
    plugins: [reactRouterStandIn(root), vitehub(options)],
    server: { middlewareMode: true, hmr: { port: await freePort() } },
  })
  onTestFinished(() => server.close())
  const environment = findViteHubNitroDevEnvironment(server)
  if (!environment) throw new Error("Expected a Nitro dev environment.")
  return async () => (await environment.dispatchFetch(new Request("http://localhost:5173/page", { headers: { accept: "text/html" } }))).json()
}

describe("the server entry of a framework that exports no fetch handler", () => {
  it("serves React Router pages with no server file, also after a route changes", { timeout: 120_000 }, async () => {
    const root = await frameworkApp()
    const page = await devPage(root)
    expect(await page()).toEqual({ loadContext: null, mode: "development", path: "/page", routes: "first" })

    const build = join(root, "app/server-build.ts")
    await writeFile(build, (await readFile(build, "utf8")).replace("first", "edited"))
    await expect.poll(page, { interval: 500, timeout: 30_000 }).toMatchObject({ routes: "edited" })
  })

  it("leaves the server entry to an app that sets its own ssr input", { timeout: 120_000 }, async () => {
    const root = await frameworkApp()
    const page = await devPage(root, { environments: { ssr: { build: { rollupOptions: { input: "./app/entry-server.ts" } } } } })
    expect(await page()).toEqual({ entry: "app" })
  })

  it.each(["vitehub.config.ts", "nitro.config.ts"])("excludes plugins selected by %s from the child compiler", async (file) => {
    const root = await frameworkApp()
    await writeFile(join(root, file), "export default {}\n")
    const parent = await resolveConfig({
      configFile: false,
      logLevel: "silent",
      plugins: [reactRouterStandIn(root), vitehub({ ...options, host: undefined })],
      root,
    }, "build")
    const copies = parent.plugins.filter(plugin => /^@?vite-hub\//.test(plugin.name)).map(plugin => ({ ...plugin }))
    expect(copies.map(plugin => plugin.name)).toContain("vite-hub/deployment-host")
    const child = await resolveConfig({
      configFile: false,
      logLevel: "silent",
      plugins: [{ name: "react-router:virtual-modules" }, ...copies],
      root,
    }, "serve")
    expect(child.plugins.filter(plugin => /^@?vite-hub\//.test(plugin.name))).toEqual([])
  })

  it("stays out of the second Vite server in which React Router reads route modules", async () => {
    const root = await frameworkApp()
    const originals = await flattenPluginOptions(vitehub(options)) as Plugin[]
    const copies = originals.map(plugin => ({ ...plugin }))
    const names = async (plugins: Plugin[]) => (await resolveConfig({ configFile: false, logLevel: "silent", plugins, root }, "serve")).plugins
      .map(plugin => plugin.name).filter(name => /^@?vite-hub\/|^nitro:/.test(name))

    expect(await names([{ name: "react-router:virtual-modules" }, ...originals])).toEqual([])
    expect(await names([{ name: "react-router:virtual-modules" }, ...copies])).toEqual([])
    expect(await names([reactRouterStandIn(root), { name: "react-router:virtual-modules" }, ...copies])).toContain("vite-hub/framework-entry")
  })
})
