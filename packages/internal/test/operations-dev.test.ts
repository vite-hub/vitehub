import { afterEach, describe, expect, it, vi } from "vitest"
import * as v from "valibot"
import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { useViteHubDevPeerKey, viteHubDevPeerDevHandler, viteHubDevPeerHeader, viteHubDevPeerKeyEnv } from "../src/dev-peer.ts"
import { createStandaloneOperationHandler } from "../src/operations-dev.ts"
import { publishStandaloneOperationServer } from "../src/operations-vite.ts"
import { findViteHubDevServerUrl, readViteHubDevServerFile } from "../src/cli.ts"
import { callOperationFromCli, defineOperation, operationExpectedRootsHeader, projectRootHash } from "../src/operations.ts"
import { tempDir } from "./support/temp.ts"

function fixture() {
  const run = vi.fn((input: { text: string }) => input.text)
  const operation = defineOperation({ name: "test.echo", description: "Echo.", input: v.object({ text: v.string() }), kind: "write", mcp: { catalog: true }, report: output => `Echoed ${output}.`, section: "test", run })
  const large = defineOperation({ ...operation, name: "test.large", http: { maxBytes: 128 * 1024 } })
  const handler = createStandaloneOperationHandler([{ operations: [operation, large], plugin: "test" }], "/server/project")
  const request = (call: { operation: string, input: unknown }, headers: Record<string, string> = {}, ip: string | null = "127.0.0.1") => Object.assign(new Request(`http://localhost/_vitehub/rpc/${call.operation}`, {
    method: "POST", headers: { "content-type": "application/json", "x-vitehub-console": "1", ...headers }, body: JSON.stringify(call.input),
  }), ip ? { ip } : {})
  return { handler, run, request }
}

afterEach(() => {
  vi.unstubAllEnvs()
  Reflect.deleteProperty(process.env, viteHubDevPeerKeyEnv)
})

