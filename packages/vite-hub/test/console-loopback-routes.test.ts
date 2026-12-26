import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { useViteHubDevPeerKey, viteHubDevPeerDevHandler, viteHubDevPeerKeyEnv } from "@vite-hub/internal/dev-peer"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { addConsoleRpcHandler } from "../src/console/nitro.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { consoleRealtimeAccess, installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleDevelopment } from "../src/console/runtime/server/development.ts"
import { loadConsoleOperation, loadConsoleRuntime } from "../src/console/runtime/server/runtime.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { consoleBuiltinSectionIds } from "../src/console/runtime/sections.ts"
import { consoleVitePlugin } from "../src/console/vite.ts"
import { consoleEvent, routeRequest } from "./console-event.ts"

import type { ConsoleRequestEvent } from "../src/console/runtime/server/request.ts"

vi.mock("../src/console/runtime/server/runtime.ts", () => ({
  consoleRuntimeAgentHints: () => undefined,
  loadConsoleOperation: vi.fn(async () => undefined),
  loadConsoleRuntime: vi.fn(async () => undefined),
  loadConsoleRuntimePart: vi.fn(async () => undefined),
  loadConsoleRuntimeParts: vi.fn(async () => undefined),
}))

type Registration = { handler: string, method?: string | string[], middleware?: boolean, route?: string }

const sections = [...consoleBuiltinSectionIds, "auth", "schedules"]
const serverRoot = new URL("../src/console/runtime/server/", import.meta.url)
const forgedLocal = { "host": "localhost:3000", "origin": "http://localhost:3000", "x-forwarded-for": "127.0.0.1", "x-forwarded-host": "localhost:3000", "x-real-ip": "127.0.0.1" }

async function registeredConsoleRoutes(): Promise<Registration[]> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-console-loopback-"))
  try {
    await writeFile(join(root, "package.json"), `${JSON.stringify({ name: "console-loopback" })}\n`)
    const plugin = consoleVitePlugin({ console: { auth: false }, sections })
    const configHook = plugin.config
    if (!configHook) throw new TypeError("Expected a Console config hook.")
    const config: { nitro?: { handlers: Registration[] }, root: string } = { root }
    await Reflect.apply("handler" in configHook ? configHook.handler : configHook, {}, [config, { command: "serve", mode: "development" }])
    const nuxt: { handlers?: Registration[] } = {}
    addConsoleRpcHandler(nuxt, "/runtime")
    const all = [...config.nitro?.handlers ?? [], ...nuxt.handlers ?? []].filter(entry => !entry.middleware && entry.route)
    return all.filter((entry, index) => all.findIndex(other => other.route === entry.route && other.handler.endsWith(basename(entry.handler))) === index)
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
}

function sourceFile(handler: string): string {
  const match = /\/server\/([\w.-]+)\.js$/.exec(handler)
  if (!match) throw new TypeError(`${handler} is not a Console server route.`)
  return `${match[1]}.ts`
}

type RouteCase = { file: string, method: "GET" | "POST", path: string }

const routeCases: RouteCase[] = [
  { file: "entry.ts", method: "POST", path: "/_vitehub/rpc/sections.list" },
  { file: "entry.ts", method: "GET", path: "/_vitehub" },
  { file: "entry.ts", method: "GET", path: "/_vitehub/agents" },
  { file: "entry-hosted-comments.ts", method: "POST", path: "/_vitehub/rpc/sections.list" },
  { file: "entry-hosted-comments.ts", method: "GET", path: "/_vitehub" },
  { file: "entry-hosted-comments.ts", method: "GET", path: "/_vitehub/agents" },
  { file: "entry-site-access.ts", method: "POST", path: "/_vitehub/rpc/sections.list" },
  { file: "entry-site-access.ts", method: "GET", path: "/_vitehub" },
  { file: "entry-site-access.ts", method: "GET", path: "/_vitehub/agents" },
  { file: "entry-site-access.ts", method: "GET", path: "/_vitehub/site" },
  { file: "entry-site-access.ts", method: "POST", path: "/_vitehub/site" },
]

function remoteRequest({ method, path }: RouteCase, remoteAddress?: string): ConsoleRequestEvent {
  return consoleEvent({
    url: `http://localhost:3000${path}`,
    method,
    headers: { ...forgedLocal, "accept": "application/json", "content-type": "application/json", [consoleRpcHeader]: "1" },
    ...(method === "GET" ? {} : { body: { input: {}, operation: "definitions.list" } }),
    ...(remoteAddress ? { remoteAddress } : {}),
  })
}

