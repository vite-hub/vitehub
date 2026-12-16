import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { runInNewContext } from "node:vm"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineConsoleAuthorize } from "../src/console/auth.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleDevelopment } from "../src/console/runtime/server/development.ts"

import { bindConsoleAccess, consoleRealtimeAccess, installConsoleAccess, localConsoleUser, withConsoleAccess } from "../src/console/runtime/server/access.ts"
import { consoleOperationRegistry, handleConsoleRpcRequest } from "../src/console/runtime/server/rpc.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { consoleVitePlugin, resolveConsoleAccessBuild, resolveConsoleOptions, resolveConsoleUrl } from "../src/console/vite.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { hostManagedAuthorize } from "./support/console-authorize.ts"
import { handleConsoleRpcRequest as handleGuardedRpcRequest } from "./support/console-rpc.ts"

import { signConsoleRequest, type ConsoleCaller } from "@vite-hub/internal/console-signature"
import { VITEHUB_NITRO_CONFIG_CONTEXT } from "@vite-hub/internal/build/vite"

import type { ResolvedAuthViteConfig } from "@vite-hub/auth"
import type { ConsoleAuthorize } from "../src/console/auth.ts"
import type { ConsoleAccess, ConsoleAccessPolicy } from "../src/console/runtime/server/access.ts"
import type { ConsoleRequestEvent } from "../src/console/runtime/server/request.ts"
import { requestEvent, routeRequest } from "./console-event.ts"
import { consoleEvent } from "./console-event.ts"
import { signedConsoleAccess } from "./support/console-signature.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

const policyKey = Symbol.for("vitehub.console.access")
const serverRoot = fileURLToPath(new URL("../src/console/runtime/server/", import.meta.url))

function event(headers: Record<string, string> = {}): ConsoleRequestEvent {
  return requestEvent(new Request("http://vitehub.local/_vitehub/api/data", { headers }))
}

async function run(policy: ConsoleAccessPolicy | undefined, request = event()) {
  if (policy) installConsoleAccess(policy)
  else Reflect.deleteProperty(globalThis, policyKey)
  const handler = vi.fn((_event: ConsoleRequestEvent, access: ConsoleAccess) => access)
  const result = await withConsoleAccess(handler, { anySection: true })(request)
  return { handler, result }
}

async function rejection(result: unknown): Promise<{ code: string, docs: string, fix: string, message: string, status: number }> {
  if (!(result instanceof Response)) throw new TypeError("Expected a rejection Response.")
  const json: unknown = await result.json()
  const failure: unknown = json instanceof Object ? Reflect.get(json, "failure") : undefined
  const body = failure instanceof Object ? { ...failure, message: Reflect.get(failure, "why") } : json
  const field = (name: string) => body instanceof Object && name in body ? String(Reflect.get(body, name)) : ""
  return { code: field("code"), docs: field("docs"), fix: field("fix"), message: field("message"), status: result.status }
}

afterEach(() => {
  installConsoleDevelopment("/test/app", false)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  Reflect.deleteProperty(globalThis, policyKey)
})

beforeEach(async () => {
  await installViteHubConsoleOperations()
})

