import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createNitro, prepare, prerender } from "nitro/builder"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { vercelDaemonEntries } from "../src/vercel.ts"
import { discoverDaemons, hubDaemon, readDaemonOptions } from "../src/vite.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ConfigEnv, UserConfig } from "vite"

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vitehub-daemon-vite-"))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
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

  it("reads the instances literal, 0 included", () => {
    expect(readDaemonOptions("export default defineDaemon({ instances: 0, run() {} })", "reader.ts")).toEqual({ instances: 0 })
    expect(readDaemonOptions("export default defineDaemon({ instances: 1, run() {} })", "reader.ts")).toEqual({ instances: 1 })
    expect(readDaemonOptions("export default defineDaemon({ run() {} })", "reader.ts")).toEqual({})
    expect(() => readDaemonOptions("const count = 0\nexport default defineDaemon({ instances: count, run() {} })", "reader.ts")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
    expect(() => readDaemonOptions("export default defineDaemon({ instances: 2, run() {} })", "reader.ts")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
  })

  it.each([
    `import { defineDaemon as daemon } from "vite-hub/daemon"; export default daemon({ instances: 0, run() {} })`,
    `import * as daemon from "@vite-hub/daemon"; export default daemon.defineDaemon({ instances: 0, run() {} })`,
    "export default defineDaemon({ ...shared, instances: 0, run() {} })",
    "export default defineDaemon({ instances: 1, ...{ instances: 0 }, run() {} })",
    "export default { instances: 0, run() {} }",
  ])("reads the final count from %s", (source) => {
    expect(readDaemonOptions(source, "reader.ts")).toEqual({ instances: 0 })
  })

  it.each([
    "export default defineDaemon({ ...shared, run() {} })",
    "export default defineDaemon({ instances: 0, ...shared, run() {} })",
    "export default defineDaemon({ instances: 0, [key]: 1, run() {} })",
    "export default defineDaemon(shared)",
    "export default shared",
  ])("rejects an unread count in %s", (source) => {
    expect(() => readDaemonOptions(source, "reader.ts")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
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
  })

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
    ["cloudflare-module", "DAEMON_HOST_NOT_YET"],
  ])("fails the %s build with %s", async (preset, code) => {
    await file("server/daemons/reader.ts")
    await expect(configure({ root, nitro: { preset } } as UserConfig)).rejects.toMatchObject({ code })
  })

  it("builds for node and runs in dev on any host", async () => {
    await file("server/daemons/reader.ts")
    await expect(configure({ root, nitro: { preset: "node-server" } } as UserConfig)).resolves.toBeDefined()
    await expect(configure({ root, nitro: { preset: "vercel" } } as UserConfig, "serve")).resolves.toBeDefined()
  })
})

