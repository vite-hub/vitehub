import { createServer, preview } from "vite"
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { matchesWebContainerRoute, webContainerHeaders, webContainerRouteRules, webContainerVitePlugin } from "../src/vite.ts"
import type { UserConfig } from "vite"

describe("matchesWebContainerRoute", () => {
  it("matches exact paths and /** prefixes", () => {
    const routes = ["/playground/**", "/tutorial"]
    expect(matchesWebContainerRoute("/playground", routes)).toBe(true)
    expect(matchesWebContainerRoute("/playground/", routes)).toBe(true)
    expect(matchesWebContainerRoute("/playground/agents/first", routes)).toBe(true)
    expect(matchesWebContainerRoute("/playgrounds", routes)).toBe(false)
    expect(matchesWebContainerRoute("/tutorial", routes)).toBe(true)
    expect(matchesWebContainerRoute("/tutorial/step-1", routes)).toBe(false)
    expect(matchesWebContainerRoute("/", routes)).toBe(false)
    expect(matchesWebContainerRoute("/anything", ["/**"])).toBe(true)
    expect(matchesWebContainerRoute("/play/editor", ["/play/**/"])).toBe(true)
  })
})

describe("webContainerRouteRules", () => {
  it("gives a rule for the base path and the paths below it, and keeps the other keys of a rule", () => {
    expect(webContainerRouteRules(["/play/**", "/tutorial/"], { "/play/**": { headers: { "x-frame-options": "DENY" }, prerender: true } })).toEqual({
      "/play": { headers: webContainerHeaders },
      "/play/**": { headers: { "x-frame-options": "DENY", ...webContainerHeaders }, prerender: true },
      "/tutorial": { headers: webContainerHeaders },
    })
    expect(webContainerRouteRules(["/**"])).toEqual({
      "/": { headers: webContainerHeaders },
      "/**": { headers: webContainerHeaders },
      "/webcontainer/connect/:id": { headers: { "Cross-Origin-Opener-Policy": "unsafe-none", "Cross-Origin-Embedder-Policy": "unsafe-none" } },
    })
  })
})

describe("webContainerVitePlugin", () => {
  it("rejects missing or relative routes", () => {
    expect(() => webContainerVitePlugin({ routes: [] })).toThrow(/at least one route/)
    expect(() => webContainerVitePlugin({ routes: ["playground"] })).toThrow(/must start with "\/"/)
  })

  it("adds the preview connection handler and keeps the Nitro rules of the app", async () => {
    const config: UserConfig & { nitro?: { handlers?: unknown[], routeRules?: Record<string, unknown> } } = { nitro: { routeRules: { "/api/**": { cors: true } } } }
    const hook = webContainerVitePlugin({ routes: ["/play/**"] }).config
    await (typeof hook === "function" ? hook : hook!.handler).call({} as never, config, { command: "build", mode: "production" })
    expect(config.nitro?.handlers).toContainEqual(expect.objectContaining({ method: "GET", route: "/webcontainer/connect/:id" }))
    expect(config.nitro?.routeRules).toEqual({
      "/api/**": { cors: true },
      "/play": { headers: webContainerHeaders },
      "/play/**": { headers: webContainerHeaders },
    })
  })

  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "vitehub-web-container-"))
    await writeFile(join(root, "index.html"), "<!doctype html><title>home</title>")
    await mkdir(join(root, "playground"))
    await writeFile(join(root, "playground/index.html"), "<!doctype html><title>playground</title>")
  })
  afterAll(async () => {
    await rm(root, { force: true, recursive: true })
  })

  async function headersOf(origin: string, path: string) {
    const response = await fetch(new URL(path, origin))
    await response.arrayBuffer()
    return {
      coep: response.headers.get("cross-origin-embedder-policy"),
      coop: response.headers.get("cross-origin-opener-policy"),
    }
  }

  async function expectPreviewConnection(origin: string) {
    const response = await fetch(new URL("/webcontainer/connect/abc12345", origin))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/html")
    expect(response.headers.get("cross-origin-opener-policy")).toBe("unsafe-none")
    expect(response.headers.get("cross-origin-embedder-policy")).toBe("unsafe-none")
    expect(await response.text()).toContain("setupConnect()")
  }

  const isolated = { coep: webContainerHeaders["Cross-Origin-Embedder-Policy"], coop: webContainerHeaders["Cross-Origin-Opener-Policy"] }
  const plain = { coep: null, coop: null }

  it("keeps the preview connection open inside an isolated route in vite dev", async () => {
    const server = await createServer({
      appType: "mpa",
      configFile: false,
      logLevel: "silent",
      plugins: [webContainerVitePlugin({ routes: ["/playground/**", "/webcontainer/**"] })],
      root,
      server: { host: "127.0.0.1", port: 0 },
    })
    await server.listen()
    try {
      const origin = server.resolvedUrls!.local[0]!
      expect(await headersOf(origin, "/playground/")).toEqual(isolated)
      expect(await headersOf(origin, "/")).toEqual(plain)
      expect(await headersOf(origin, "/webcontainer/connect/abc12345/extra")).toEqual(isolated)
      await expectPreviewConnection(origin)
    }
    finally {
      await server.close()
    }
  })

  it("sets the isolation headers only on configured routes in vite preview", async () => {
    await mkdir(join(root, "dist/playground"), { recursive: true })
    await writeFile(join(root, "dist/index.html"), "<!doctype html><title>home</title>")
    await writeFile(join(root, "dist/playground/index.html"), "<!doctype html><title>playground</title>")
    const server = await preview({
      appType: "mpa",
      configFile: false,
      logLevel: "silent",
      plugins: [webContainerVitePlugin({ routes: ["/playground/**"] })],
      preview: { host: "127.0.0.1", port: 0 },
      root,
    })
    try {
      const origin = server.resolvedUrls!.local[0]!
      expect(await headersOf(origin, "/playground/")).toEqual(isolated)
      expect(await headersOf(origin, "/")).toEqual(plain)
      await expectPreviewConnection(origin)
    }
    finally {
      await server.close()
    }
  })
})