describe("Console data route contract", () => {
  it("guards every Console data route with withConsoleAccess()", async () => {
    const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url))
    const ownerRoots = (await readdir(sourceRoot, { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(entry => join(sourceRoot, entry.name, "console"))
    const roots = [serverRoot, ...ownerRoots.filter(root => existsSync(root))]
    const files = (await Promise.all(roots.map(async root => (await readdir(root)).filter(file => file.endsWith(".ts")).map(file => join(root, file))))).flat().sort()
    const routes: string[] = []
    for (const file of files) {
      if (!/^export default /m.test(await readFile(file, "utf8"))) continue
      routes.push(file)
    }
    expect(routes.map(file => basename(file))).toContain("invocation-workspace.get.ts")
    expect(routes.map(file => basename(file))).toContain("rpc.ts")

    for (const file of routes) {
      Reflect.deleteProperty(globalThis, policyKey)
      const route: unknown = (await import(file)).default
      const fetchRoute: unknown = route instanceof Object ? Reflect.get(route, "fetch") : undefined
      const result: unknown = fetchRoute instanceof Function
        ? await Reflect.apply(fetchRoute, route, [routeRequest(event())])
        : route instanceof Function ? await route(event()) : undefined
      if (result === undefined) throw new TypeError(`${file} must default-export a route.`)
      expect(result, `${file} must call withConsoleAccess() before it reads data`).toBeInstanceOf(Response)
      await expect(rejection(result), file).resolves.toMatchObject({ code: "CONSOLE_ACCESS_NOT_CONFIGURED", message: expect.stringContaining("Console access is not configured"), status: 500 })
    }
  })
})

describe("Console access policies", () => {
  it("takes console: true as signed calls, and console.auth: false as an open development Console", async () => {
    expect(resolveConsoleOptions(true)).toEqual({})
    expect(resolveConsoleOptions({ auth: false })).toEqual({ auth: false })
    expect(resolveConsoleOptions(false)).toBeUndefined()
    const root = await mkdtemp(join(tmpdir(), "vitehub-console-options-"))
    try {
      expect(resolveConsoleAccessBuild({}, { root })).toEqual({ mode: "token" })
      expect(resolveConsoleAccessBuild({ auth: false }, { root })).toEqual({ mode: "open" })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("refuses an unknown console.auth value", () => {
    expect(() => resolveConsoleOptions({ auth: "public" })).toThrow(expect.objectContaining({ code: "VITE_HUB_B0004" }))
    expect(() => resolveConsoleOptions("yes")).toThrow(expect.objectContaining({ code: "VITE_HUB_B0004" }))
  })

  it("takes console.url as the origin of a self-hosted Console", () => {
    expect(resolveConsoleUrl(resolveConsoleOptions(true))).toBeUndefined()
    expect(resolveConsoleUrl(resolveConsoleOptions({ url: "https://console.example.com" }))).toBe("https://console.example.com")
    expect(resolveConsoleUrl(resolveConsoleOptions({ url: "https://Console.Example.com:8443/" }))).toBe("https://console.example.com:8443")
    expect(resolveConsoleUrl(resolveConsoleOptions({ url: "http://localhost:3000" }))).toBe("http://localhost:3000")
    expect(resolveConsoleUrl(resolveConsoleOptions({ url: "http://[::1]:3000" }))).toBe("http://[::1]:3000")
    for (const url of ["http://console.example.com", "https://console.example.com/console", "https://console.example.com/?a=1", "https://user@console.example.com", "console.example.com", "ftp://console.example.com", 42]) {
      expect(() => resolveConsoleOptions({ url })).toThrow(expect.objectContaining({ code: "VITE_HUB_B0004", message: expect.stringContaining("console.url must be") }))
    }
    expect(() => resolveConsoleOptions({ url: "https://admin:secret@console.example.com" })).toThrow(expect.objectContaining({ message: expect.not.stringContaining("secret") }))
  })

  it.each([false, true])("builds console.url into the app, with the Nitro config context %s", async (nitroContext) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-console-url-"))
    try {
      await writeFile(join(root, "package.json"), "{}\n")
      const plugin = consoleVitePlugin({ console: { auth: false, url: "https://console.example.com" }, sections: [] })
      const configHook = plugin.config
      if (!configHook) throw new TypeError("Expected a console config hook.")
      const configHandler = "handler" in configHook ? configHook.handler : configHook
      const config: { nitro?: { replace?: Record<string, string> }, root: string, [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean } = { root, ...(nitroContext ? { [VITEHUB_NITRO_CONFIG_CONTEXT]: true } : {}) }
      const result: unknown = await Reflect.apply(configHandler, {}, [config, { command: "serve", mode: "development" }])
      const define = { __VITEHUB_APP_BASE_URL__: JSON.stringify("/"), __VITEHUB_CONSOLE_URL__: JSON.stringify("https://console.example.com") }
      expect(result).toEqual({ define })
      expect(config.nitro?.replace).toEqual(nitroContext ? define : undefined)

      const hosted = consoleVitePlugin({ console: { auth: false }, sections: [] })
      const hostedHook = hosted.config
      if (!hostedHook) throw new TypeError("Expected a console config hook.")
      const hostedHandler = "handler" in hostedHook ? hostedHook.handler : hostedHook
      await expect(Reflect.apply(hostedHandler, {}, [{ root }, { command: "serve", mode: "development" }])).resolves.toEqual({ define: { __VITEHUB_APP_BASE_URL__: JSON.stringify("/") } })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("hides the sections that console.sections turns off, and accepts only false", () => {
    const root = process.cwd()
    expect(resolveConsoleAccessBuild(resolveConsoleOptions({ auth: false, sections: { content: false } })!, { root })).toEqual({ hiddenSections: ["content"], mode: "open" })
    expect(resolveConsoleAccessBuild(resolveConsoleOptions({ auth: false, sections: {} })!, { root })).toEqual({ mode: "open" })
    expect(() => resolveConsoleOptions({ auth: false, sections: { content: true } })).toThrow(/console\.sections maps a section id to false/)
    expect(() => resolveConsoleOptions({ auth: false, sections: ["content"] })).toThrow(/console\.sections/)
  })

  it("accepts access callbacks created in another runtime realm", async () => {
    const authorize = runInNewContext("({ request }) => request.headers.get('x-role') === 'admin'") as unknown as ConsoleAuthorize
    const handler = runInNewContext("(_event, access) => access.mode") as (_event: ConsoleRequestEvent, access: ConsoleAccess) => string

    installConsoleAccess({ mode: "open", authorize: defineConsoleAuthorize(authorize) })
    await expect(withConsoleAccess(handler, { anySection: true })(event({ "x-role": "admin" }))).resolves.toBe("open")
  })

  it("accepts section results created in another runtime realm", async () => {
    const authorize = runInNewContext("() => ({ sections: ['content'] })") as unknown as ConsoleAuthorize

    installConsoleAccess({ mode: "open", authorize: defineConsoleAuthorize(authorize) })
    const result = await withConsoleAccess((_event, access) => access.sections, { section: "content" })(event())

    expect(result).toEqual(["content"])
  })

  it("accepts a dynamic route scope created in another runtime realm", async () => {
    const section = runInNewContext("() => 'content'") as () => "content"

    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["content"] }) })
    await expect(withConsoleAccess(() => "allowed", { section })(event())).resolves.toBe("allowed")
  })

  it("sends a Response of this runtime that a callback from another realm returns", async () => {
    const authorize = runInNewContext("() => new Response('Sign in elsewhere.', { status: 401 })", { Response }) as unknown as ConsoleAuthorize

    installConsoleAccess({ mode: "open", authorize: defineConsoleAuthorize(authorize) })
    const result = await withConsoleAccess(() => "unreachable", { anySection: true })(event())

    expect(result).toMatchObject({ status: 401 })
    await expect((result as Response).text()).resolves.toBe("Sign in elsewhere.")
  })

  it("sends a Response subclass of this runtime", async () => {
    class CustomResponse extends Response {}

    installConsoleAccess({ mode: "open", authorize: () => new CustomResponse("Subclass response.", { status: 202 }) })
    const result = await withConsoleAccess(() => "unreachable", { anySection: true })(event())

    expect(result).toMatchObject({ status: 202 })
    await expect((result as Response).text()).resolves.toBe("Subclass response.")
  })

  it("fails closed when no policy is installed", async () => {
    const { handler, result } = await run(undefined)
    expect(handler).not.toHaveBeenCalled()
    await expect(rejection(result)).resolves.toMatchObject({ status: 500 })
  })

  it.each([
    { name: "absent", process: undefined },
    { name: "partial", process: {} },
  ])("fails closed for a local Console when the process is $name", async ({ process }) => {
    vi.stubGlobal("process", process)
    const denied = await run({ mode: "local" })
    expect(denied.handler).not.toHaveBeenCalled()
    await expect(rejection(denied.result)).resolves.toMatchObject({ code: "CONSOLE_DEVELOPMENT_ONLY", status: 403 })
  })

  it("keeps the local development Console open and fails closed in production", async () => {
    installConsoleDevelopment("/test/app", true)
    const allowed = await run({ mode: "local" }, requestEvent(new Request("http://localhost:3000/_vitehub/api/data"), { remoteAddress: "127.0.0.1" }))
    expect(allowed.result).toEqual({ mode: "local", sections: "all" })
    expect(Object.isFrozen(allowed.result)).toBe(true)

    installConsoleDevelopment("/test/app", false)
    const denied = await run({ mode: "local" })
    expect(denied.handler).not.toHaveBeenCalled()
    await expect(rejection(denied.result)).resolves.toMatchObject({ code: "CONSOLE_DEVELOPMENT_ONLY", fix: expect.stringContaining("For production"), message: expect.stringContaining("only on the development server"), status: 403 })
  })

  it("runs console.authorize for open access", async () => {
    const authorize = vi.fn(({ request }: { request: Request }) => request.headers.get("x-role") === "admin")
    const denied = await run({ mode: "open", authorize })
    expect(denied.handler).not.toHaveBeenCalled()
    await expect(rejection(denied.result)).resolves.toMatchObject({ code: "CONSOLE_ACCESS_DENIED", status: 403 })

    const allowed = await run({ mode: "open", authorize }, event({ "x-role": "admin" }))
    expect(allowed.result).toEqual({ mode: "open", sections: "all" })
    expect(authorize).toHaveBeenLastCalledWith({ request: expect.any(Request) })

    const custom = await run({ mode: "open", authorize: () => new Response("Sign in at the host.", { status: 401 }) })
    expect(custom.handler).not.toHaveBeenCalled()
    expect(custom.result).toBeInstanceOf(Response)
    await expect(Response.prototype.text.call(custom.result)).resolves.toBe("Sign in at the host.")

    const defined = await run({ mode: "open", authorize: defineConsoleAuthorize(() => true) })
    expect(defined.result).toEqual({ mode: "open", sections: "all" })
  })

  it("takes only signed calls in token mode", async () => {
    const signer = await signedConsoleAccess()
    try {
      const unsigned = await run({ mode: "token" }, requestEvent(new Request("https://app.example.com/_vitehub/rpc/sections.list", { body: "{}", method: "POST" })))
      expect(unsigned.handler).not.toHaveBeenCalled()
      await expect(rejection(unsigned.result)).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_MISSING", status: 401 })
      const bearer = await run({ mode: "token" }, requestEvent(new Request("https://app.example.com/_vitehub/rpc/sections.list", { body: "{}", headers: { authorization: "Bearer token", cookie: "session=1" }, method: "POST" })))
      await expect(rejection(bearer.result)).resolves.toMatchObject({ status: 401 })
      const signed = await run({ mode: "token" }, requestEvent(await signer.sign(new Request("https://app.example.com/_vitehub/rpc/sections.list", { body: "{}", method: "POST" }), { id: "ada" })))
      expect(signed.result).toMatchObject({ mode: "token", sections: "all", user: { id: "ada" }, via: "console" })
    }
    finally {
      signer.restore()
    }
  })

  it("identifies local editors only when every required section allows writes", async () => {
    const local = (address = "127.0.0.1") => requestEvent(new Request("http://localhost:3000/posts/hello"), { remoteAddress: address })
    const editor = (address?: string) => localConsoleUser(local(address), "comments", "content:edit")
    installConsoleAccess({ mode: "token" })
    expect(await editor()).toBeNull()
    installConsoleDevelopment("/test/app", true)
    expect(await editor()).toEqual({ id: "local", name: "You" })
    expect(await editor("192.168.0.18")).toBeNull()
    installConsoleAccess({ mode: "token", authorize: () => ({ sections: ["comments", "content:read"] }) })
    expect(await editor()).toBeNull()
    installConsoleAccess({ mode: "token" })
    const signer = await signedConsoleAccess()
    try {
      expect(await editor()).toBeNull()
    }
    finally {
      signer.restore()
    }
  })

  it("answers this machine without a signature on a development server with console: true and no key", async () => {
    installConsoleDevelopment("/test/app", true)
    const rpc = (init: RequestInit = {}, remoteAddress = "127.0.0.1") => requestEvent(new Request("http://localhost:3000/_vitehub/rpc/sections.list", { body: "{}", method: "POST", ...init }), { remoteAddress })
    const local = await run({ mode: "token" }, rpc())
    expect(local.result).toEqual({ mode: "open", sections: "all" })
    const remote = await run({ mode: "token" }, rpc({}, "192.168.0.38"))
    await expect(rejection(remote.result)).resolves.toMatchObject({ code: "CONSOLE_LOOPBACK_ONLY", status: 403 })
    const tunnel = await run({ mode: "token" }, rpc({ headers: { "x-forwarded-for": "203.0.113.9" } }))
    await expect(rejection(tunnel.result)).resolves.toMatchObject({ code: "CONSOLE_LOOPBACK_ONLY", status: 403 })
    const signed = await run({ mode: "token" }, rpc({ headers: { "x-vitehub-signature": "key=CI, t=1, origin=http://localhost:3000, body=x, v1=y" } }))
    await expect(rejection(signed.result)).resolves.toMatchObject({ code: "CONSOLE_KEY_NOT_CONFIGURED", status: 500 })
    const authorize = vi.fn(() => ({ sections: ["kv"], grants: ["comments-read"] }))
    const limited = await run({ mode: "token", authorize }, rpc())
    expect(limited.result).toEqual({ mode: "open", sections: ["kv"], grants: ["comments-read"] })
    expect(authorize).toHaveBeenLastCalledWith({ request: expect.any(Request) })
  })

  it("takes only signed calls on a development server once a key is set, and in production", async () => {
    installConsoleDevelopment("/test/app", true)
    const signer = await signedConsoleAccess()
    try {
      const unsigned = await run({ mode: "token" }, requestEvent(new Request("http://localhost:3000/_vitehub/rpc/sections.list", { body: "{}", method: "POST" }), { remoteAddress: "127.0.0.1" }))
      await expect(rejection(unsigned.result)).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_MISSING", status: 401 })
    }
    finally {
      signer.restore()
    }
    installConsoleDevelopment("/test/app", false)
    const production = await run({ mode: "token" }, requestEvent(new Request("http://localhost:3000/_vitehub/rpc/sections.list", { body: "{}", method: "POST" }), { remoteAddress: "127.0.0.1" }))
    await expect(rejection(production.result)).resolves.toMatchObject({ code: "CONSOLE_KEY_NOT_CONFIGURED", status: 500 })
  })

  it("rejects invalid policies", () => {
    expect(() => installConsoleAccess(JSON.parse('{"mode":"public"}'))).toThrow(expect.objectContaining({ code: "INTERNAL_INVARIANT_FAILED" }))
    expect(() => installConsoleAccess({ mode: "open", authorize: JSON.parse('"server/authorize.ts"') })).toThrow("default-export a function")
    expect(() => defineConsoleAuthorize(JSON.parse("true"))).toThrow("requires a function")
  })
})

describe("Console access grants", () => {
  it("rejects a dynamic route when its section cannot be resolved", async () => {
    installConsoleAccess({ mode: "open" })
    const handler = vi.fn(() => "secret")
    const route = withConsoleAccess(handler, { section: () => undefined })
    const result = await route(event())
    expect(result).toBeInstanceOf(Response)
    await expect(rejection(result)).resolves.toMatchObject({ code: "CONSOLE_ACCESS_DENIED", status: 403 })
    expect(handler).not.toHaveBeenCalled()
  })

  it("rejects a forged access for an internal Console event", () => {
    const forged: ConsoleAccess = Object.freeze({ mode: "local", sections: "all" })
    expect(() => bindConsoleAccess(forged, event())).toThrow("not created by the access check")
  })

  it("does not run RPC operations with a forged access", async () => {
    installConsoleSections("/console-access", ["agents"])
    const forged: ConsoleAccess = Object.freeze({ mode: "local", sections: "all" })
    const response = await handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc/sections.list", {
      body: JSON.stringify({}),
      headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
      method: "POST",
    }), { access: forged })
    expect(response.status).toBe(403)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ ok: false, status: 403 })
  })

  it("reuses the checked access for an internal event once", async () => {
    const check = vi.fn(() => true)
    installConsoleAccess({ mode: "open", authorize: check })
    const inner = vi.fn((_event: ConsoleRequestEvent, access: ConsoleAccess) => access)
    const outer = withConsoleAccess(async (_event: ConsoleRequestEvent, access: ConsoleAccess) => {
      const internal = bindConsoleAccess(access, consoleEvent({ url: "http://vitehub.local/" }))
      expect(() => bindConsoleAccess(access, internal)).toThrow("already bound")
      return withConsoleAccess(inner, { anySection: true })(internal)
    }, { anySection: true })
    await expect(outer(event())).resolves.toEqual({ mode: "open", sections: "all" })
    expect(check).toHaveBeenCalledTimes(1)
    expect(inner).toHaveBeenCalledTimes(1)
  })
})