describe("Vercel", () => {
  const vercel = { preset: "vercel" }

  async function prepareFiles(plugin: ReturnType<typeof hubDaemon>) {
    const out: string[] = []
    const feature = plugin.vitehub.cli.namespaces?.[0]?.features[0]
    const context = { cwd: root, rootDir: root, stdout: { write: (chunk: string) => out.push(chunk) } }
    const code = await feature?.run([], context as unknown as ViteHubCliContext)
    return { code, out: out.join("") }
  }

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("maps each Daemon to one instance, the smallest Vercel memory, and its shutdownTimeout plus 5 seconds", () => {
    expect(vercelDaemonEntries([{ name: "feeds/poller", memory: "1536MB", shutdownTimeout: "40s" }, { name: "reader" }], "fra1")).toEqual({
      "feeds-poller": { root: "./", entrypoint: "Dockerfile.vitehub#feeds-poller", instances: { fra1: 1 }, resources: { requests: { memory: "2Gi" } }, terminationGracePeriodSeconds: 45 },
      "reader": { root: "./", entrypoint: "Dockerfile.vitehub#reader", instances: { fra1: 1 }, resources: { requests: { memory: "1Gi" } }, terminationGracePeriodSeconds: 30 },
    })
    expect(() => vercelDaemonEntries([{ name: "big", memory: "16GB" }], "iad1")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
    expect(() => vercelDaemonEntries([{ name: "a/b" }, { name: "a-b" }], "iad1")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
  })

  it("writes the declared instances to vercel.json, 0 included, and keeps 1 as the default", async () => {
    expect(vercelDaemonEntries([{ name: "idle", instances: 0 }, { name: "one", instances: 1 }, { name: "plain" }], "fra1")).toMatchObject({
      idle: { instances: { fra1: 0 } },
      one: { instances: { fra1: 1 } },
      plain: { instances: { fra1: 1 } },
    })

    await file("server/daemons/idle.ts", `import { defineDaemon as daemon } from "vite-hub/daemon"; export default daemon({ instances: 0, run() {} })`)
    await file("server/daemons/plain.ts")
    const options = { database: true }
    const plugin = await configure({ root, nitro: vercel } as UserConfig, "serve", options)
    await prepareFiles(plugin)
    const written: { daemons: Record<string, { instances: Record<string, number> }> } = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"))
    expect(written.daemons.idle?.instances).toEqual({ iad1: 0 })
    expect(written.daemons.plain?.instances).toEqual({ iad1: 1 })
    await expect(configure({ root, nitro: vercel } as UserConfig, "build", options)).resolves.toBeDefined()
  })

  it("rejects an unread count when preparing or checking Vercel files", async () => {
    await file("server/daemons/reader.ts", "const shared = { instances: 1 }; export default defineDaemon({ instances: 0, ...shared, run() {} })")
    const options = { database: true }
    const plugin = await configure({ root, nitro: vercel } as UserConfig, "serve", options)
    await expect(prepareFiles(plugin)).rejects.toMatchObject({ code: "DAEMON_DEFINITION_INVALID" })
    await expect(configure({ root, nitro: vercel } as UserConfig, "build", options)).rejects.toMatchObject({ code: "DAEMON_DEFINITION_INVALID" })
    await expect(configure({ root, nitro: { preset: "node-server" } } as UserConfig)).resolves.toBeDefined()
  })

  it("fails the build without a Database", async () => {
    await file("server/daemons/reader.ts")
    await expect(configure({ root, nitro: vercel } as UserConfig)).rejects.toMatchObject({ code: "DAEMON_VERCEL_DATABASE_REQUIRED" })
  })

  it.each(["worker1", "a".repeat(65), "vitehub-build"])("rejects the invalid or reserved stage name %s", (name) => {
    expect(() => vercelDaemonEntries([{ name }], "iad1")).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
  })

  it("rejects shutdown grace above 3600 seconds", () => {
    expect(vercelDaemonEntries([{ name: "reader", shutdownTimeout: "3595s" }], "iad1").reader?.terminationGracePeriodSeconds).toBe(3600)
    expect(() => vercelDaemonEntries([{ name: "reader", shutdownTimeout: "1h" }], "iad1")).toThrow(expect.objectContaining({ why: expect.stringContaining("3600 seconds") }))
  })

  it.each([
    { existing: "a-b", entrypoint: "Dockerfile" },
    { existing: "a--b", entrypoint: "Dockerfile" },
    { existing: "a-b", entrypoint: "Dockerfile.vitehub#a-b", root: "./worker" },
    { existing: "a-b", entrypoint: "Dockerfile.vitehub#custom", root: "./" },
  ])("preserves unmanaged Daemons when $existing at $entrypoint collides", async ({ existing, ...entry }) => {
    await file("server/daemons/a/b.ts")
    const config = JSON.stringify({ daemons: { [existing]: entry } })
    await file("vercel.json", config)
    const plugin = await configure({ root, nitro: vercel } as UserConfig, "serve")
    await expect(prepareFiles(plugin)).rejects.toMatchObject({ why: expect.stringContaining(JSON.stringify(existing)) })
    expect(await readFile(join(root, "vercel.json"), "utf8")).toBe(config)
    expect(existsSync(join(root, "Dockerfile.vitehub"))).toBe(false)
  })

  it("rejects the Bun runtime Nitro resolves before building the bundle", async () => {
    await file("server/daemons/reader.ts")
    await file("vercel.json", JSON.stringify({ bunVersion: "1.x" }))
    const options = { database: true }
    await prepareFiles(await configure({ root, nitro: vercel } as UserConfig, "serve", options))
    const config = { root, nitro: { ...vercel, rootDir: root } }
    await configure(config, "build", options)
    const nitro = await createNitro(config.nitro)
    try {
      await nitro.hooks.callHook("build:before", nitro)
      await expect(nitro.hooks.callHook("build:config", nitro, { builder: "vite", rollup: {} })).rejects.toMatchObject({ why: expect.stringContaining("bun1.x") })
    }
    finally {
      await nitro.close()
    }
  })

  it("fails the build until `vitehub prepare` writes vercel.json and the Dockerfile", async () => {
    await file("server/daemons/reader.ts", "export default defineDaemon({ memory: \"512MB\", shutdownTimeout: \"40s\", run() {} })\n")
    await file("pnpm-lock.yaml", "")
    await file("vercel.json", `${JSON.stringify({ regions: ["fra1"], daemons: { mine: { root: "./worker", entrypoint: "Dockerfile" } } })}\n`)
    await expect(configure({ root, nitro: vercel } as UserConfig, "build", { database: true })).rejects.toMatchObject({ code: "DAEMON_VERCEL_CONFIG_STALE", why: expect.stringContaining("vercel.json, Dockerfile.vitehub") })

    const config: UserConfig & { nitro?: { plugins?: string[] } } = { root, nitro: vercel } as UserConfig
    const options = { database: true, vercelBuildArgs: () => ["PUBLIC_TITLE"] }
    const plugin = await configure(config, "serve", options)
    expect(await prepareFiles(plugin)).toEqual({ code: 0, out: "prepare: wrote vercel.json, Dockerfile.vitehub, Dockerfile.vitehub.dockerignore. Commit them.\n" })
    expect(JSON.parse(await readFile(join(root, "vercel.json"), "utf8"))).toEqual({
      $schema: "https://openapi.vercel.sh/vercel.json",
      regions: ["fra1"],
      daemons: {
        mine: { root: "./worker", entrypoint: "Dockerfile" },
        reader: { root: "./", entrypoint: "Dockerfile.vitehub#reader", instances: { fra1: 1 }, resources: { requests: { memory: "1Gi" } }, terminationGracePeriodSeconds: 45 },
      },
    })
    expect(await readFile(join(root, "Dockerfile.vitehub"), "utf8")).toBe([
      "# Generated by `vitehub prepare`. Vercel builds one image for each Daemon in vercel.json from a stage of this file.",
      "# Run `vitehub prepare` again after you add, remove, or change a Daemon, and commit this file and vercel.json.",
      "FROM node:24-slim AS vitehub-build",
      "WORKDIR /app",
      "COPY . .",
      "RUN corepack enable && pnpm install --frozen-lockfile",
      "ARG PUBLIC_TITLE",
      "RUN VITEHUB_HOST=vercel pnpm run build",
      "",
      "FROM node:24-slim AS vitehub-daemon",
      "# Vercel adds its certificate authority to this bundle, which fetch needs to reach a service binding.",
      "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*",
      "WORKDIR /app",
      "COPY --from=vitehub-build /app/.vercel/output/functions/__server.func server/",
      "USER node",
      "ENV NODE_ENV=production",
      "STOPSIGNAL SIGTERM",
      "CMD [\"node\",\"server/index.mjs\"]",
      "",
      "FROM vitehub-daemon AS reader",
      "ENV VITEHUB_DAEMON=\"reader\"",
      "",
    ].join("\n"))
    expect(await readFile(join(root, "Dockerfile.vitehub.dockerignore"), "utf8")).toContain("**/node_modules")
    expect(await prepareFiles(plugin)).toEqual({ code: 0, out: "prepare: vercel.json and Dockerfile.vitehub are up to date.\n" })
    expect(plugin.vitehub.inspect()?.providerOutput?.map(entry => entry.path)).toEqual([join(root, "vercel.json"), join(root, "Dockerfile.vitehub")])

    const built: UserConfig & { nitro?: { plugins?: string[] } } = { root, nitro: vercel } as UserConfig
    await configure(built, "build", options)
    expect(readFileSync(join(root, ".vitehub/nitro/daemon/plugin.mjs"), "utf8")).toContain("startVercelDaemons(nitroApp, {")

    await file("server/daemons/feeds/poller.ts")
    await expect(configure({ root, nitro: vercel } as UserConfig, "build", options)).rejects.toMatchObject({ code: "DAEMON_VERCEL_CONFIG_STALE" })
  })

  it("warns and builds a preview deployment, which runs no Daemon", async () => {
    await file("server/daemons/reader.ts")
    vi.stubEnv("VERCEL_ENV", "preview")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await expect(configure({ root, nitro: vercel } as UserConfig, "build", { database: true })).resolves.toBeDefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Vercel runs Daemons only on production deployments"))
  })

  it("prepares no files for the node host", async () => {
    await file("server/daemons/reader.ts")
    const plugin = await configure({ root }, "serve")
    expect(await prepareFiles(plugin)).toEqual({ code: 0, out: "prepare: the node host needs no prepared files.\n" })
    expect(existsSync(join(root, "vercel.json"))).toBe(false)
    expect(plugin.vitehub.inspect()?.providerOutput).toEqual([])
  })
})
