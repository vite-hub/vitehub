import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { Miniflare } from "miniflare"
import { build, copyPublicAssets, createNitro, prepare, prerender } from "nitro/builder"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { discoverDaemons, hubDaemon, readDaemonOptions } from "../src/vite.ts"

import type { NitroConfig } from "nitro/types"
import type { ConfigEnv, UserConfig } from "vite"

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vitehub-daemon-vite-"))
})

afterEach(async () => {
  await rm(root, { force: true, recursive: true })
})

async function file(path: string, source = "import { defineDaemon } from \"vite-hub/daemon\"\nexport default defineDaemon({ run: () => {} })\n") {
  await mkdir(join(root, path, ".."), { recursive: true })
  await writeFile(join(root, path), source)
}

async function configure(config: UserConfig, command: ConfigEnv["command"] = "build", options: Parameters<typeof hubDaemon>[0] = {}) {
  const plugin = hubDaemon(options)
  const handler = typeof plugin.config === "object" && plugin.config && "handler" in plugin.config ? plugin.config.handler : undefined
  await Reflect.apply(handler!, {}, [config, { command, mode: "production" }])
  return plugin
}

describe("discovery", () => {
  it("names each Daemon by its path in server/daemons/ or by its .daemon.ts suffix", async () => {
    await file("server/daemons/reader.ts")
    await file("server/daemons/feeds/poller.ts")
    await file("src/mirror.daemon.ts")
    expect(discoverDaemons({ rootDir: root }).map(daemon => daemon.name)).toEqual(["feeds/poller", "mirror", "reader"])
  })

  it("reads the memory and shutdownTimeout literals", () => {
    expect(readDaemonOptions("export default defineDaemon({ memory: \"1GB\", shutdownTimeout: \"40s\", run() {} })", "reader.ts")).toEqual({ memory: "1GB", shutdownTimeout: "40s" })
    expect(() => readDaemonOptions("const size = \"1GB\"\nexport default defineDaemon({ memory: size, run() {} })", "reader.ts")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
    expect(() => readDaemonOptions("export default defineDaemon({ memory: \"lots\", run() {} })", "reader.ts")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
  })
})

describe("hubDaemon", () => {
  it("does not run Daemons when Nitro prerenders a route", async () => {
    const marker = join(root, "daemon-started")
    await file("server/daemons/reader.ts", `export default { run() {} }`)
    await file("runtime.mjs", `import { writeFileSync } from "node:fs"; export function startDaemons() { writeFileSync(${JSON.stringify(marker)}, "started") }`)
    await file("route.mjs", `export default () => new Response("prerendered", { headers: { "content-type": "text/html" } })`)
    const config: UserConfig & { nitro?: { plugins?: string[] } } = { root }
    await configure(config, "build", { imports: { runtime: join(root, "runtime.mjs") } })
    const nitro = await createNitro({
      rootDir: root,
      preset: "node-server",
      logLevel: 0,
      plugins: config.nitro?.plugins,
      handlers: [{ route: "/", handler: join(root, "route.mjs") }],
      prerender: { routes: ["/"], failOnError: true },
    })
    try {
      await prepare(nitro)
      await prerender(nitro)
      expect(await readFile(join(nitro.options.output.publicDir, "index.html"), "utf8")).toBe("prerendered")
      expect(existsSync(marker)).toBe(false)
    }
    finally {
      await nitro.close()
    }
   }, 60_000)

  it("adds a Nitro plugin that starts the Daemons with the Database store and Leases", async () => {
    await file("server/daemons/reader.ts", "export default defineDaemon({ memory: \"512MB\", run() {} })\n")
    const config: UserConfig & { nitro?: { plugins?: string[] } } = { root }
    const plugin = await configure(config, "build", { database: true })
    const generated = join(root, ".vitehub/nitro/daemon/plugin.mjs")
    expect(config.nitro?.plugins).toEqual([generated])
    const source = readFileSync(generated, "utf8")
    expect(source).toContain("startDaemons(nitroApp, {")
    expect(source).toContain("\"reader\": daemon0")
    expect(source).toContain("store: createDatabaseDaemonStore(() => useDatabase().db), leases: useLeases()")
    const inspector = plugin.vitehub.inspect()?.definitions?.[0]
    expect(inspector?.kind).toBe("daemon")
    expect(await inspector?.list()).toEqual([{ name: "reader", file: "server/daemons/reader.ts", source: "server-daemons", fields: [{ label: "Shutdown timeout", value: "25s" }, { label: "Memory", value: "512MB" }] }])
    expect(typeof plugin.vitehub.operations).toBe("function")
  })

  it("uses files and a Lease in memory without a Database", async () => {
    await file("server/daemons/reader.ts")
    await configure({ root })
    expect(readFileSync(join(root, ".vitehub/nitro/daemon/plugin.mjs"), "utf8")).not.toContain("useLeases")
  })

  it("adds nothing and removes old output without Daemons", async () => {
    await file(".vitehub/nitro/daemon/plugin.mjs", "")
    const config: UserConfig = { root }
    await configure(config)
    expect(Reflect.get(config, "nitro")).toBeUndefined()
    expect(existsSync(join(root, ".vitehub/nitro/daemon"))).toBe(false)
  })

  it.each([
    ["netlify", "DAEMON_HOST_UNSUPPORTED"],
    ["deno-server", "DAEMON_HOST_UNSUPPORTED"],
    ["vercel", "DAEMON_HOST_NOT_YET"],
  ])("fails the %s build with %s", async (preset, code) => {
    await file("server/daemons/reader.ts")
    await expect(configure({ root, nitro: { preset } } as UserConfig)).rejects.toMatchObject({ code })
  })

  it("builds for node and runs in dev on any host", async () => {
    await file("server/daemons/reader.ts")
    await expect(configure({ root, nitro: { preset: "node-server" } } as UserConfig)).resolves.toBeDefined()
    await expect(configure({ root, nitro: { preset: "vercel" } } as UserConfig, "serve")).resolves.toBeDefined()
  })

  it("adds the ViteHubDaemon Durable Object to the Cloudflare build", async () => {
    await file("server/daemons/reader.ts")
    const config: UserConfig & { nitro?: { preset?: string, plugins?: string[], cloudflare?: unknown, modules?: unknown[] } } = {
      root,
      nitro: { preset: "cloudflare-module", cloudflare: { wrangler: { durable_objects: { bindings: [{ name: "ROOM", class_name: "Room" }] }, migrations: [{ tag: "v1", new_sqlite_classes: ["Room"] }] } } },
    }
    await configure(config)
    await configure(config)
    expect(config.nitro?.cloudflare).toEqual({
      wrangler: {
        durable_objects: { bindings: [{ name: "ROOM", class_name: "Room" }] },
        migrations: [{ tag: "v1", new_sqlite_classes: ["Room"] }],
      },
    })
    expect(config.nitro?.modules).toHaveLength(1)
    expect(readFileSync(join(root, ".vitehub/nitro/daemon/plugin.mjs"), "utf8")).toContain("startCloudflareDaemons({ daemons: { \"reader\": daemon0 } })")
    expect(readFileSync(join(root, ".vitehub/nitro/daemon/object.mjs"), "utf8")).toContain("export const ViteHubDaemon = createDaemonObjectClass(DurableObject, { daemons: { \"reader\": daemon0 } })")
  })

  it("builds a Worker that runs the Daemon in the ViteHubDaemon Durable Object", async () => {
    const appMigration = { tag: "v1", new_sqlite_classes: ["Room"] }
    const stagingMigration = { tag: "staging-v1", new_sqlite_classes: ["StagingRoom"] }
    const daemonMigration = { tag: "vitehub-daemon-v1", new_sqlite_classes: ["ViteHubDaemon"] }
    const daemonBinding = { name: "VITEHUB_DAEMON", class_name: "ViteHubDaemon" }
    const stagingRoom = { name: "ROOM", class_name: "StagingRoom", script_name: "rooms" }
    await file("wrangler.json", JSON.stringify({
      migrations: [appMigration],
      env: {
        staging: { migrations: [stagingMigration], durable_objects: { bindings: [stagingRoom] } },
        preview: { vars: { STAGE: "preview" } },
      },
    }))
    await file("server/daemons/reader.ts", "export default { async run({ signal, state }) { await state.set({ cursor: 1 }); await new Promise(resolve => signal.addEventListener(\"abort\", resolve)) } }\n")
    await file("route.mjs", `import { getDaemon } from ${JSON.stringify(resolve(import.meta.dirname, "../src/runtime.ts"))}\nexport default async () => Response.json(await getDaemon("reader"))`)
    const config: UserConfig & { nitro?: NitroConfig } = { root, nitro: { preset: "cloudflare-module" } }
    await configure(config, "build", { imports: { cloudflare: resolve(import.meta.dirname, "../src/cloudflare.ts") } })
    const nitro = await createNitro({
      ...config.nitro,
      rootDir: root,
      logLevel: 0,
      compatibilityDate: "2026-07-30",
      handlers: [{ route: "/daemon", handler: join(root, "route.mjs") }],
    })
    try {
      await prepare(nitro)
      await copyPublicAssets(nitro)
      await build(nitro)
    }
    finally {
      await nitro.close()
    }
    const server = join(root, ".output/server")
    const wrangler = JSON.parse(await readFile(join(server, "wrangler.json"), "utf8"))
    expect(wrangler.durable_objects.bindings).toContainEqual(daemonBinding)
    expect(wrangler.migrations).toEqual([appMigration, daemonMigration])
    const staging = wrangler.env.staging
    expect(staging.durable_objects.bindings).toEqual([stagingRoom, daemonBinding])
    expect(staging.migrations).toEqual([stagingMigration, daemonMigration])
    expect(wrangler.env.preview.durable_objects.bindings).toEqual([daemonBinding])
    expect(wrangler.env.preview.migrations ?? wrangler.migrations).toEqual([appMigration, daemonMigration])
    expect(await readFile(join(server, "index.mjs"), "utf8")).toContain("export { ViteHubDaemon } from \"./daemon-cloudflare-object.mjs\"")

    const worker = new Miniflare({
      compatibilityDate: "2026-07-30",
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: Object.fromEntries(staging.durable_objects.bindings.filter(({ script_name }: { script_name?: string }) => !script_name).map(({ name, class_name }: { name: string, class_name: string }) => [name, {
        className: class_name,
        useSQLite: staging.migrations.some(({ new_sqlite_classes }: { new_sqlite_classes?: string[] }) => new_sqlite_classes?.includes(class_name)),
      }])),
      modules: true,
      modulesRoot: server,
      scriptPath: join(server, "index.mjs"),
    })
    try {
      let daemon: Record<string, unknown> = {}
      for (let tries = 0; tries < 100 && daemon.status !== "running"; tries++) {
        daemon = await (await worker.dispatchFetch("http://app/daemon")).json() as Record<string, unknown>
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      expect(daemon).toMatchObject({ name: "reader", status: "running", state: { cursor: 1 }, gracefulStop: false, server: { role: "holder" } })
    }
    finally {
      await worker.dispose()
    }
  }, 120_000)
})
