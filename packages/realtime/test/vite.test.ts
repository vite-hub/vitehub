import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { afterEach, describe, expect, it, vi } from "vitest"
import { VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PREPARE } from "@vite-hub/internal/build/vite"
import { nitro } from "nitro/vite"
import { createBuilder, resolveConfig } from "vite"

const tempDirs: string[] = []

function hookHandler(hook: unknown): (id: string) => string {
  const handler: unknown = typeof hook === "function" ? hook : Reflect.get(Object(hook), "handler")
  if (typeof handler !== "function") throw new TypeError("Expected a Vite hook.")
  return handler as (id: string) => string
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe("hubRealtime", () => {
  it("drops the empty WebContainer protocol header before the WebSocket server reads it", async () => {
    const { hubRealtime } = await import("../src/vite.ts")
    const { configureServer } = hubRealtime({ driver: "memory" })
    if (typeof configureServer !== "function") throw new TypeError("Expected a Vite server hook.")
    const httpServer = new EventEmitter()
    Object.assign(process.versions, { webcontainer: "1.0" })
    try {
      Reflect.apply(configureServer, null, [{ httpServer }])
    }
    finally {
      Reflect.deleteProperty(process.versions, "webcontainer")
    }
    const empty = { "sec-websocket-protocol": "" }
    const vite = { "sec-websocket-protocol": "vite-hmr" }
    httpServer.emit("upgrade", { headers: empty })
    httpServer.emit("upgrade", { headers: vite })
    expect(empty).toEqual({})
    expect(vite).toEqual({ "sec-websocket-protocol": "vite-hmr" })
  })

  it.each([
    { base: "/", nitro: {}, route: "/_vitehub/realtime/**", served: "" },
    { base: "/portal/", nitro: {}, route: "/_vitehub/realtime/**", served: "/portal" },
    { base: "/portal/", nitro: { baseURL: "/" }, route: "/portal/_vitehub/realtime/**", served: "/portal" },
    { base: "/portal/", nitro: { baseURL: "/portal/" }, route: "/_vitehub/realtime/**", served: "/portal" },
    { base: "/nested/portal/", nitro: { baseURL: "/nested/" }, route: "/portal/_vitehub/realtime/**", served: "/nested/portal" },
    { base: "https://cdn.example/assets/", nitro: { baseURL: "/api/" }, route: "/_vitehub/realtime/**", served: "/api" },
    { base: "/assets/", define: { __VITEHUB_APP_BASE_URL__: JSON.stringify("/portal/") }, nitro: { baseURL: "/portal/" }, route: "/_vitehub/realtime/**", served: "/portal" },
  ])("mounts Realtime for $base with Nitro $nitro", async ({ base, define, nitro, route, served }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/comments.ts"), "export default {}\n")
    const { hubRealtime } = await import("../src/vite.ts")
    const config = { root, base, define, nitro }
    const plugin = hubRealtime({ driver: "memory" })
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>
    await hook(config, { command: "build" })
    expect(config.nitro).toMatchObject({ handlers: [expect.objectContaining({ route })] })
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    expect(hookHandler(plugin.load)(id)).toBe(`export default { available: true, driver: "memory"${served ? `, routeBase: ${JSON.stringify(served)}` : ""} }\n`)
  })

  it("tells server code that the build has rooms", async () => {
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory" })
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>
    await hook({ root, nitro: { preset: "node" } }, { command: "build" })
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    expect(hookHandler(plugin.load)(id)).toBe("export default { available: true, driver: \"memory\" }\n")
  })

  it.each(["inline", "file"])("targets the resolved Cloudflare room route with a Nitro base set in %s", async (source) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")
    if (source === "file") await writeFile(join(root, "nitro.config.ts"), 'export default { baseURL: "/api/" }\n')

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime()
    const assertRoute = { name: "assert-realtime-route", nitro: { setup(nitro) {
      expect(nitro.options.baseURL).toBe("/api/")
      expect(nitro.options.handlers).toEqual(expect.arrayContaining([expect.objectContaining({ route: "/_vitehub/realtime/**" })]))
    } } } satisfies import("vite").Plugin
    await resolveConfig({
      base: "https://cdn.example/assets/",
      configFile: false,
      root,
      nitro: { preset: "cloudflare" },
      plugins: [plugin, nitro(source === "inline" ? { baseURL: "/api/" } : {}), assertRoute],
    }, "build")
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    expect(hookHandler(plugin.load)(id)).toBe('import { env } from "cloudflare:workers"\nexport default { available: true, driver: "cloudflare", durableObjects: () => env.$DurableObject, routeBase: "/api" }\n')
    expect(hookHandler(plugin.load).call({ environment: { config: { consumer: "client" } } }, id)).toMatch(/^export default \{"available":false,/)
  })

  it("clears generated types when the last definition is deleted", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    const definition = join(root, "server/realtime/comments.ts")
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(definition, "export default {}\n")
    const { hubRealtime } = await import("../src/vite.ts")
    const configure = () => (hubRealtime().config as unknown as (config: { root: string }) => Promise<void>)({ root })
    const declaration = join(root, ".vitehub/realtime.d.ts")
    await configure()
    await expect(stat(declaration)).resolves.toBeDefined()
    await rm(definition)
    await configure()
    await expect(stat(declaration)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("dispatches every room call under one Vite base in a built Worker", async () => {
    const root = await mkdtemp(fileURLToPath(new URL("../.test-worker-", import.meta.url)))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}\n')
    await writeFile(join(root, "index.html"), "<main>Realtime</main>\n")
    await writeFile(join(root, "server/realtime/tabs.ts"), 'export default { access: "public", document: false, requests: true }\n')
    const handler = join(root, "rooms.ts")
    const serverEntry = fileURLToPath(new URL("../dist/server.js", import.meta.url))
    await writeFile(handler, `
      import { useRealtime } from ${JSON.stringify(serverEntry)}
      export default async () => {
        const room = useRealtime("tabs").room("one")
        const [request] = await room.request({}, { wait: "0ms" })
        const [notice, notified] = await room.notify({})
        const [refresh, refreshed] = await room.refresh()
        const [presence, people] = await room.people()
        return { request: request?.code, notice: notice?.code, notified, refresh: refresh?.code, refreshed, presence: presence?.code, people }
      }
    `)
    const { hubRealtime } = await import("../src/vite.ts")
    const builder = await createBuilder({
      root,
      base: "/portal/",
      configFile: false,
      logLevel: "silent",
      nitro: { preset: "cloudflare-module", handlers: [{ route: "/api/rooms", handler }] },
      plugins: [hubRealtime({ handlerImport: fileURLToPath(new URL("../dist/internal/server.js", import.meta.url)) }), nitro()],
    })
    await builder.buildApp()
    const server = join(root, ".output/server")
    const files = await readdir(server, { recursive: true })
    const { Miniflare } = await import("miniflare")
    const worker = new Miniflare({
      compatibilityDate: "2026-07-30",
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: { $DurableObject: { className: "$DurableObject", useSQLite: true } },
      modules: ["index.mjs", ...files.filter(file => file.endsWith(".mjs") && file !== "index.mjs")]
        .map(file => ({ path: join(server, file), type: "ESModule" as const })),
      modulesRoot: server,
    })
    try {
      const response = await worker.dispatchFetch("http://localhost/portal/api/rooms")
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({
        request: "REALTIME_ROOM_EMPTY", notified: { delivered: 0 }, refreshed: { reseeded: false }, people: [],
      })
    }
    finally {
      await worker.dispose()
    }
  }, 60_000)

  it("filters the resolveId and load hooks to the availability module", async () => {
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory" })
    const idFilter = (hook: unknown) => Reflect.get(Object(Reflect.get(Object(hook), "filter")), "id") as RegExp
    const ids = ["\0#vitehub/realtime/availability", "#vitehub/realtime/availability", "#vitehub/realtime/availability.mjs", "@vite-hub/realtime", "/app/server/api/rooms.ts"]
    expect(ids.filter(id => idFilter(plugin.resolveId).test(id))).toEqual(["#vitehub/realtime/availability"])
    expect(ids.filter(id => idFilter(plugin.load).test(id))).toEqual(["\0#vitehub/realtime/availability"])
  })

  it("reads the package fallback when no Realtime integration runs", async () => {
    const { default: availability } = await import("../src/internal/runtime/unavailable.ts")
    expect(availability).toMatchObject({ available: false, reason: "This build does not enable Realtime." })
  })

  it("bundles the public Vue entry without server Node modules", async () => {
    const { build } = await import("vite")
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-browser-"))
    tempDirs.push(root)
    const entry = fileURLToPath(new URL("../dist/vue.js", import.meta.url))
    await writeFile(join(root, "index.html"), `<script type="module" src="/entry.js"></script>`)
    await writeFile(join(root, "entry.js"), `export { useRealtimeTiptap } from ${JSON.stringify(entry)}`)
    const result = await build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [{
        name: "reject-server-builtins-in-browser",
        enforce: "pre",
        resolveId(id) {
          if (id.startsWith("node:")) throw new Error(`Browser entry imports server builtin ${id}`)
        },
      }],
      build: { write: false, rollupOptions: { input: join(root, "entry.js"), preserveEntrySignatures: "strict" } },
    })
    const outputs = Array.isArray(result)
      ? result.flatMap(bundle => bundle.output)
      : "output" in result ? result.output : []
    const expectedFacade = join(root, "entry.js").replaceAll("\\", "/")
    const entryChunk = outputs.find(output => output.type === "chunk"
      && output.facadeModuleId?.replaceAll("\\", "/") === expectedFacade)
    if (entryChunk?.type !== "chunk") throw new Error("Vite did not emit a JavaScript entry chunk")
    expect(entryChunk.exports).toContain("useRealtimeTiptap")
  })

  it("ships one y-tiptap copy, so carets find the sync plugin that Collaboration installs", async () => {
    const { readdir, readFile } = await import("node:fs/promises")
    const dist = fileURLToPath(new URL("../dist/", import.meta.url))
    const files = (await readdir(dist)).filter(file => file.endsWith(".js"))
    const sources = await Promise.all(files.map(file => readFile(join(dist, file), "utf8")))

    expect(sources.join("\n").match(/new PluginKey\("y-sync"\)/g)).toHaveLength(1)
    expect(sources.some(source => /from ["']@tiptap\/(?:y-tiptap|extension-collaboration)/.test(source))).toBe(false)
  })

  it.each([false, true])("uses Nitro's Durable Object transport for Cloudflare realtime (Nuxt replay: %s)", async (nuxt) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime()
    const config = { [VITEHUB_NITRO_CONFIG_CONTEXT]: nuxt, base: "/wiki/", root, nitro: { preset: "cloudflare", ...(nuxt ? { baseURL: "/wiki/" } : {}) } }
    const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>
    await hook(config)

    expect(config.nitro).toMatchObject({
      preset: "cloudflare-module",
      handlers: [expect.objectContaining({ lazy: true, route: "/_vitehub/realtime/**" })],
      cloudflare: {
        wrangler: {
          durable_objects: {
            bindings: [{ class_name: "$DurableObject", name: "$DurableObject" }],
          },
          migrations: [{ new_sqlite_classes: ["$DurableObject"], tag: "vitehub-realtime-v1" }],
        },
      },
    })
    expect(config).toMatchObject({
      define: { __VITEHUB_APP_BASE_URL__: JSON.stringify("/wiki/") },
    })
    const plugins = (config.nitro as { plugins?: string[] }).plugins ?? []
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    expect(hookHandler(plugin.load)(id)).toBe('import { env } from "cloudflare:workers"\nexport default { available: true, driver: "cloudflare", durableObjects: () => env.$DurableObject, routeBase: "/wiki" }\n')
    const durable = plugins.find(file => file.endsWith("durable-object.mjs"))
    expect(durable).toBeDefined()
    const { readFile } = await import("node:fs/promises")
    await expect(readFile(durable!, "utf8")).resolves.not.toContain("import ")
    const hooks: Array<(durable: unknown, context: { state: unknown, env: unknown }) => void> = []
    const { default: install } = await import(pathToFileURL(durable!).href) as { default: (nitroApp: unknown) => void }
    install({ hooks: { hook: (name: string, fn: (typeof hooks)[number]) => name === "cloudflare:durable:init" && hooks.push(fn) } })
    const autoResponses: unknown[] = []
    vi.stubGlobal("WebSocketRequestResponsePair", class {
      constructor(public request: string, public response: string) {}
    })
    const state = { storage: {}, setWebSocketAutoResponse: (pair: unknown) => autoResponses.push(pair) }
    const env = { DB: {} }
    for (const fn of hooks) fn({}, { state, env })
    vi.unstubAllGlobals()
    expect(autoResponses).toEqual([{ request: "ping", response: "pong" }])
  })

  it("answers keepalive pings in workerd without running the Durable Object", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")
    const { hubRealtime } = await import("../src/vite.ts")
    const config: { root: string, nitro: { plugins?: string[], preset: string } } = { root, nitro: { preset: "cloudflare" } }
    await (hubRealtime().config as unknown as (config: Record<string, unknown>) => Promise<void>)(config)
    const { readFile } = await import("node:fs/promises")
    const plugin = await readFile(config.nitro.plugins!.find(file => file.endsWith("durable-object.mjs"))!, "utf8")
    const { Miniflare } = await import("miniflare")
    const runtime = new Miniflare({
      compatibilityDate: "2026-07-30",
      durableObjects: { ROOM: { className: "Room", useSQLite: true } },
      modules: [
        {
          type: "ESModule",
          path: "index.mjs",
          contents: `import install from "./plugin.mjs"
            const hooks = []
            install({ hooks: { hook: (name, fn) => name === "cloudflare:durable:init" && hooks.push(fn) } })
            export class Room {
              constructor(state, env) {
                this.state = state
                this.messages = []
                for (const fn of hooks) fn(this, { state, env })
              }
              fetch(request) {
                if (request.headers.get("upgrade") !== "websocket") return Response.json(this.messages)
                const [client, server] = Object.values(new WebSocketPair())
                this.state.acceptWebSocket(server)
                return new Response(null, { status: 101, webSocket: client })
              }
              webSocketMessage(socket, message) {
                this.messages.push(message)
                socket.send("seen")
              }
            }
            export default {
              fetch(request, env) { return env.ROOM.get(env.ROOM.idFromName("rooms")).fetch(request) },
            }`,
        },
        { type: "ESModule", path: "plugin.mjs", contents: plugin },
      ],
    })
    try {
      const socket = (await runtime.dispatchFetch("https://example.com/", { headers: { upgrade: "websocket" } })).webSocket!
      socket.accept()
      const replies: unknown[] = []
      const next = () => new Promise<void>(resolve => socket.addEventListener("message", (event) => {
        replies.push(event.data)
        resolve()
      }, { once: true }))
      let reply = next()
      socket.send("ping")
      await reply
      reply = next()
      socket.send("hello")
      await reply
      socket.close()

      expect(replies).toEqual(["pong", "seen"])
      await expect((await runtime.dispatchFetch("https://example.com/")).json()).resolves.toEqual(["hello"])
    }
    finally {
      await runtime.dispose()
    }
  }, 30_000)

  it("loads the Yjs packages as one module graph in the Nitro environment", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory" })
    const config = { root } as Record<string, unknown>
    const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>
    const configEnvironment = plugin.configEnvironment as unknown as (name: string, config: Record<string, unknown>) => unknown
    await hook(config)
    expect(config).not.toHaveProperty("environments")
    expect(configEnvironment("ssr", {})).toBeUndefined()
    expect(configEnvironment("nitro", { resolve: { noExternal: [/^nitro/] } })).toMatchObject({ resolve: { noExternal: expect.arrayContaining(["yjs", "y-protocols", "lib0", "@tiptap/y-tiptap"]) } })
  })

  it("leaves unchanged generated files untouched, so a CLI command does not rebuild the running dev server", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")
    const { hubRealtime } = await import("../src/vite.ts")
    const hook = hubRealtime({ driver: "memory" }).config as unknown as (config: Record<string, unknown>) => Promise<void>
    await hook({ root })
    const directory = join(root, ".vitehub/nitro/realtime")
    const files = (await readdir(directory)).map(name => join(directory, name))
    const written = new Date("2020-01-01T00:00:00Z")
    await Promise.all(files.map(file => utimes(file, written, written)))

    await hook({ root })

    const modified = await Promise.all(files.map(async file => (await stat(file)).mtime.toISOString()))
    expect(files.length).toBeGreaterThan(1)
    expect(new Set(modified)).toEqual(new Set([written.toISOString()]))
  })

  it("requires an explicit driver for a production host without a room driver", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime()
    const config = { root, nitro: { preset: "netlify" } }
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>

    await expect(hook(config, { command: "build" }))
      .rejects.toMatchObject({ code: "REALTIME_MISSING_DRIVER" })
  })

  it.each([
    { name: "auto", options: {}, expected: "auto" },
    { name: "redis", options: { driver: "redis" as const }, expected: "redis" },
  ])("shares rooms across instances in a Node build with $name", async ({ options, expected }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime(options)
    const config = { root, nitro: { preset: "node-server" } } as Record<string, unknown>
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>
    await expect(hook(config, { command: "build" })).resolves.toBeUndefined()

    const { readFile } = await import("node:fs/promises")
    const handler = await readFile(join(root, ".vitehub/nitro/realtime/handler.ts"), "utf8")
    expect(handler).toContain(`import { useRealtimeBus } from "@vite-hub/realtime/bus"`)
    expect(handler).toContain(`createRealtimeHandler(registry, { bus: () => useRealtimeBus(${JSON.stringify(expected)}, { namespace: ${JSON.stringify(basename(root))} }) })`)
    const busPlugin = join(root, ".vitehub/nitro/realtime/bus.mjs")
    expect(await readFile(busPlugin, "utf8")).toContain("closeRealtimeBuses()")
    expect(config.nitro).toMatchObject({ plugins: [busPlugin], features: { websocket: true }, handlers: [expect.objectContaining({ lazy: false })] })
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    expect(hookHandler(plugin.load)(id)).toContain("resolveRealtimeNodeDriver(")
    expect(hookHandler(plugin.load).call({ environment: { config: { consumer: "client" } } }, id)).toMatch(/^export default \{"available":false,/)
  })

  it.each([
    { name: "auto", options: {}, expected: "auto" },
    { name: "redis", options: { driver: "redis" as const }, expected: "redis" },
  ])("shares rooms across Vercel Function instances with $name and no memory fallback", async ({ options, expected }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime(options)
    const assertEntry = { name: "assert-vercel-entry", nitro: { setup(nitro) {
      expect(nitro.options.vercel?.entryFormat).toBe("node")
    } } } satisfies import("vite").Plugin
    const config = await resolveConfig({ configFile: false, root, nitro: { preset: "vercel" }, plugins: [plugin, nitro(), assertEntry] }, "build")

    const { readFile } = await import("node:fs/promises")
    const namespace = JSON.stringify(basename(root))
    expect(await readFile(join(root, ".vitehub/nitro/realtime/handler.ts"), "utf8")).toContain(`useRealtimeBus(${JSON.stringify(expected)}, { namespace: ${namespace}, shared: true }) })`)
    expect(await readFile(join(root, ".vitehub/nitro/realtime/bus.mjs"), "utf8")).toContain(`logRealtimeNodeDriver(${JSON.stringify(expected)}, { namespace: ${namespace}, shared: true })`)
    expect(config.nitro).toMatchObject({ features: { websocket: true }, handlers: [expect.objectContaining({ lazy: false })] })
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    expect(hookHandler(plugin.load)(id)).toContain("resolveRealtimeNodeDriver(")
  })

  it.each(["file", "inline"])("shares rooms when Nitro resolves Vercel from %s config", async (source) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")
    if (source === "file") await writeFile(join(root, "nitro.config.mjs"), 'export default { preset: "vercel" }\n')
    const { hubRealtime } = await import("../src/vite.ts")
    const createConfig = (driver: "auto" | "memory") => resolveConfig({
      configFile: false,
      root,
      plugins: [hubRealtime({ driver }), nitro(source === "inline" ? { preset: "vercel" } : {})],
    }, "build")

    await createConfig("auto")
    const { readFile } = await import("node:fs/promises")
    expect(await readFile(join(root, ".vitehub/nitro/realtime/handler.ts"), "utf8")).toContain("shared: true")
    await expect(createConfig("memory")).rejects.toMatchObject({ code: "REALTIME_DRIVER_CONFLICT" })
  })

  it("rejects the memory driver in a Vercel build", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    await expect(resolveConfig({ configFile: false, root, nitro: { preset: "vercel" }, plugins: [hubRealtime({ driver: "memory" }), nitro()] }, "build"))
      .rejects.toMatchObject({ code: "REALTIME_DRIVER_CONFLICT", why: expect.stringContaining("the vercel host runs more than one process") })
  })

  it.each([false, true])("requires a Vercel bus only for a generated handler (contribution: %s)", async (contribute) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime(contribute ? { contribute: () => ({ definitions: [{ name: "document", handler: join(root, "document.ts") }] }) } : {})
    const config = { root, nitro: { preset: "vercel" } }
    const hook = plugin.config as unknown as (config: unknown, environment: { command: string }) => Promise<void>
    await hook(config, { command: "build" })
    const entries = plugin.api.deploymentEnv({ host: "vercel" })
    if (contribute) expect(entries).toContainEqual(expect.objectContaining({ required: true, names: ["REDIS_URL", "KV_URL", "REALTIME_POSTGRES_URL"] }))
    else expect(entries).toEqual([])
  })

  it("passes the app's Databases to the bus when the Default Database is on Postgres, also when it resolves at buildStart", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    await writeFile(join(root, "package.json"), JSON.stringify({ name: "my-app" }))
    const { hubRealtime } = await import("../src/vite.ts")
    let dialect: string | undefined
    let driver: string | undefined
    const databasePlugin = { name: "@vite-hub/database/vite", api: { getConfig: () => dialect ? { databases: { default: { dialect, driver } } } : undefined } }
    const plugin = hubRealtime({ databaseImport: "@vite-hub/database/runtime/registry", importBase: "vite-hub/realtime" })
    const config = { root, nitro: { preset: "node-server" }, plugins: [[databasePlugin]] } as Record<string, unknown>
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>
    await hook(config, { command: "build" })

    const { readFile } = await import("node:fs/promises")
    const handlerFile = join(root, ".vitehub/nitro/realtime/handler.ts")
    const busFile = join(root, ".vitehub/nitro/realtime/bus.mjs")
    expect(await readFile(handlerFile, "utf8")).toContain(`useRealtimeBus("auto", { namespace: "my-app" }) })`)

    dialect = "postgresql"
    await (plugin.buildStart as unknown as () => Promise<void>)()
    expect(await readFile(handlerFile, "utf8")).toContain(`useRealtimeBus("auto", { databases: () => import("@vite-hub/database/runtime/registry").then(module => module.databases), namespace: "my-app" })`)
    expect(await readFile(busFile, "utf8")).toContain(`logRealtimeNodeDriver("auto", { database: true, namespace: "my-app" })`)
    expect(plugin.api.deploymentEnv({ host: "vercel" })[0]).toMatchObject({ required: false })

    driver = "node-postgres"
    await (plugin.buildStart as unknown as () => Promise<void>)()
    expect(await readFile(handlerFile, "utf8")).not.toContain("databases:")
    expect(await readFile(busFile, "utf8")).not.toContain("database: true")
    expect(plugin.api.deploymentEnv({ host: "vercel" })[0]).toMatchObject({ required: true })
  })

  it.each([
    { name: "the dev server", command: "serve", preset: "node-server", prepare: false, options: { driver: "postgres" as const } },
    { name: "Nuxt prepare on Node", command: "build", preset: "node-server", prepare: true, options: {} },
    { name: "Nuxt prepare on Vercel", command: "build", preset: "vercel", prepare: true, options: {} },
  ])("keeps rooms in memory on $name", async ({ command, preset, prepare, options }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const config = { root, nitro: { preset }, [VITEHUB_PREPARE]: prepare } as Record<string, unknown>
    const hook = hubRealtime(options).config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>
    await hook(config, { command })

    const { readFile } = await import("node:fs/promises")
    expect(await readFile(join(root, ".vitehub/nitro/realtime/handler.ts"), "utf8")).toContain("export default createRealtimeHandler(registry)\n")
    expect((config.nitro as { plugins?: string[] }).plugins ?? []).not.toContain(join(root, ".vitehub/nitro/realtime/bus.mjs"))
  })

  it("rejects a Postgres driver outside the Node and Vercel presets", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const hook = hubRealtime({ driver: "postgres" }).config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>
    await expect(hook({ root, nitro: { preset: "netlify" } }, { command: "build" }))
      .rejects.toMatchObject({ code: "REALTIME_DRIVER_CONFLICT", why: expect.stringContaining("needs a Node.js server") })
  })

  it.each(["https://cdn.example.com/assets/", "//cdn.example.com/assets/", "./"])(
    "does not treat the Vite asset base %s as an application path",
    async (base) => {
      const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
      tempDirs.push(root)
      await mkdir(join(root, "server/realtime"), { recursive: true })
      await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

      const { hubRealtime } = await import("../src/vite.ts")
      const plugin = hubRealtime({ driver: "memory" })
      const config = { base, root } as Record<string, unknown>
      const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>
      await hook(config)

      expect(config).toMatchObject({
        define: { __VITEHUB_APP_BASE_URL__: JSON.stringify("/") },
      })
    },
  )

  it("rejects the Cloudflare driver with a non-Cloudflare Nitro preset", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "cloudflare" })
    const config = { root, nitro: { preset: "node-server" } }
    const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>

    await expect(hook(config)).rejects.toMatchObject({ code: "REALTIME_DRIVER_CONFLICT", why: expect.stringContaining("the node host") })
    expect(config.nitro.preset).toBe("node-server")
  })

  it("allows an acknowledged single-process memory driver", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory" })
    const config = { root } as Record<string, unknown>
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>

    await expect(hook(config, { command: "build" })).resolves.toBeUndefined()
    expect(config.nitro).toMatchObject({ features: { websocket: true } })
  })

  it("rejects the memory driver for distributed Deno deployments", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/document.ts"), "export default {}\n")

    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory" })
    const config = { root, nitro: { preset: "deno-deploy" } }
    const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>

    await expect(hook(config)).rejects.toMatchObject({ code: "REALTIME_DRIVER_CONFLICT", why: expect.stringContaining("the deno host") })
  })
  it.each([
    { name: "Cloudflare", nitro: { preset: "cloudflare" }, command: "build", options: {}, driver: "cloudflare" },
    { name: "development", nitro: {}, command: "serve", options: {}, driver: "memory" },
    { name: "an explicit memory driver", nitro: { preset: "node" }, command: "build", options: { driver: "memory" as const }, driver: "memory" },
    { name: "a Node build", nitro: { preset: "node" }, command: "build", options: {}, driver: "memory" },
    { name: "a Vercel build", nitro: { preset: "vercel" }, command: "build", options: {}, driver: "memory" },
  ])("adds contributed definitions and plugins on $name", async ({ nitro, command, options, driver }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    const contexts: unknown[] = []
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({
      ...options,
      contribute: (context) => {
        contexts.push(context)
        return { definitions: [{ handler: join(context.directory, "content.mjs"), name: "content" }], plugins: [join(context.directory, "content-live.mjs")] }
      },
    })
    const config = { root, nitro } as Record<string, unknown>
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>
    await hook(config, { command })

    expect(contexts).toEqual([{ applicationDefinitions: [], directory: join(root, ".vitehub/nitro/realtime"), driver, projectRoot: root, serverDirs: undefined }])
    const registry = await import("node:fs/promises").then(fs => fs.readFile(join(root, ".vitehub/nitro/realtime/registry.mjs"), "utf8"))
    expect(registry).toContain("content.mjs")
    const types = await import("node:fs/promises").then(fs => fs.readFile(join(root, ".vitehub/realtime.d.ts"), "utf8"))
    expect(types).toContain('declare module "@vite-hub/realtime" {')
    expect(types).toContain('"content": unknown')
    const durable = driver === "cloudflare" ? [join(root, ".vitehub/nitro/realtime/durable-object.mjs")] : []
    const bus = command === "build" && !("driver" in options) && driver === "memory" ? [join(root, ".vitehub/nitro/realtime/bus.mjs")] : []
    expect(config.nitro).toMatchObject({ plugins: [...durable, ...bus, join(root, ".vitehub/nitro/realtime/content-live.mjs")] })
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    expect(hookHandler(plugin.load)(id)).toContain("export default { available: true, driver")
  })

  it.each(["netlify", "deno-deploy"])("leaves contributions out without an error on %s", async (preset) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    let called = false
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ contribute: () => {
      called = true
      return { definitions: [{ handler: join(root, "content.mjs"), name: "content" }] }
    } })
    const config = { root, nitro: { preset } } as Record<string, unknown>
    const hook = plugin.config as unknown as (config: Record<string, unknown>, environment: { command: string }) => Promise<void>

    await expect(hook(config, { command: "build" })).resolves.toBeUndefined()
    expect(called).toBe(false)
    expect(config.nitro).toEqual({ preset })
    const id = hookHandler(plugin.resolveId)("#vitehub/realtime/availability")
    const source = hookHandler(plugin.load)(id)
    const { default: availability } = await import(`data:text/javascript,${encodeURIComponent(source)}`)
    expect(availability).toMatchObject({ available: false })
  })

  it("keeps an application definition over a contributed one with the same name", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-vite-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await writeFile(join(root, "server/realtime/content.ts"), "export default {}\n")
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory", contribute: (context) => {
      expect(context.applicationDefinitions).toEqual(["content"])
      return { definitions: [{ handler: join(root, "generated.mjs"), name: "content" }] }
    } })
    const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>
    await hook({ root })
    const registry = await import("node:fs/promises").then(fs => fs.readFile(join(root, ".vitehub/nitro/realtime/registry.mjs"), "utf8"))
    expect(registry).toContain("server/realtime/content.ts")
    expect(registry).not.toContain("generated.mjs")
  })
})

