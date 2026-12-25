import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { consoleVitePlugin } from "../src/console/vite.ts"
import { runPluginHook, tempDir } from "./support/temp-dir.ts"

describe("Console dev-server discovery", () => {
  it("publishes the listening address before Vite assigns resolvedUrls and removes it on close", async () => {
    const root = await tempDir(".dev-discovery-", undefined, { parent: import.meta.dirname })
    const http = Object.assign(new EventEmitter(), { listening: false, address: () => ({ address: "127.0.0.1", port: 5179, family: "IPv4" }) })
    await runPluginHook(consoleVitePlugin({}), "configureServer", [{ httpServer: http, resolvedUrls: null, config: { root, base: "/app/", server: {} }, watcher: new EventEmitter() }])
    http.emit("listening")
    expect(JSON.parse(await readFile(join(root, ".vitehub/dev-server.json"), "utf8"))).toMatchObject({ root, url: "http://127.0.0.1:5179/app/" })
    http.emit("close")
    await expect(readFile(join(root, ".vitehub/dev-server.json"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("leaves discovery to the host when Vite runs in middleware mode, as in Nuxt", async () => {
    const root = await tempDir(".dev-discovery-", undefined, { parent: import.meta.dirname })
    const http = Object.assign(new EventEmitter(), { listening: true, address: () => ({ address: "::1", port: 3000, family: "IPv6" }) })
    await runPluginHook(consoleVitePlugin({}), "configureServer", [{ httpServer: http, resolvedUrls: null, config: { root, base: "/_nuxt/", server: { middlewareMode: true } }, watcher: new EventEmitter() }])
    await expect(readFile(join(root, ".vitehub/dev-server.json"))).rejects.toMatchObject({ code: "ENOENT" })
  })
})