async function codeOf(response: Response): Promise<unknown> {
  try {
    const body = Object(await response.json())
    return Reflect.get(Object(Reflect.get(body, "failure") ?? body), "code")
  }
  catch {
    return undefined
  }
}

beforeEach(() => {
  installConsoleDevelopment("/work/app", true)
  installConsoleSections("/work/app", sections)
})

afterEach(() => {
  vi.unstubAllEnvs()
  Reflect.deleteProperty(process.env, viteHubDevPeerKeyEnv)
  installConsoleDevelopment("/work/app", false)
  installConsoleAccess({ mode: "open" })
  vi.mocked(loadConsoleOperation).mockClear()
  vi.mocked(loadConsoleRuntime).mockClear()
})

describe.each(["local", "open"] as const)("every Console route of a %s development Console", (mode) => {
  beforeEach(() => installConsoleAccess({ mode }))

  it("refuses a remote client with CONSOLE_LOOPBACK_ONLY before the route runs", { timeout: 30_000 }, async () => {
    const routes = await registeredConsoleRoutes()
    expect(routes.map(entry => [entry.route, sourceFile(entry.handler)])).toEqual(["entry-hosted-comments.ts", "entry.ts"].flatMap(file => ["/_vitehub/**", "/_vitehub", "/_vitehub/rpc/**", "/_vitehub/site"].map(path => [path, file])))
    for (const peer of [
      { key: true, remoteAddress: undefined },
      { key: true, remoteAddress: "127.0.0.1" },
      { key: false, remoteAddress: "192.168.0.38" },
      { key: false, remoteAddress: "127.0.0.1" },
      { key: false, remoteAddress: undefined },
    ]) {
      if (peer.key) useViteHubDevPeerKey()
      else vi.stubEnv(viteHubDevPeerKeyEnv, undefined)
      for (const entry of routeCases) {
        const label = `${entry.method} ${entry.path} (${entry.file}), key ${peer.key}, address ${peer.remoteAddress}`
        const route: unknown = (await import(new URL(entry.file, serverRoot).href)).default
        if (!(route instanceof Object) || !("fetch" in route) || !(route.fetch instanceof Function)) throw new TypeError(`${label} must default-export a Fetchable route.`)
        const response: unknown = await route.fetch(routeRequest(remoteRequest(entry, peer.remoteAddress)))
        if (!(response instanceof Response)) throw new TypeError(`${label} must answer with a Response.`)
        expect(response.status, label).toBe(403)
        await expect(codeOf(response), label).resolves.toBe("CONSOLE_LOOPBACK_ONLY")
      }
      expect(loadConsoleOperation).not.toHaveBeenCalled()
      expect(loadConsoleRuntime).not.toHaveBeenCalled()
      vi.unstubAllEnvs()
    }
  })

  it("serves the same routes to this machine", { timeout: 30_000 }, async () => {
    useViteHubDevPeerKey()
    for (const entry of routeCases) {
      const request = remoteRequest(entry)
      const standard = request["~standard"]
      const url = new URL(standard.req.url)
      const node = { headers: { host: "localhost:3000" } as Record<string, string>, method: standard.req.method, socket: { remoteAddress: "127.0.0.1" }, url: url.pathname }
      await viteHubDevPeerDevHandler({ runtime: { node: { req: node } } })
      standard.req.headers.set("x-vitehub-dev-peer", node.headers["x-vitehub-dev-peer"]!)
      standard.req.headers.delete("x-forwarded-host")
      const route: unknown = (await import(new URL(entry.file, serverRoot).href)).default
      if (!(route instanceof Object) || !("fetch" in route) || !(route.fetch instanceof Function)) throw new TypeError(`${entry.file} must default-export a Fetchable route.`)
      const response: unknown = await Promise.resolve(route.fetch(routeRequest(request))).catch((error: unknown) => error)
      const code = response instanceof Response ? await codeOf(response) : undefined
      expect(code, `${entry.method} ${entry.path} (${entry.file})`).not.toBe("CONSOLE_LOOPBACK_ONLY")
    }
    expect(loadConsoleOperation).toHaveBeenCalled()
  })
})

describe("Console access outside its routes", () => {
  beforeEach(() => {
    installConsoleAccess({ mode: "open" })
    useViteHubDevPeerKey()
  })

  const remote = () => consoleEvent({ url: "http://localhost:3000/_vitehub/realtime/content/doc", headers: forgedLocal })

  it("closes Console Realtime rooms to a remote client", async () => {
    const access = consoleRealtimeAccess("agents")
    expect(await access.authorize({ event: remote(), mode: "read" })).toBe(false)
    expect(await access.identify({ event: remote() })).toBeNull()
    expect(await access.user({ event: remote() })).toBeNull()
  })
})