describe("inline Workspace of a Realtime Definition", () => {
  const inline = "import { defineRealtime } from \"vite-hub/realtime\"\nexport default defineRealtime({ access: \"public\", document: { workspace: { store: { driver: \"memory\" } } } })\n"
  const named = "import { defineRealtime } from \"vite-hub/realtime\"\nexport default defineRealtime({ access: \"public\", document: { workspace: \"docs\" } })\n"

  async function project(files: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-inline-"))
    tempDirs.push(root)
    await mkdir(join(root, "server/realtime"), { recursive: true })
    await Promise.all(Object.entries(files).map(([name, source]) => writeFile(join(root, "server/realtime", name), source)))
    return root
  }

  it("contributes one Workspace with the name of each Definition that declares it inline", async () => {
    const root = await project({ "notes.ts": inline, "shared.ts": named })
    const { hubRealtime } = await import("../src/vite.ts")
    const contributions = await hubRealtime({ driver: "memory" }).vitehub.workspaces({ projectRoot: root, root })
    const module = join(root, ".vitehub/realtime/workspaces/notes.mjs")
    expect(contributions).toEqual([{ definition: { module }, name: "notes", reason: "Stores the documents of the Realtime Definition \"notes\"." }])
    expect(await readFile(module, "utf8")).toContain("import definition from \"../../../server/realtime/notes.ts\"\n\nexport default definition.document.workspace\n")
  })

  it("fails the build when Workspace is not enabled", async () => {
    const root = await project({ "notes.ts": inline })
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory" })
    const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>
    await expect(hook({ plugins: [plugin], root })).rejects.toMatchObject({ code: "REALTIME_WORKSPACE_DISABLED", message: expect.stringContaining("\"notes\"") })
    await expect(hook({ plugins: [[plugin, { name: "@vite-hub/workspace/vite" }]], root })).resolves.toBeUndefined()
  })

  it("needs no Workspace plugin for a Workspace that the Definition names", async () => {
    const root = await project({ "shared.ts": named })
    const { hubRealtime } = await import("../src/vite.ts")
    const plugin = hubRealtime({ driver: "memory" })
    const hook = plugin.config as unknown as (config: Record<string, unknown>) => Promise<void>
    await expect(hook({ plugins: [plugin], root })).resolves.toBeUndefined()
  })
})
