import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { defineErrors, formatRuntimeDiagnosticError, isRuntimeDiagnostic, isViteHubError, normalizeRuntimeDiagnosticError, toResponse, ViteHubError } from "@vite-hub/runtime"
import evlog from "evlog/nitro/v3"
import { build, createNitro } from "nitro/builder"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { errorLogVitePlugin, renderErrorLogNitroHandler, renderErrorLogNitroPlugin, renderResultErrorNitroHandler, resultErrorVitePlugin } from "../src/error-log-vite.ts"

type ErrorHook = (error: unknown, context?: { event?: { req: { url: string, method: string } }, tags?: string[] }) => void

function errorHook(): ErrorHook {
  const source = renderErrorLogNitroPlugin()
    .replace(`import { formatRuntimeDiagnosticError, normalizeRuntimeDiagnosticError } from "vite-hub/runtime"`, "")
    .replace("export default function", "return function")
  // eslint-disable-next-line no-new-func -- evaluates the generated module body without a loader.
  const plugin = new Function("formatRuntimeDiagnosticError", "normalizeRuntimeDiagnosticError", source)(formatRuntimeDiagnosticError, normalizeRuntimeDiagnosticError) as (app: unknown) => void
  let hook: ErrorHook | undefined
  plugin({ hooks: { hook: (name: string, handler: ErrorHook) => { if (name === "error") hook = handler } } })
  if (!hook) throw new Error("The plugin did not register an error hook.")
  return hook
}

function unhandled(thrown: unknown) {
  return Object.assign(new Error("HTTPError", { cause: thrown }), {
    status: 502,
    unhandled: true,
    toJSON: () => ({ message: "HTTPError", status: 502, unhandled: true }),
  })
}

afterEach(() => vi.restoreAllMocks())