describe("read-only section access", () => {
  const readOnly: ConsoleAuthorize = () => ({ sections: ["agents:read"] })

  function rpc(operation: string, input: unknown = {}) {
    return handleGuardedRpcRequest(new Request(`http://vitehub.local/_vitehub/rpc/${operation}`, {
      body: JSON.stringify(input),
      headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
      method: "POST",
    }))
  }

  it("shows the section but refuses a write route of it", async () => {
    installConsoleAccess({ mode: "open", authorize: readOnly })
    const read = vi.fn(() => "data")
    const write = vi.fn(() => "changed")
    expect(await withConsoleAccess(read, { section: "agents" })(event())).toBe("data")
    await expect(rejection(await withConsoleAccess(write, { section: "agents", write: true })(event()))).resolves.toMatchObject({ code: "CONSOLE_ACCESS_DENIED", status: 403 })
    expect(write).not.toHaveBeenCalled()
    await expect(rejection(await withConsoleAccess(read, { section: "usage" })(event()))).resolves.toMatchObject({ status: 403 })
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["agents:read", "agents"] }) })
    expect(await withConsoleAccess(write, { section: "agents", write: true })(event())).toBe("changed")
  })

  it("keeps the reads of the mixed document and media actions for a read-only grant", () => {
    const registry = consoleOperationRegistry()
    const documents = registry.get("documents.action")!
    const media = registry.get("media.action")!
    expect(documents.readOnlyWhen?.({ action: "list", section: "content" } as never)).toBe(true)
    expect(documents.readOnlyWhen?.({ action: "save", section: "content" } as never)).toBe(false)
    expect(media.readOnlyWhen?.({ action: "usage", section: "content" } as never)).toBe(true)
    expect(media.readOnlyWhen?.({ action: "remove", section: "content" } as never)).toBe(false)
  })

  it("runs reads over the RPC and refuses writes", async () => {
    installConsoleAccess({ mode: "open", authorize: readOnly })
    installConsoleSections("/console-read-only", ["agents"])
    expect((await rpc("sections.list")).status).toBe(200)
    expect((await rpc("invocations.list")).status).not.toBe(403)
    const refused = await rpc("invocations.cancel", { id: "run-1" })
    expect(refused.status).toBe(403)
    await expect(operationRpcResponseResult(refused)).resolves.toMatchObject({ code: "WHOCALLS_NOT_ALLOWED", fix: expect.stringContaining('without ":read"'), ok: false })
  })
})