describe("local operation RPC", () => {
  it("uses project identity for discovered targets but not explicit deployment URLs", async () => {
    const { handler, run } = fixture()
    const fetch: typeof globalThis.fetch = (url, init) => handler.fetch(Object.assign(new Request(url, init), { ip: "127.0.0.1" }))
    const result = await callOperationFromCli({ rootDir: "/client/project", env: {}, url: "http://localhost", fetch }, "test.echo", { text: "deployed" })
    expect(result).toMatchObject({ ok: true, output: "deployed" })
    const stale = await callOperationFromCli({ rootDir: "/client/project", env: { VITEHUB_DEV_SERVER_URL: "http://localhost" }, fetch }, "test.echo", { text: "wrong project" })
    expect(stale).toMatchObject({ ok: false, failure: { code: "INTERNAL_R0025" } })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it.each([
    { origin: "https://foreign.test" }, { "sec-fetch-site": "cross-site" }, { host: "attacker.test" },
    { "x-forwarded-host": "public.test" }, { "x-vitehub-console": "" },
  ])("refuses an untrusted request before running an operation: %j", async (headers) => {
    const { handler, run, request } = fixture()
    expect((await handler.fetch(request({ operation: "test.echo", input: { text: "unsafe" } }, headers))).status).toBe(403)
    expect(run).not.toHaveBeenCalled()
  })

  it("rejects a nonlocal peer even with a localhost Host", async () => {
    const { handler, run, request } = fixture()
    const req = request({ operation: "test.echo", input: { text: "unsafe" } })
    Object.assign(req, { ip: "192.0.2.4" })
    expect((await handler.fetch(req)).status).toBe(403)
    expect(run).not.toHaveBeenCalled()
  })

  it("refuses a peer without an address, whatever headers it sends", async () => {
    const { handler, run, request } = fixture()
    const forged = { "x-forwarded-for": "127.0.0.1", "x-real-ip": "127.0.0.1" }
    expect((await handler.fetch(request({ operation: "test.echo", input: { text: "unsafe" } }, forged, null))).status).toBe(403)
    expect(run).not.toHaveBeenCalled()
  })

  it("refuses a forwarded request on the direct-peer path before running the operation", async () => {
    const { handler, run, request } = fixture()
    const body = { operation: "test.echo", input: { text: "local" } }
    expect((await handler.fetch(request(body))).status).toBe(200)
    expect((await handler.fetch(request(body, { host: "localhost", "x-forwarded-for": "203.0.113.9" }))).status).toBe(403)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("trusts only the front process's evidence when the worker has a key", async () => {
    const { handler, run, request } = fixture()
    useViteHubDevPeerKey()
    const signed = async (remoteAddress: string, headers: Record<string, string> = {}) => {
      const req = { headers: { host: "localhost", ...headers }, method: "POST", socket: { remoteAddress }, url: "/_vitehub/rpc/test.echo" }
      await viteHubDevPeerDevHandler({ runtime: { node: { req } } })
      return Object.fromEntries(Object.entries(req.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    }
    const body = { operation: "test.echo", input: { text: "local" } }
    expect((await handler.fetch(request(body, await signed("127.0.0.1"), null))).status).toBe(200)
    expect((await handler.fetch(request(body, await signed("127.0.0.1")))).status).toBe(200)
    expect(run).toHaveBeenCalledTimes(2)
    expect((await handler.fetch(request(body, await signed("192.168.0.38", { [viteHubDevPeerHeader]: "v1.forged" })))).status).toBe(403)
    expect((await handler.fetch(request(body, await signed("127.0.0.1", { "x-forwarded-for": "203.0.113.9" }), null))).status).toBe(403)
    expect((await handler.fetch(request(body, {}, "127.0.0.1"))).status).toBe(403)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("validates input and applies the selected operation's byte limit", async () => {
    const { handler, request } = fixture()
    const headers = { [operationExpectedRootsHeader]: projectRootHash("/server/project") }
    expect((await handler.fetch(request({ operation: "test.echo", input: { text: 42 } }, headers))).status).toBe(400)
    const input = { text: "x".repeat(70 * 1024) }
    expect((await handler.fetch(request({ operation: "test.echo", input }))).status).toBe(413)
    expect((await handler.fetch(request({ operation: "test.large", input }))).status).toBe(200)
    expect((await handler.fetch(request({ operation: "test.large", input: { text: "x".repeat(130 * 1024) } }))).status).toBe(413)
  })

  it.each(["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__", "then", "test.missing"])("refuses %s as an unknown operation", async (name) => {
    const { handler, run, request } = fixture()
    const response = await handler.fetch(request({ operation: name, input: { text: "x" } }))
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ ok: false, failure: { code: "WHOCALLS_UNKNOWN_OPERATION", why: expect.stringContaining(`No operation is named ${JSON.stringify(name)}.`) } })
    expect(run).not.toHaveBeenCalled()
  })

  it("refuses a request without an operation name before running an operation", async () => {
    const { handler, run } = fixture()
    const response = await handler.fetch(Object.assign(new Request("http://localhost/_vitehub/rpc", { body: "{}", headers: { "content-type": "application/json", "x-vitehub-console": "1" }, method: "POST" }), { ip: "127.0.0.1" }))
    expect(response.status).toBe(404)
    expect(run).not.toHaveBeenCalled()
  })

  it("answers with a whocalls Result, and a failure without the stack", async () => {
    const { handler, request } = fixture()
    await expect((await handler.fetch(request({ operation: "test.echo", input: { text: "hi" } }))).json()).resolves.toMatchObject({ ok: true, operation: "test.echo", output: "hi" })
    const failed = await (await handler.fetch(request({ operation: "test.echo", input: { text: 42 } }))).json()
    expect(failed).toMatchObject({ ok: false, failure: { code: "WHOCALLS_INVALID_INPUT" } })
    expect(JSON.stringify(failed)).not.toContain("    at ")
  })

  it("runs a call as the CLI", async () => {
    const operation = defineOperation({ name: "test.surface", description: "Surface.", input: v.object({}), kind: "read", mcp: { catalog: true }, section: "test", run: (_input, ctx) => ({ caller: ctx.caller, surface: ctx.app.surface }) })
    const handler = createStandaloneOperationHandler([{ operations: [operation], plugin: "test" }], "/server/project")
    const response = await handler.fetch(Object.assign(new Request("http://localhost/_vitehub/rpc/test.surface", { body: "{}", headers: { "content-type": "application/json", "x-vitehub-console": "1" }, method: "POST" }), { ip: "127.0.0.1" }))
    await expect(response.json()).resolves.toMatchObject({ ok: true, output: { caller: "http", surface: "cli" } })
  })
})

describe("standalone operation installation", () => {
  it("publishes the listening address once and removes it on close", async () => {
    const root = await tempDir(".operations-discovery-", import.meta.dirname)
    const http = Object.assign(new EventEmitter(), {
      listening: false,
      address: () => ({ address: "127.0.0.1", family: "IPv4", port: 5179 }),
    })
    const server = {
      config: { root, base: "/portal/", server: {}, nitro: { handlers: [{ handler: join(root, ".vitehub/nitro/operations/rpc.mjs") }] } },
      httpServer: http, resolvedUrls: null,
    }
    publishStandaloneOperationServer(server)
    publishStandaloneOperationServer(server)
    expect(http.listenerCount("listening")).toBe(1)
    expect(readViteHubDevServerFile(root)).toBeUndefined()
    http.emit("listening")
    expect(findViteHubDevServerUrl([root], {})).toBe("http://127.0.0.1:5179/portal/")
    http.emit("close")
    expect(readViteHubDevServerFile(root)).toBeUndefined()
  })

  it("signs loopback requests in the dev server that serves the transport", async () => {
    const root = await tempDir(".operations-install-", import.meta.dirname)
    vi.stubEnv(viteHubDevPeerKeyEnv, undefined)
    const { installStandaloneOperationRpc } = await import("../src/operations-vite.ts")
    const config = { root, plugins: [{ name: "@vite-hub/kv/vite", vitehub: { operations: [{ module: "/kv/dist/operations.js" }] } }] }
    await installStandaloneOperationRpc(config, "serve", "/kv/dist/operations.js")
    const nitro = Reflect.get(config, "nitro") as { devHandlers: Array<{ handler?: unknown }> }
    expect(nitro.devHandlers.map(entry => entry.handler)).toEqual([viteHubDevPeerDevHandler])
    expect(process.env[viteHubDevPeerKeyEnv]).toBe(useViteHubDevPeerKey())
  })

  it("serves the Flags operations from the Flags plugin alone", async () => {
    const root = await tempDir(".operations-install-", import.meta.dirname)
    const { installStandaloneOperationRpc } = await import("../src/operations-vite.ts")
    const module = "@vite-hub/flags/operations"
    const config = { root, plugins: [{ name: "@vite-hub/flags/vite", vitehub: { operations: [{ export: "flagsOperations", module }] } }] }
    await installStandaloneOperationRpc(config, "serve", module)
    expect(await readFile(join(root, ".vitehub/nitro/operations/rpc.mjs"), "utf8")).toContain(`import { createStandaloneOperationHandler } from ${JSON.stringify(module)}`)
  })

  it.each(["kv-first", "forms-first"])("refreshes discovered Forms operations with relocated owner modules: %s", async (order) => {
    const root = await tempDir(".operations-install-", import.meta.dirname)
    const { installStandaloneOperationRpc } = await import("../src/operations-vite.ts")
    const kvModule = "/kv/dist/operations.js"
    const formsModule = "@vite-hub/forms/operations"
    let discovered = false
    const kv = { name: "@vite-hub/kv/vite", vitehub: { operations: [{ module: kvModule }] } }
    const forms = { name: "@vite-hub/forms/vite", vitehub: { operations: () => discovered ? [{ module: formsModule }] : [] } }
    const config = { root, plugins: order === "kv-first" ? [kv, forms] : [forms, kv] }
    const handler = join(root, ".vitehub/nitro/operations/rpc.mjs")
    await installStandaloneOperationRpc(config, "serve", kvModule)
    expect(await readFile(handler, "utf8")).not.toContain(formsModule)

    discovered = true
    await installStandaloneOperationRpc(config, "serve", formsModule)
    const source = await readFile(handler, "utf8")
    expect(source).toContain(`import { createStandaloneOperationHandler } from ${JSON.stringify(order === "kv-first" ? kvModule : formsModule)}`)
    expect(source).toMatch(new RegExp(`^import \\* as \\w+ from ${JSON.stringify(formsModule)}$`, "m"))
    const nitro = Reflect.get(config, "nitro") as { handlers: Array<{ handler: string }>, devHandlers: Array<{ handler?: unknown }> }
    expect(nitro.handlers).toEqual([{ handler, meta: { vitehubOwnAccess: true }, route: "/_vitehub/rpc/**" }])
    expect(nitro.devHandlers.map(entry => entry.handler)).toEqual([viteHubDevPeerDevHandler])
  })

  it("serves the operations of Quotas without vite-hub", async () => {
    const root = await tempDir(".operations-install-", import.meta.dirname)
    const { installStandaloneOperationRpc } = await import("../src/operations-vite.ts")
    const module = "@vite-hub/quotas/operations"
    const config = { root, plugins: [{ name: "@vite-hub/quotas/vite", vitehub: { operations: [{ module }] } }] }
    await installStandaloneOperationRpc(config, "serve", module)
    const handler = join(root, ".vitehub/nitro/operations/rpc.mjs")
    expect(await readFile(handler, "utf8")).toContain(`import { createStandaloneOperationHandler } from ${JSON.stringify(module)}`)
    const nitro = Reflect.get(config, "nitro") as { handlers: Array<{ handler: string }> }
    expect(nitro.handlers).toEqual([{ handler, meta: { vitehubOwnAccess: true }, route: "/_vitehub/rpc/**" }])
  })

  it.each(["build", "root-disabled", "console"])("leaves the transport absent when another policy owns it: %s", async (mode) => {
    const { installStandaloneOperationRpc } = await import("../src/operations-vite.ts")
    const config = { root: "/unused", plugins: mode === "build" ? [] : [{ name: mode === "console" ? "vite-hub/console" : "vite-hub/dependencies" }] }
    await installStandaloneOperationRpc(config, mode === "build" ? "build" : "serve", "/kv/dist/operations.js")
    expect(Reflect.get(config, "nitro")).toBeUndefined()
  })
})