describe("generated error log Nitro plugin", () => {
  it("logs the thrown error of an unhandled request error with its stack, status, and cause chain", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const gmail = Object.assign(new Error("Gmail token refresh failed"), { status: 502 })
    const thrown = new Error("sync failed", { cause: gmail })

    errorHook()(unhandled(thrown), { event: { req: new Request("https://app.test/api/sync?x=1", { method: "POST" }) } })

    expect(log).toHaveBeenCalledOnce()
    expect(log.mock.calls[0]).toHaveLength(1)
    const lines = String(log.mock.calls[0]?.[0]).split("\n")
    expect(lines.slice(0, 2)).toEqual(["[vitehub] Unhandled error in POST /api/sync", "sync failed"])
    expect(lines[2]).toMatch(/^\s+at /)
    expect(lines.slice(-2)).toEqual(["Caused by: Gmail token refresh failed", "status: 502"])
  })

  it("logs a ViteHub error as its code, why, fix, and docs, without a field dump", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const kvErrors = defineErrors({
      docs: "https://vitehub.dev/docs/kv/diagnostics",
      codes: { KV_MISSING_ENV: { why: "Redis KV needs the runtime environment variable `REDIS_URL`.", fix: "Set the variable in the server environment." } },
    })

    errorHook()(unhandled(kvErrors.KV_MISSING_ENV()), { event: { req: new Request("https://app.test/api/visits") } })

    expect(log.mock.calls[0]).toHaveLength(1)
    const lines = String(log.mock.calls[0]?.[0]).split("\n")
    expect(lines.slice(0, 4)).toEqual([
      "[vitehub] Unhandled error in GET /api/visits",
      "[KV_MISSING_ENV] Redis KV needs the runtime environment variable `REDIS_URL`.",
      "├▶ fix: Set the variable in the server environment.",
      "╰▶ see: https://vitehub.dev/docs/kv/diagnostics/kv_missing_env",
    ])
    expect(lines.slice(4).every(line => /^\s+at /.test(line))).toBe(true)
  })

  it("logs the status of a cause that only has a statusCode", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const cause = Object.assign(new Error("Provider failed"), { statusCode: 503 })
    errorHook()(unhandled(new Error("sync failed", { cause })), {})
    expect(String(log.mock.calls[0]?.[0]).split("\n").slice(-2)).toEqual(["Caused by: Provider failed", "status: 503"])
  })

  it("logs requests with a relative URL", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const thrown = new Error("request failed")
    errorHook()(unhandled(thrown), { event: { req: { url: "/api/post?draft=true", method: "GET" } } })
    expect(String(log.mock.calls[0]?.[0])).toMatch(/^\[vitehub\] Unhandled error in GET \/api\/post\nrequest failed\n/)
  })

  it("does not log errors that a route throws on purpose", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    errorHook()(Object.assign(new Error("Unauthorized"), { status: 401 }), { event: { req: new Request("https://app.test/api/sync") } })
    expect(log).not.toHaveBeenCalled()
  })

  it("answers with Nitro's default response and asks it not to log the error again", async () => {
    const source = renderErrorLogNitroHandler().replace("export default async function", "return async function")
    // eslint-disable-next-line no-new-func -- evaluates the generated module body without a loader.
    const handler = new Function(source)() as (error: unknown, event: unknown, options: { defaultHandler: typeof defaultHandler }) => Promise<Response>
    const defaultHandler = vi.fn(async (_error: unknown, _event: unknown, _options: { silent: boolean }) => ({
      body: { error: true, status: 500, unhandled: true },
      headers: new Headers({ "content-type": "application/json; charset=utf-8" }),
      status: 500,
      statusText: "",
    }))
    const error = unhandled(new Error("sync failed"))
    const response = await handler(error, {}, { defaultHandler })
    expect(defaultHandler).toHaveBeenCalledWith(error, {}, { silent: true })
    expect(response.status).toBe(500)
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(await response.json()).toEqual({ error: true, status: 500, unhandled: true })
  })

  it("writes the logging plugin and defers installing its error handler", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-error-log-"))
    onTestFinished(() => rm(root, { force: true, recursive: true }))
    const plugin = errorLogVitePlugin(false)
    const config: { root: string, nitro: Record<string, unknown> } = { root, nitro: { errorHandler: "./server/error.ts" } }
    if (typeof plugin.config !== "function") throw new TypeError("Expected a config hook.")
    await plugin.config.call({} as never, config, { command: "serve", mode: "development" })
    const handler = join(root, ".vitehub/nitro/error-log-handler.mjs")
    expect(config.nitro.errorHandler).toBe("./server/error.ts")
    expect(config.nitro.plugins).toEqual([join(root, ".vitehub/nitro/error-log.mjs")])
    expect(await readFile(handler, "utf8")).toBe(renderErrorLogNitroHandler())
  })

  it("names the Nitro phase for errors outside a request", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    errorHook()(new Error("plugin failed"), { tags: ["plugin"] })
    expect(String(log.mock.calls[0]?.[0])).toMatch(/^\[vitehub\] Unhandled error in plugin\nplugin failed\n/)
  })
})

type ResultErrorHandler = (error: unknown, event: { req: Request }) => Promise<Response | undefined>

function resultErrorHandler(dev: boolean): ResultErrorHandler {
  const source = renderResultErrorNitroHandler()
    .replace(`import { isRuntimeDiagnostic, isViteHubError, toResponse } from "vite-hub/runtime"`, "")
    .replace("import.meta.dev", "dev")
    .replace("export default async function", "return async function")
  // eslint-disable-next-line no-new-func -- evaluates the generated module body without a loader.
  return new Function("isRuntimeDiagnostic", "isViteHubError", "toResponse", "dev", source)(isRuntimeDiagnostic, isViteHubError, toResponse, dev) as ResultErrorHandler
}

const errors = defineErrors({
  docs: "https://vitehub.dev/docs/example",
  codes: {
    EXAMPLE_CONFLICT: { why: "Someone else saved first.", fix: "Read the record again, then save.", status: 409 },
    EXAMPLE_FAILED: { why: "The provider failed.", fix: "Try again." },
  },
})