describe("generated Console access", () => {
  async function generatedPlugin(options: Parameters<typeof consoleVitePlugin>[0], command: "build" | "serve", config: { base?: string, nitro?: { handlers: Array<{ handler: string, middleware?: boolean, route: string }> } } = {}): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "vitehub-console-access-"))
    try {
      await writeFile(join(root, "package.json"), "{}\n")
      const plugin = consoleVitePlugin({ sections: ["agents"], ...options })
      const configHook = plugin.config
      if (!configHook) throw new TypeError("Expected a Console config hook.")
      const configHandler = "handler" in configHook ? configHook.handler : configHook
      await Reflect.apply(configHandler, {}, [Object.assign(config, { root }), { command, mode: command === "build" ? "production" : "development" }])
      return await readFile(join(root, `.vitehub/nitro/console/app${command === "serve" ? "-dev" : ""}.mjs`), "utf8")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  }

  it("installs the local policy for the development shorthand", async () => {
    await expect(generatedPlugin({}, "serve")).resolves.toContain('installConsoleAccess({ mode: "local" })')
  })

  it("installs signed access for console: true", async () => {
    const plugin = await generatedPlugin({ console: {} }, "build")
    expect(plugin).toContain('installConsoleAccess({ mode: "token" })')
  })

  it.each(["/", "/portal/"])("marks the Console routes below %s for app Auth access routes to leave to them", async (base) => {
    const auth: ResolvedAuthViteConfig = {
      access: { routes: [{ route: "/**" }] },
      basePath: "/api/auth",
      definition: { handler: "/server/auth.ts", name: "default", source: "server-auth" },
      projectRoot: "/",
      rootDir: "/",
      route: "/api/auth",
      sources: [{ file: "/server/auth.ts", name: "server/auth.ts", plugins: [], fields: [] }],
      tables: false,
    }
    const config: { base: string, nitro: { baseURL: string, handlers: Array<{ handler: string, meta?: Record<string, unknown>, middleware?: boolean, route: string }> } } = { base, nitro: { baseURL: "/", handlers: [] } }
    const plugin = await generatedPlugin({ console: {}, resolveAuthConfig: () => auth }, "build", config)
    expect(plugin).not.toContain("vite-hub/auth/runtime/server")
    const { authAccessHandlerMeta } = await import("@vite-hub/auth/runtime/server")
    expect(config.nitro.handlers.filter(handler => handler.meta)).toEqual(["/**", "", "/rpc/**", "/site"].map(path =>
      expect.objectContaining({ route: `${base}_vitehub${path}`, meta: { ...authAccessHandlerMeta } }),
    ))
  })

  it("serves the development Console with local access", async () => {
    const assets = [{ baseURL: "/public", dir: "/user-owned-assets" }]
    const config = { base: "/portal/", nitro: { baseURL: "/", handlers: [], publicAssets: assets } }

    await expect(generatedPlugin({}, "serve", config)).resolves.toContain('installConsoleAccess({ mode: "local" })')

    expect(config.nitro.handlers).toContainEqual(expect.objectContaining({ route: "/portal/_vitehub/**" }))
    expect(config.nitro.publicAssets).toEqual(assets)
  })

  it.each([
    ["/", false, "entry.js"],
    ["/portal/", false, "entry.js"],
    ["/", true, "entry-site-access.js"],
    ["/portal/", true, "entry-site-access.js"],
  ] as const)("registers Console routes below %s (Site access: %s)", async (base, siteAccess, file) => {
    const mount = base.replace(/\/$/, "")
    const config: { base: string, nitro: { baseURL: string, handlers: Array<{ handler: string, middleware?: boolean, route: string }>, publicAssets?: Array<{ baseURL?: string }> } } = { base, nitro: { baseURL: "/", handlers: [] } }
    await generatedPlugin({ console: {}, comments: siteAccess }, "build", config)

    const paths = ["/**", "", "/rpc/**", "/site"]
    expect(config.nitro.handlers.map(handler => [handler.route, basename(handler.handler)])).toEqual(paths.map(path => [`${mount}/_vitehub${path}`, file]))
  })

  it.each([
    [undefined, true, "entry-site-access.js"],
    [{ overlay: false } as const, true, "entry.js"],
    [undefined, false, "entry-hosted-comments.js"],
    [false, false, "entry.js"],
  ] as const)("reads Site access from the Comments pill: comments %o, server/comments.ts %s", async (comments, commentsFile, file) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-console-site-access-"))
    try {
      await writeFile(join(root, "package.json"), "{}\n")
      if (commentsFile) {
        await mkdir(join(root, "server"))
        await writeFile(join(root, "server/comments.ts"), "export default {}\n")
      }
      const config: { nitro: { handlers: Array<{ handler: string, route: string }> }, root: string } = { nitro: { handlers: [] }, root }
      const plugin = consoleVitePlugin({ comments, console: {}, sections: ["agents"] })
      const configHook = plugin.config
      if (!configHook) throw new TypeError("Expected a Console config hook.")
      await Reflect.apply("handler" in configHook ? configHook.handler : configHook, {}, [config, { command: "build", mode: "production" }])

      expect(new Set(config.nitro.handlers.map(handler => basename(handler.handler)))).toEqual(new Set([file]))
      const sections = /installConsoleSections\([^,]+, (\[[^\]]*\])\)/.exec(await readFile(join(root, ".vitehub/nitro/console/app.mjs"), "utf8"))?.[1]
      expect(JSON.parse(sections ?? "[]").includes("site")).toBe(file === "entry-site-access.js")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("imports console.authorize for open access", async () => {
    const plugin = await generatedPlugin({ console: { auth: false, authorize: hostManagedAuthorize } }, "serve")
    expect(plugin).toContain(`import vitehubConsoleAuthorize from ${JSON.stringify(pathToFileURL(hostManagedAuthorize).href)}`)
    expect(plugin).toContain('installConsoleAccess({ mode: "open", authorize: vitehubConsoleAuthorize })')
    await expect(generatedPlugin({ console: { auth: false, authorize: "missing-authorize.ts" } }, "serve"))
      .rejects.toThrow("console.authorize file does not exist")
  })

})

describe("Realtime rooms from Console access", () => {
  it.each(["comments:read", "comments"] as const)("keeps read and write section grants distinct: %s", async (section) => {
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: [section] }) })
    const access = consoleRealtimeAccess("comments")
    const request = event()
    await expect(access.authorize({ event: request, mode: "read" })).resolves.toBe(true)
    await expect(access.authorize({ event: request, mode: "write" })).resolves.toBe(section === "comments")
  })

  it("denies Content live editing to a read-only Console user", async () => {
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["content:read"] }) })
    const content = consoleRealtimeAccess("content")
    const request = event()
    await expect(content.authorize({ event: request, mode: "write" })).resolves.toBe(false)
    await expect(content.authorize({ event: request, mode: "read" })).resolves.toBe(true)
  })

  it("names the person that the Console signed and gates rooms by section access", async () => {
    const signer = await signedConsoleAccess()
    try {
      installConsoleAccess({ mode: "token", authorize: ({ user }) => (user ? { sections: ["content"] } : { sections: ["kv"] }) })
      const signedEvent = async (user?: { id: string, name: string, email: string }) => requestEvent(await signer.sign(new Request("https://app.example.com/_vitehub/rpc/sections.list", { body: "{}", method: "POST" }), user))
      const content = consoleRealtimeAccess("content")
      const ana = await signedEvent({ email: "ana@vitehub.dev", id: "ana", name: "Ana" })
      await expect(content.identify({ event: ana })).resolves.toEqual({ email: "ana@vitehub.dev", id: "ana", name: "Ana" })
      await expect(content.authorize({ event: ana, mode: "read" })).resolves.toBe(true)
      await expect(content.user({ event: ana })).resolves.toMatchObject({ id: "ana" })
      const cli = await signedEvent()
      await expect(content.identify({ event: cli })).resolves.toBeNull()
      await expect(content.authorize({ event: cli, mode: "read" })).resolves.toBe(false)
      await expect(content.user({ event: cli })).resolves.toBeNull()
    }
    finally {
      signer.restore()
    }
  })

  it("binds signed sockets to the app, document, person, and section limits", async () => {
    const signer = await signedConsoleAccess()
    try {
      const room = "https://app.example.com/base/_vitehub/realtime/content/blog/post?clientId=1"
      const member = { via: "console", team: { id: "team" }, user: { id: "ada" } } as const
      async function connect(caller: ConsoleCaller, url = room) {
        const signed = await signConsoleRequest({ body: "", caller, key: signer.key, method: "GET", url: room })
        return requestEvent(new Request(url, { headers: { ...signed, upgrade: "websocket" } }))
      }
      const content = consoleRealtimeAccess("content")
      const editor = await connect({ ...member, sections: ["content:edit"] })
      await expect(content.identify({ event: editor })).resolves.toEqual({ id: "ada" })
      await expect(content.authorize({ event: editor, mode: "write" })).resolves.toBe(true)
      const reader = await connect({ ...member, sections: ["content:read"] })
      await expect(content.authorize({ event: reader, mode: "read" })).resolves.toBe(true)
      await expect(content.authorize({ event: reader, mode: "write" })).resolves.toBe(false)
      const readOnly = await connect({ ...member, readOnly: true })
      await expect(content.authorize({ event: readOnly, mode: "read" })).resolves.toBe(true)
      await expect(content.authorize({ event: readOnly, mode: "write" })).resolves.toBe(false)
      await expect(consoleRealtimeAccess("comments").identify({ event: editor })).resolves.toBeNull()
      await expect(content.identify({ event: await connect(member, room.replace("post", "page")) })).resolves.toBeNull()
      await expect(content.identify({ event: await connect(member, room.replace("app.", "other.")) })).resolves.toBeNull()
      for (const caller of [{ via: "cli" }, { ...member, surface: "mcp" }, { ...member, sections: ["kv"] }] satisfies ConsoleCaller[]) {
        await expect(content.identify({ event: await connect(caller) })).resolves.toBeNull()
      }
      installConsoleAccess({ mode: "token", authorize: () => false })
      await expect(content.identify({ event: await connect(member) })).resolves.toBeNull()
    }
    finally {
      signer.restore()
    }
  })

  it("checks a signed binary save before Realtime reads the same state", async () => {
    const signer = await signedConsoleAccess()
    try {
      const url = "https://app.example.com/_vitehub/realtime/content/posts/hello?document=save"
      const body = Uint8Array.of(0, 0xFE, 1)
      const caller = { via: "console", user: { id: "ada" }, team: { id: "team" } } as const
      const headers = await signConsoleRequest({ body, caller, key: signer.key, method: "POST", url })
      const content = consoleRealtimeAccess("content")
      const request = new Request(url, { method: "POST", headers, body })
      await expect(content.authorize({ event: requestEvent(request), mode: "write" })).resolves.toBe(true)
      expect(new Uint8Array(await request.arrayBuffer())).toEqual(body)
      const changed = new Request(url, { method: "POST", headers, body: "edited" })
      await expect(content.authorize({ event: requestEvent(changed), mode: "write" })).resolves.toBe(false)
    }
    finally {
      signer.restore()
    }
  })

  it("makes each connection of an open Console a guest", async () => {
    installConsoleAccess({ mode: "open" })
    const open = consoleRealtimeAccess("content")
    await expect(open.identify({ event: event() })).resolves.toMatchObject({ id: expect.stringMatching(/^guest-/), name: "Guest" })
    await expect(open.user({ event: event() })).resolves.toBeNull()
  })

  it("denies a request that the access policy rejects", async () => {
    const signer = await signedConsoleAccess()
    try {
      await expect(consoleRealtimeAccess("content").identify({ event: event() })).resolves.toBeNull()
      await expect(consoleRealtimeAccess("content").identify({ event: "not an event" })).resolves.toBeNull()
    }
    finally {
      signer.restore()
    }
  })
})