const json = (url = "https://app.test/api/save") => ({ req: new Request(url, { headers: { accept: "application/json" } }) })

describe("generated result error Nitro handler", () => {
  it("answers a thrown ResultError with its status, code, why, and fix in development", async () => {
    const response = await resultErrorHandler(true)(unhandled(errors.EXAMPLE_CONFLICT({ cause: new Error("secret provider detail") })), json())
    expect(response?.status).toBe(409)
    expect(response?.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(await response?.json()).toEqual({ code: "EXAMPLE_CONFLICT", why: "Someone else saved first.", fix: "Read the record again, then save." })
  })

  it("answers only the code in production", async () => {
    const response = await resultErrorHandler(false)(unhandled(errors.EXAMPLE_CONFLICT()), json())
    expect(response?.status).toBe(409)
    expect(await response?.json()).toEqual({ code: "EXAMPLE_CONFLICT" })
  })

  it("answers 500 when the code has no status", async () => {
    const response = await resultErrorHandler(false)(unhandled(errors.EXAMPLE_FAILED()), json())
    expect(response?.status).toBe(500)
    expect(await response?.json()).toEqual({ code: "EXAMPLE_FAILED" })
  })

  it("answers a ViteHubError with its code", async () => {
    const response = await resultErrorHandler(false)(unhandled(new ViteHubError("EXAMPLE_BROKEN", "Broken.")), json())
    expect(response?.status).toBe(500)
    expect(await response?.json()).toEqual({ code: "EXAMPLE_BROKEN" })
  })

  it("answers a ViteHubError with its status", async () => {
    const conflict = Object.defineProperty(new ViteHubError("WORKSPACE_CONFLICT", "Changed."), "status", { value: 409 })
    const response = await resultErrorHandler(false)(unhandled(conflict), json())
    expect(response?.status).toBe(409)
    expect(await response?.json()).toEqual({ code: "WORKSPACE_CONFLICT" })
  })

  it("leaves an HTTPError that the app made from a ViteHub error to the next handler", async () => {
    const explicit = Object.assign(new Error("Server Error"), { name: "HTTPError", status: 409, cause: errors.EXAMPLE_CONFLICT() })
    expect(await resultErrorHandler(false)(explicit, json())).toBeUndefined()
  })

  it("does not look through an arbitrary cause chain", async () => {
    const cause = new Error("Provider failed", { cause: errors.EXAMPLE_FAILED() })
    expect(await resultErrorHandler(false)(unhandled(cause), json())).toBeUndefined()
  })

  it("leaves a serialized ViteHubError to the next handler", async () => {
    const snapshot = new ViteHubError("EXAMPLE_BROKEN", "Broken.").toJSON()
    expect(await resultErrorHandler(false)(unhandled(snapshot), json())).toBeUndefined()
  })

  it("leaves other errors and HTML requests to the next handler", async () => {
    const handler = resultErrorHandler(true)
    expect(await handler(unhandled(new Error("secret db password")), json())).toBeUndefined()
    expect(await handler(Object.assign(new Error("Unauthorized"), { status: 401 }), json())).toBeUndefined()
    const page = { req: new Request("https://app.test/save", { headers: { accept: "text/html,application/xhtml+xml" } }) }
    expect(await handler(unhandled(errors.EXAMPLE_CONFLICT()), page)).toBeUndefined()
  })

  it.each(["application/json, text/html;q=0", 'application/json;profile="foo,text/html,bar"', "text/*, */*"])(
    "answers JSON without an explicit positive HTML range (%s)",
    async (accept) => {
      const req = new Request("https://app.test/save", { headers: { accept } })
      const response = await resultErrorHandler(false)(unhandled(errors.EXAMPLE_CONFLICT()), { req })
      expect(response?.status).toBe(409)
    },
  )

  it.each([
    { dev: true, observability: false, configForm: "string" },
    { dev: true, observability: false, configForm: "array" },
    { dev: false, observability: true, configForm: "string" },
    { dev: false, observability: false, configForm: "inline" },
  ])("preserves custom handlers and error headers in Nitro dispatch (%j)", async ({ dev, observability, configForm }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-result-error-"))
    onTestFinished(() => rm(root, { force: true, recursive: true }))
    await writeFile(join(root, "entry.mjs"), `import { useNitroApp } from "nitro/app"; export const fetch = useNitroApp().fetch`)
    await writeFile(join(root, "error.mjs"), `export default (_, event) => {
      if (event.url.pathname === "/snapshot") return
      return new Response("custom error page", { status: 503, headers: { "x-error-handler": "custom" } })
    }`)
    if (configForm === "array") {
      await writeFile(join(root, "decline.mjs"), `export default () => undefined`)
    }
    if (configForm !== "inline") {
      const errorHandler = configForm === "array" ? ["./decline.mjs", "./error.mjs"] : "./error.mjs"
      await writeFile(join(root, "nitro.config.mjs"), `export default ${JSON.stringify({ errorHandler })}`)
    }
    await writeFile(join(root, "route.mjs"), `
      import { defineErrors, ViteHubError } from "vite-hub/runtime"
      import { installStandardContext } from "@vite-hub/runtime/internal/h3"
      const errors = defineErrors({ docs: "https://example.test", codes: {
        EXAMPLE_CONFLICT: { why: "Conflict.", fix: "Retry.", status: 409 },
        EXAMPLE_MISSING: { why: "Not found.", fix: "Check the ID.", status: 404 },
      } })
      export default event => {
        if (event.url.pathname === "/boom") throw new Error("ordinary error")
        if (event.url.pathname === "/snapshot") throw new ViteHubError("EXAMPLE_BROKEN", "Broken.").toJSON()
        installStandardContext(event)
        const headers = event["~standard"].res.headers
        if (event.url.pathname === "/missing") throw errors.EXAMPLE_MISSING()
        if (event.url.pathname === "/cacheable") {
          headers.set("cache-control", "public, max-age=120")
          headers.set("vary", "Origin")
          throw errors.EXAMPLE_MISSING()
        }
        headers.set("cache-control", "private, no-store")
        headers.set("content-type", "text/plain")
        headers.append("set-cookie", "first=; Max-Age=0")
        headers.append("set-cookie", "second=; Max-Age=0")
        throw errors.EXAMPLE_CONFLICT()
      }
    `)
    const config: { root: string, nitro: Record<string, unknown> } = { root, nitro: {} }
    const plugins = observability ? [resultErrorVitePlugin(false)] : [errorLogVitePlugin(false), resultErrorVitePlugin(false)]
    for (const plugin of plugins) {
      if (typeof plugin.config !== "function") throw new TypeError("Expected a config hook.")
      await plugin.config.call({} as never, config, { command: dev ? "serve" : "build", mode: dev ? "development" : "production" })
    }
    const nitro = await createNitro({
      ...config.nitro,
      ...configForm === "inline" && { errorHandler: "./error.mjs" },
      rootDir: root,
      dev,
      preset: "node-middleware",
      entry: join(root, "entry.mjs"),
      logLevel: 0,
      alias: {
        "vite-hub/runtime": fileURLToPath(import.meta.resolve("@vite-hub/runtime")),
        "@vite-hub/runtime/internal/h3": fileURLToPath(import.meta.resolve("@vite-hub/runtime/internal/h3")),
        "h3": fileURLToPath(import.meta.resolve("h3")),
      },
      handlers: [{ route: "/**", handler: join(root, "route.mjs") }],
      ...(observability && { modules: [...Array.isArray(config.nitro.modules) ? config.nitro.modules : [], evlog({ pretty: false })] }),
    })
    onTestFinished(() => nitro.close())
    if (dev) {
      const compiled = new Promise<void>((resolve, reject) => {
        nitro.hooks.hookOnce("compiled", () => resolve())
        nitro.hooks.hookOnce("dev:error", reject)
      })
      await Promise.all([build(nitro), compiled])
      await nitro.close()
    }
    else await build(nitro)
    const app: { fetch(request: Request): Promise<Response> } = await import(pathToFileURL(join(nitro.options.output.serverDir, "index.mjs")).href)
    vi.spyOn(console, "error").mockImplementation(() => {})
    const response = await app.fetch(json("https://app.test/api/conflict").req)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual(dev ? { code: "EXAMPLE_CONFLICT", why: "Conflict.", fix: "Retry." } : { code: "EXAMPLE_CONFLICT" })
    expect(response.headers.get("cache-control")).toBe("private, no-store")
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(response.headers.getSetCookie()).toEqual(["first=; Max-Age=0", "second=; Max-Age=0"])

    const missing = await app.fetch(json("https://app.test/missing").req)
    expect(missing.status).toBe(404)
    expect(missing.headers.get("cache-control")).toBe("no-cache")
    expect(missing.headers.get("vary")).toBe("Accept")

    const cacheable = await app.fetch(new Request("https://app.test/cacheable", { headers: { accept: "application/json, text/html;Q=0.000" } }))
    expect(cacheable.status).toBe(404)
    expect(cacheable.headers.get("cache-control")).toBe("public, max-age=120")
    expect(cacheable.headers.get("vary")).toBe("Origin, Accept")

    if (!dev) {
      const snapshot = await app.fetch(json("https://app.test/snapshot").req)
      expect(snapshot.status).toBe(500)
      const body = await snapshot.json()
      expect(body).toMatchObject({ error: true, status: 500 })
      expect(body).not.toHaveProperty("code")
      expect(body).not.toHaveProperty("message", "Broken.")
    }

    for (const route of ["/boom", "/conflict"]) {
      const page = await app.fetch(new Request(`https://app.test${route}`, { headers: { accept: "TEXT/HTML;q=0.5" } }))
      expect(page.status).toBe(503)
      expect(page.headers.get("x-error-handler")).toBe("custom")
      expect(await page.text()).toBe("custom error page")
    }
  }, 30_000)

  it.each([true, false])("answers a ViteHub error that a route throws with its status and code on Nitro and on Nuxt (dev: %s)", async (dev) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-result-error-frameworks-"))
    onTestFinished(() => rm(root, { force: true, recursive: true }))
    const nuxtRequire = createRequire(createRequire(import.meta.url).resolve("nuxt/package.json"))
    const compatDir = join(dirname(nuxtRequire.resolve("@nuxt/nitro-v3-server/package.json")), "dist/runtime/compat")
    const legacyHandler = join(compatDir, "legacy-handler.mjs")
    await writeFile(join(root, "entry.mjs"), `import { useNitroApp } from "nitro/app"; export const fetch = useNitroApp().fetch`)
    await writeFile(join(root, "read-note.mjs"), [
      `import { defineEventHandler } from "h3"`,
      `import { kvErrorDiagnostics } from "@vite-hub/kv/error-diagnostics"`,
      `export default defineEventHandler(() => { throw kvErrorDiagnostics.KV_INVALID_KEY({ key: "notes/../secrets" }) })`,
    ].join("\n"))
    await writeFile(join(root, "nuxt-read-note.mjs"), [
      `import { wrapLegacyHandler } from ${JSON.stringify(legacyHandler)}`,
      `import _handler from "./read-note.mjs"`,
      `export default wrapLegacyHandler(_handler)`,
    ].join("\n"))
    await writeFile(join(root, "nuxt-failed-note.mjs"), [
      `import { wrapLegacyHandler } from ${JSON.stringify(legacyHandler)}`,
      `import { kvErrorDiagnostics } from "@vite-hub/kv/error-diagnostics"`,
      `export default wrapLegacyHandler(() => { throw kvErrorDiagnostics.KV_OPERATION_FAILED({ operation: "get", store: "notes" }) })`,
    ].join("\n"))
    await writeFile(join(root, "nuxt-explicit-error.mjs"), [
      `import { wrapLegacyHandler } from ${JSON.stringify(legacyHandler)}`,
      `import { createError } from ${JSON.stringify(join(compatDir, "error-shape.mjs"))}`,
      `import { kvErrorDiagnostics } from "@vite-hub/kv/error-diagnostics"`,
      `export default wrapLegacyHandler(() => { throw createError({ statusCode: 400, message: "Server Error", data: { retry: true }, cause: kvErrorDiagnostics.KV_INVALID_KEY({ key: "notes/../secrets" }) }) })`,
    ].join("\n"))
    const config: { root: string, nitro: Record<string, unknown> } = { root, nitro: {} }
    for (const plugin of [errorLogVitePlugin(false), resultErrorVitePlugin(false)]) {
      if (typeof plugin.config !== "function") throw new TypeError("Expected a config hook.")
      await plugin.config.call({} as never, config, { command: dev ? "serve" : "build", mode: dev ? "development" : "production" })
    }
    const nitro = await createNitro({
      ...config.nitro,
      rootDir: root,
      dev,
      preset: "node-middleware",
      entry: join(root, "entry.mjs"),
      logLevel: 0,
      alias: {
        "vite-hub/runtime": fileURLToPath(import.meta.resolve("@vite-hub/runtime")),
        "@vite-hub/kv/error-diagnostics": fileURLToPath(new URL("../../kv/src/error-diagnostics.ts", import.meta.url)),
        "h3": fileURLToPath(import.meta.resolve("h3")),
      },
      handlers: [
        { route: "/api/nitro/note", handler: join(root, "read-note.mjs") },
        { route: "/api/nuxt/note", handler: join(root, "nuxt-read-note.mjs") },
        { route: "/api/nuxt/failed", handler: join(root, "nuxt-failed-note.mjs") },
        { route: "/api/nuxt/explicit", handler: join(root, "nuxt-explicit-error.mjs") },
      ],
    })
    onTestFinished(() => nitro.close())
    if (dev) {
      const compiled = new Promise<void>((resolve, reject) => {
        nitro.hooks.hookOnce("compiled", () => resolve())
        nitro.hooks.hookOnce("dev:error", reject)
      })
      await Promise.all([build(nitro), compiled])
      await nitro.close()
    }
    else await build(nitro)
    const app: { fetch(request: Request): Promise<Response> } = await import(pathToFileURL(join(nitro.options.output.serverDir, "index.mjs")).href)
    vi.spyOn(console, "error").mockImplementation(() => {})

    const answers = await Promise.all(["nitro", "nuxt"].map(async (framework) => {
      const response = await app.fetch(json(`https://app.test/api/${framework}/note`).req)
      return { framework, status: response.status, body: await response.json() }
    }))

    const body = dev
      ? { code: "KV_INVALID_KEY", why: expect.stringContaining("notes/../secrets"), fix: expect.stringContaining("users:alice") }
      : { code: "KV_INVALID_KEY" }
    expect(answers).toEqual([
      { framework: "nitro", status: 400, body },
      { framework: "nuxt", status: 400, body },
    ])
    const failed = await app.fetch(json("https://app.test/api/nuxt/failed").req)
    const explicit = await app.fetch(json("https://app.test/api/nuxt/explicit").req)
    expect(failed.status).toBe(500)
    expect(await failed.json()).toEqual(dev
      ? { code: "KV_OPERATION_FAILED", why: 'kv.get() failed on the "notes" store.', fix: expect.stringContaining("error.cause") }
      : { code: "KV_OPERATION_FAILED" })
    expect(explicit.status).toBe(400)
    expect(await explicit.json()).toMatchObject({ message: "Server Error", data: { retry: true } })
  }, 30_000)
})

describe("generated error log Nitro error handler", () => {
  it.each([
    { dev: true, configForm: "string" },
    { dev: true, configForm: "array" },
    { dev: true, configForm: "inline" },
    { dev: false, configForm: "string" },
  ])("keeps app error handlers first and H3 cleanup logs (%j)", async ({ dev, configForm }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-error-log-"))
    onTestFinished(() => rm(root, { force: true, recursive: true }))
    await writeFile(join(root, "entry.mjs"), `import { useNitroApp } from "nitro/app"; export const fetch = useNitroApp().fetch`)
    await writeFile(join(root, "error.mjs"), `export default (_, event) => {
      if (event.url.pathname === "/fallback") return
      return new Response("custom error page", { status: 503, headers: { "x-error-handler": "custom" } })
    }`)
    if (configForm === "array") {
      await writeFile(join(root, "decline.mjs"), `export default () => undefined`)
    }
    if (configForm !== "inline") {
      const errorHandler = configForm === "array" ? ["./decline.mjs", "./error.mjs"] : "./error.mjs"
      await writeFile(join(root, "nitro.config.mjs"), `export default ${JSON.stringify({ errorHandler })}`)
    }
    await writeFile(join(root, "route.mjs"), `
      import { onDispose } from "h3"
      export default event => {
        if (event.url.pathname === "/cleanup") {
          onDispose(event, () => { throw new Error("cleanup failed") })
          return "ok"
        }
        throw new Error("ordinary error")
      }
    `)
    const config: { root: string, nitro: Record<string, unknown> } = { root, nitro: {} }
    const plugin = errorLogVitePlugin(false)
    if (typeof plugin.config !== "function") throw new TypeError("Expected a config hook.")
    await plugin.config.call({} as never, config, { command: dev ? "serve" : "build", mode: dev ? "development" : "production" })
    const nitro = await createNitro({
      ...config.nitro,
      ...configForm === "inline" && { errorHandler: "./error.mjs" },
      rootDir: root,
      dev,
      preset: "node-middleware",
      entry: join(root, "entry.mjs"),
      logLevel: 0,
      alias: {
        "vite-hub/runtime": fileURLToPath(import.meta.resolve("@vite-hub/runtime")),
        "h3": fileURLToPath(import.meta.resolve("h3")),
      },
      handlers: [{ route: "/**", handler: join(root, "route.mjs") }],
    })
    onTestFinished(() => nitro.close())
    if (dev) {
      const compiled = new Promise<void>((resolve, reject) => {
        nitro.hooks.hookOnce("compiled", () => resolve())
        nitro.hooks.hookOnce("dev:error", reject)
      })
      await Promise.all([build(nitro), compiled])
      await nitro.close()
    }
    else await build(nitro)
    const app: { fetch(request: Request): Promise<Response> } = await import(pathToFileURL(join(nitro.options.output.serverDir, "index.mjs")).href)
    const log = vi.spyOn(console, "error").mockImplementation(() => {})

    const page = await app.fetch(new Request("https://app.test/boom", { headers: { accept: "text/html" } }))
    expect(page.status).toBe(503)
    expect(page.headers.get("x-error-handler")).toBe("custom")
    expect(await page.text()).toBe("custom error page")

    const cleanup = await app.fetch(new Request("https://app.test/cleanup"))
    expect(cleanup.status).toBe(200)
    expect(await cleanup.text()).toBe("ok")
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("[h3] onDispose:", expect.objectContaining({ message: "cleanup failed" })))

    if (!dev) return
    log.mockClear()
    const fallback = await app.fetch(new Request("https://app.test/fallback", { headers: { accept: "application/json" } }))
    expect(fallback.status).toBe(500)
    expect(fallback.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(await fallback.json()).toMatchObject({ status: 500 })
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[vitehub\] Unhandled error in GET \/fallback\nordinary error\n/))
    expect(log.mock.calls.some(([message]) => typeof message === "string" && message.startsWith("[request error]"))).toBe(false)
  }, 30_000)
})
