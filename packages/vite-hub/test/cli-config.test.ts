import { execFile, spawnSync } from "node:child_process"
import { createServer } from "node:http"
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { afterEach, describe, expect, it, vi } from "vitest"
import { runViteHubCli } from "@vite-hub/cli"

import { loadViteHubCliConfig } from "../src/internal/cli-config.ts"
import { isAgentCliEnabled, isAgentEmulatorStandalone, loadConfigScanner, readAgentJournalPostgres, readAgentJournalStateUrl } from "../src/internal/runtime-feature-guard.ts"
import { operationRpcReply, operationRpcRequest } from "./support/operation-rpc.ts";
import { consoleTestKey } from "./support/console-signature.ts";

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createProject(config: "nuxt" | "vite") {
  const root = await mkdtemp(join(tmpdir(), "vitehub-cli-config-"))
  roots.push(root)
  await mkdir(root, { recursive: true })
  await writeFile(join(root, `${config}.config.ts`), "export default {}\n", "utf8")
  return root
}

describe("ViteHub CLI config loading", () => {
  it.each([
    { args: ["--help"] },
    { args: ["env", "--help"] },
  ])("keeps the diagnostic when a project plugin cannot import Vite ($args)", async ({ args }) => {
    const cwd = await createProject("vite")
    const plugin = join(cwd, "linked-plugin.mjs")
    await writeFile(plugin, "export default { name: 'linked-plugin', async config() { await import('vite') } }\n")
    await writeFile(join(cwd, "vite.config.ts"), "import plugin from './linked-plugin.mjs'\nexport default { plugins: [plugin] }\n")
    const stderr = vi.fn()

    await expect(runViteHubCli({ args, cwd, loadConfig: loadViteHubCliConfig, stderr: { write: stderr }, stdout: { write: vi.fn() } })).resolves.toBe(1)
    expect(stderr.mock.calls.flat().join("")).toContain("Cannot find package 'vite'")
  })

  it.each([
    "export default { vitehub: { agent: false } }\n",
    "export default { vitehub: { agent: { cli: false } } }\n",
    "import { vitehub } from 'vite-hub'\nexport default { plugins: [vitehub({ agent: false })] }\n",
    "import { vitehub } from 'vite-hub'\nexport default { plugins: [vitehub({ agent: { cli: false } })] }\n",
    "import { vitehub as hub } from 'vite-hub'\nexport default { plugins: [hub({ agent: false })] }\n",
    "import { vitehub as hub } from 'vite-hub'\nexport default { plugins: [hub({ agent: { cli: false } })] }\n",
  ])("honors an Agent CLI opt-out without evaluating config", async source => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), source, "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(false)
  })

  it("runs agent emulator without the project only for an explicit emulator, help, or no config", async () => {
    const empty = await mkdtemp(join(tmpdir(), "vitehub-emulator-guard-"))
    roots.push(empty)
    const vite = await createProject("vite")
    const nuxt = await createProject("nuxt")
    expect(isAgentEmulatorStandalone([], {}, empty)).toBe(true)
    expect(isAgentEmulatorStandalone([], {}, vite)).toBe(false)
    expect(isAgentEmulatorStandalone(["--json"], {}, nuxt)).toBe(false)
    expect(isAgentEmulatorStandalone(["--url", "http://localhost:3000"], {}, vite)).toBe(true)
    expect(isAgentEmulatorStandalone(["--url=http://localhost:3000"], {}, vite)).toBe(true)
    expect(isAgentEmulatorStandalone(["--help"], {}, vite)).toBe(true)
    expect(isAgentEmulatorStandalone([], { VITEHUB_EMULATE_URL: "http://localhost:4014" }, vite)).toBe(true)
  })

  it("keeps the Agent CLI enabled when the config scanner cannot load vite", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), "export default {}\n", "utf8")
    const missing = (name: string) => Object.assign(new Error(`Cannot find package '${name}' imported from /app/node_modules/vite-hub/dist/scan-module.js`), { code: "ERR_MODULE_NOT_FOUND" })
    await expect(loadConfigScanner(() => Promise.reject(missing("vite")))).resolves.toBeUndefined()
    await expect(loadConfigScanner(() => Promise.reject(missing("oxc")))).rejects.toThrow("'oxc'")
    await expect(isAgentCliEnabled(root, async () => undefined)).resolves.toBe(true)
  })

  it("handles nested Agent options and ignores comments or unrelated objects", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), `
      // agent: false
      const unrelated = { agent: false }
      export default { vitehub: { agent: { providers: { state: { driver: "memory" } }, cli: false } } }
    `, "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(false)
  })

  it("handles regular expression braces before the Agent CLI opt-out", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), `
      export default { vitehub: { pattern: /}/, agent: { cli: false } } }
    `, "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(false)
  })

  it("does not treat unrelated agent options in a plugin call as ViteHub config", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), `
      const plugin = (options: unknown) => options
      export default { plugins: [plugin({ agent: false })] }
    `, "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(true)
  })

  const state = "providers: { state: { driver: 'sqlite', url: 'file:.vitehub/agent-state.db' } }"
  const vite = (options: string, before = "") => `import { vitehub } from 'vite-hub'\n${before}export default { plugins: [vitehub({ ${options} })] }\n`
  it.each([
    ["vite.config.ts", vite(`host: 'node', agent: { ${state} }`), {}, "file:.vitehub/agent-state.db"],
    ["vite.config.ts", `import { defineConfig } from 'vite'\nimport { vitehub as hub } from 'vite-hub'\nexport default defineConfig({ plugins: [hub({ host: 'node', agent: { ${state} } })] })`, {}, "file:.vitehub/agent-state.db"],
    ["nuxt.config.ts", `export default defineNuxtConfig({ vitehub: { host: 'node', agent: { invocations: {}, providers: { state: { url: 'file:/srv/app/state.db' } } } } })\n`, {}, "file:/srv/app/state.db"],
    ["vite.config.ts", vite(`agent: { ${state} }`), {}, undefined],
    ["vite.config.ts", vite(`host: 'vercel', agent: { ${state} }`), {}, undefined],
    ["vite.config.ts", vite(`host: 'node', agent: { ${state} }`), { VITEHUB_HOST: "deno" }, undefined],
    ["vite.config.ts", vite(`host: 'node', dataDir: '/data', agent: { ${state} }`), {}, undefined],
    ["vite.config.ts", vite(`host: 'node', agent: { invocations: { databaseUrl: 'file:x.sqlite' }, ${state} }`), {}, undefined],
    ["vite.config.ts", vite(`host: 'node', agent: { invocations: 'database', ${state} }`), {}, undefined],
    ["vite.config.ts", vite(`host: 'node', agent: { providers: { state: { url: process.env.STATE_URL } } }`), {}, undefined],
    ["vite.config.ts", vite(`host: 'node', agent: { ...agent, ${state} }`, "const agent = {}\n"), {}, undefined],
    ["vite.config.ts", vite(`host: 'node', agent: { providers: { state: { url: 'libsql://db.example.com' } } }`), {}, undefined],
    ["vite.config.ts", vite(`host: 'node', agent: { ${state} }`, "const other = vitehub(options)\n"), {}, undefined],
    ["vite.config.ts", `import { vitehub } from 'vite-hub'\nconst unused = vitehub({ host: 'node', agent: { ${state} } })\nexport default { plugins: [] }`, {}, undefined],
    ["nuxt.config.ts", `export default defineNuxtConfig({ modules: [['vite-hub/nuxt', { host: 'node', agent: { providers: { state: { url: 'file:prod/state.db' } } } }]], vitehub: { host: 'node', agent: { providers: { state: { url: 'file:dev/state.db' } } } } })\n`, {}, undefined],
    ["nuxt.config.ts", `const moduleName = 'vite-hub/nuxt'\nexport default defineNuxtConfig({ modules: [[moduleName, { agent: { providers: { state: { url: 'file:prod/state.db' } } } }]], vitehub: { host: 'node', agent: { ${state} } } })`, {}, undefined],
    ["nuxt.config.ts", `export default defineNuxtConfig({ nitro: { preset: 'deno-server' }, vitehub: { agent: { ${state} } } })`, {}, undefined],
    ["nuxt.config.ts", `export default defineNuxtConfig({ vitehub: { host: 'node', agent: { ${state} } }, ...shared })\n`, {}, undefined],
  ])("reads the file: Agent State URL of %s for the Invocation journal: %#", async (file, source, env, expected) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, file), source, "utf8")
    await expect(readAgentJournalStateUrl(root, env)).resolves.toBe(expected)
  })

  const postgresDatabase = (options: string) => `import { defineDatabase } from '@vite-hub/database'\nexport default defineDatabase({ dialect: 'postgresql', ${options}schema: {} })\n`
  const envUrl = "connection: { url: process.env.DATABASE_URL }, "
  it.each([
    [vite("host: 'node', agent: {}, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, { url: "postgres://db/app" }],
    [vite("agent: {}, database: {}"), postgresDatabase(`driver: 'node-postgres', ${envUrl}`), { DATABASE_URL: " postgres://db/app " }, { driver: "node-postgres", url: "postgres://db/app" }],
    [vite("host: 'node', agent: { invocations: true }, database: true"), postgresDatabase(""), { PGHOST: "db" }, {}],
    [vite("host: 'node', agent: {}, database: true"), postgresDatabase(envUrl), {}, undefined],
    [vite("host: 'node', agent: {}, database: true"), postgresDatabase(`driver: 'pglite', ${envUrl}`), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'node', agent: {}, database: true"), "import { defineDatabase } from '@vite-hub/database'\nexport default defineDatabase({ schema: {} })\n", { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'vercel', agent: {}, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("agent: {}, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app", VERCEL: "1" }, undefined],
    [vite("host: 'node', agent: { invocations: { store: 'journal' } }, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'node', agent: { invocations: { databaseUrl: 'file:x.sqlite' } }, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'node', agent: false, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'node', agent: {}"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, { url: "postgres://db/app" }],
    [vite("host: 'node', agent: {}, database: false"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'node', dataDir: '.data', agent: true, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'node', agent: true, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app", VITEHUB_HOST_SOURCE: "cli", VITEHUB_HOST: "cloudflare-module" }, undefined],
    [vite("host: 'vercel', agent: true, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app", VITEHUB_HOST_SOURCE: "cli", VITEHUB_HOST: "node-server" }, { url: "postgres://db/app" }],
    [vite("host: 'node', agent: { ...options }, database: true"), postgresDatabase(envUrl), { DATABASE_URL: "postgres://db/app" }, undefined],
    [vite("host: 'node', agent: true, database: true"), postgresDatabase("connection: { url: new URL(process.env.DATABASE_URL).href }, "), { PGHOST: "db", DATABASE_URL: "postgres://other/app" }, undefined],
  ])("finds the Postgres default Database of the default journal: %#", async (config, definition, env, expected) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), config, "utf8")
    await mkdir(join(root, "server/databases/default"), { recursive: true })
    await writeFile(join(root, "server/databases/default/index.ts"), definition, "utf8")
    await expect(readAgentJournalPostgres(root, env)).resolves.toEqual(expected)
  })

  it.each([
    ["'node-server'", { url: "postgres://db/app" }],
    ["'cloudflare-module'", undefined],
    ["process.env.APP_PRESET", undefined],
  ])("uses the Nuxt Nitro preset to select the Postgres journal: %s", async (preset, expected) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "nuxt.config.ts"), `export default defineNuxtConfig({ nitro: { preset: ${preset} }, vitehub: { agent: true, database: true } })`)
    await mkdir(join(root, "server/databases/default"), { recursive: true })
    await writeFile(join(root, "server/databases/default/index.ts"), postgresDatabase(envUrl))
    await expect(readAgentJournalPostgres(root, { DATABASE_URL: "postgres://db/app" })).resolves.toEqual(expected)
  })

  it.each(["'backend'", "process.env.APP_SERVER_DIR"])("does not read a stale Postgres journal with Nuxt serverDir %s", async (serverDir) => {
    const root = await createProject("nuxt")
    await writeFile(join(root, "nuxt.config.ts"), `export default defineNuxtConfig({ serverDir: ${serverDir}, vitehub: { agent: true, database: true } })`)
    await mkdir(join(root, "server/databases"), { recursive: true })
    await writeFile(join(root, "server/databases/default.ts"), postgresDatabase("connection: { url: 'postgres://old/app' }, "))
    await mkdir(join(root, "backend/databases"), { recursive: true })
    await writeFile(join(root, "backend/databases/default.ts"), postgresDatabase("connection: { url: 'postgres://live/app' }, "))
    await expect(readAgentJournalPostgres(root, {})).resolves.toBeUndefined()
  })

  it("does not infer the Nuxt Postgres journal when local layers can change discovery", async () => {
    const root = await createProject("nuxt")
    await writeFile(join(root, "nuxt.config.ts"), "export default defineNuxtConfig({ vitehub: { agent: true, database: true } })")
    await mkdir(join(root, "server/databases"), { recursive: true })
    await writeFile(join(root, "server/databases/default.ts"), postgresDatabase(envUrl))
    await mkdir(join(root, "layers/shared"), { recursive: true })
    await writeFile(join(root, "layers/shared/nuxt.config.ts"), "export default defineNuxtConfig({ serverDir: 'backend' })")
    await expect(readAgentJournalPostgres(root, { DATABASE_URL: "postgres://db/app" })).resolves.toBeUndefined()
  })

  it("finds the Postgres journal for Agents enabled by Definition discovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), vite("host: 'node', database: true"))
    await mkdir(join(root, "server/databases/default"), { recursive: true })
    await writeFile(join(root, "server/databases/default/index.ts"), postgresDatabase(envUrl))
    const env = { DATABASE_URL: "postgres://db/app" }
    await expect(readAgentJournalPostgres(root, env)).resolves.toBeUndefined()
    await mkdir(join(root, "server/agents"))
    await writeFile(join(root, "server/agents/support.ts"), "export default {}")
    await expect(readAgentJournalPostgres(root, env)).resolves.toEqual({ url: "postgres://db/app" })
  })

  it("does not treat an unrelated local vitehub function as the ViteHub plugin", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), `
      const vitehub = (options: unknown) => options
      export default { plugins: [vitehub({ agent: false })] }
    `, "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(true)
  })

  it("recognizes a ViteHub import with comments around the module clause", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), `
      import { vitehub } /* gap */ from /* gap */ "vite-hub"
      export default { plugins: [vitehub({ agent: { cli: false } })] }
    `, "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(false)
  })

  it("ignores import-like text in comments and strings when finding the ViteHub binding", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), `
      // import { vitehub } from "vite-hub"
      const text = 'import { vitehub } from "vite-hub"'
      const vitehub = (options: unknown) => options
      export default { plugins: [vitehub({ agent: false })] }
    `, "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(true)
  })

  it("uses the effective Nuxt config owner for the opt-out guard", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-guard-"))
    roots.push(root)
    await writeFile(join(root, "vite.config.ts"), "export default { vitehub: { agent: false } }\n", "utf8")
    await writeFile(join(root, "nuxt.config.ts"), "export default { vitehub: { agent: {} } }\n", "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(true)
    await writeFile(join(root, "nuxt.config.ts"), "export default { vitehub: { agent: { cli: false } } }\n", "utf8")
    await expect(isAgentCliEnabled(root)).resolves.toBe(false)
  })

  it("loads Nuxt Vite options when Nuxt is the project config owner", async () => {
    const root = await createProject("nuxt")
    const close = vi.fn()
    const loadNuxt = vi.fn(async () => ({
      close,
      options: {
        rootDir: root,
        vite: { plugins: [{ name: "nuxt-vitehub" }] },
      },
    }))
    const resolveViteConfig = vi.fn(async config => ({
      plugins: config.plugins || [],
      root: String(config.root),
    }))

    await expect(loadViteHubCliConfig(root, "serve", undefined, { loadNuxt, resolveViteConfig })).resolves.toEqual({
      inputs: [],
      plugins: [{ name: "nuxt-vitehub" }],
      root,
      vitehubConfigResolved: true,
    })
    expect(resolveViteConfig).toHaveBeenCalledWith(expect.objectContaining({
      configFile: false,
      root,
      vitehubCliDiscovery: true,
    }), "serve", "development")
    expect(loadNuxt).toHaveBeenCalledWith({
      cwd: root,
      dev: true,
      envName: "development",
      overrides: { devtools: { enabled: false }, vitehubCliDiscovery: true },
      ready: true,
    })
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([
    ["serve", "node"],
    ["build", "cloudflare"],
  ] as const)("resolves Nuxt's $development overrides like the dev server for %s", async (command, host) => {
    const root = await createProject("nuxt")
    await writeFile(join(root, "nuxt.config.ts"), "export default { vitehub: { host: 'cloudflare' }, $development: { vitehub: { host: 'node' } } }\n", "utf8")
    const previous = process.env.NODE_ENV
    delete process.env.NODE_ENV
    try {
      const { loadNuxtConfig } = await import("nuxt/kit")
      let vitehub: unknown
      const loadNuxt = vi.fn(async (options: Parameters<typeof loadNuxtConfig>[0]) => {
        const config = await loadNuxtConfig(options)
        vitehub = Reflect.get(config, "vitehub")
        return { options: { rootDir: root, vite: {} } }
      })
      const resolveViteConfig = vi.fn(async () => ({ plugins: [], root }))
      await loadViteHubCliConfig(root, command, undefined, { loadNuxt, resolveViteConfig })
      expect(vitehub).toEqual({ host })
    }
    finally {
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    }
  })

  it.each([
    { feature: "sync", vite: {}, directory: "." },
    { feature: "sync", vite: { root: "client" }, directory: "client" },
    { feature: "history", vite: { root: "client", envDir: "../config" }, directory: "config" },
    { feature: "sync", vite: { envDir: false as const }, directory: undefined },
  ])("loads Nuxt's stage config and env before contributing the URL ($directory, $feature)", async ({ feature, vite, directory }) => {
    const root = await createProject("nuxt")
    await writeFile(join(root, ".env.production"), "VITEHUB_TEST_NUXT_PUBLIC_URL=https://wrong.example.com\n")
    if (directory !== undefined) {
      await mkdir(join(root, directory), { recursive: true })
      await writeFile(join(root, directory, ".env.production"), "VITEHUB_TEST_NUXT_PUBLIC_URL=https://production.example.com\n")
    }
    const previous = process.env.VITEHUB_TEST_NUXT_PUBLIC_URL
    for (const override of [undefined, "https://override.example.com"]) {
      const close = vi.fn()
      const loadNuxt = vi.fn(async (options: { envName?: string }) => ({
        close,
        options: { vite: { plugins: [{
          name: "stage-contributor",
          vitehub: { cli: {
            publicUrl: options.envName === "production" ? process.env.VITEHUB_TEST_NUXT_PUBLIC_URL : "https://development.example.com",
            namespaces: [{ name: "channels", features: [{ name: feature, run: (_args: string[], context: { publicUrl?: string }) => {
              expect(context.publicUrl).toBe(override ?? (directory === undefined ? undefined : "https://production.example.com"))
              return 0
            } }] }],
          } },
        }] } },
      }))
      const loadNuxtConfig = vi.fn(async () => ({ rootDir: root, vite }))
      const resolveViteConfig = vi.fn(async config => ({ plugins: config.plugins || [], root: String(config.root) }))
      expect(await runViteHubCli({
        args: ["channels", feature, "--stage", "production"],
        cwd: root,
        env: { ...process.env, VITEHUB_TEST_NUXT_PUBLIC_URL: override },
        loadConfig: (directory, command, mode) => loadViteHubCliConfig(directory, command, mode, { loadNuxt, loadNuxtConfig, resolveViteConfig }),
        stderr: { write: () => true },
        stdout: { write: () => true },
      })).toBe(0)
      expect(loadNuxt).toHaveBeenCalledWith(expect.objectContaining({
        envName: "production",
        overrides: { devtools: { enabled: false }, vite: { mode: "production" }, vitehubCliDiscovery: true },
      }))
      expect(resolveViteConfig).toHaveBeenCalledWith(expect.anything(), "serve", "production")
      expect(close).toHaveBeenCalledOnce()
      expect(process.env.VITEHUB_TEST_NUXT_PUBLIC_URL).toBe(previous)
    }
  })

  it("resolves Nuxt's configured Vite root for CLI discovery", async () => {
    const root = await createProject("nuxt")
    const close = vi.fn()
    const loadNuxt = vi.fn(async () => ({
      close,
      options: {
        rootDir: root,
        vite: { root: "app", plugins: [{ name: "nuxt-vitehub" }] },
      },
    }))
    const resolveViteConfig = vi.fn(async config => ({
      plugins: config.plugins || [],
      root: String(config.root),
    }))

    await expect(loadViteHubCliConfig(root, "serve", undefined, { loadNuxt, resolveViteConfig })).resolves.toEqual({
      inputs: [],
      plugins: [{ name: "nuxt-vitehub" }],
      root: join(root, "app"),
      vitehubConfigResolved: true,
    })
    expect(resolveViteConfig).toHaveBeenCalledWith(expect.objectContaining({
      configFile: false,
      root: join(root, "app"),
      vitehubCliDiscovery: true,
    }), "serve", "development")
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([undefined, "production"])("keeps explicit Vite config ownership in mode %s", async (mode) => {
    const root = await createProject("vite")
    const loadNuxt = vi.fn()
    const resolveViteConfig = vi.fn(async config => ({ plugins: [], root: String(config.root) }))

    await expect(loadViteHubCliConfig(root, "serve", mode, { loadNuxt, resolveViteConfig })).resolves.toEqual({
      inputs: [],
      plugins: [],
      root,
      vitehubConfigResolved: true,
    })

    expect(loadNuxt).not.toHaveBeenCalled()
    expect(resolveViteConfig).toHaveBeenCalledWith({ root, vitehubCliDiscovery: true }, "serve", mode ?? "development")
  })

  it("keeps the root selected by Vite's config environment for CLI discovery", async () => {
    const root = await createProject("vite")
    await writeFile(join(root, "vite.config.ts"), 'export default { root: process.env.NODE_ENV === "development" ? "web" : "wrong" }\n', "utf8")
    await mkdir(join(root, "web"))

    vi.stubEnv("NODE_ENV", undefined)
    try {
      const config = await loadViteHubCliConfig(root, "serve")
      expect(config.root).toBe(join(root, "web"))
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("uses Nuxt ownership when a Nuxt app also has a Vite config", async () => {
    const root = await createProject("vite")
    await writeFile(join(root, "nuxt.config.ts"), "export default {}\n", "utf8")
    const close = vi.fn()
    const loadNuxt = vi.fn(async () => ({
      close,
      options: {
        rootDir: root,
        vite: { plugins: [{ name: "nuxt-vitehub" }] },
      },
    }))
    const loadNuxtViteConfig = vi.fn()
    const resolveViteConfig = vi.fn(async config => ({ plugins: [], root: String(config.root) }))

    await runViteHubCli({
      args: ["--help"],
      cwd: root,
      loadConfig: (directory, command, mode) => loadViteHubCliConfig(directory, command, mode, { loadNuxt, resolveViteConfig }),
      loadNuxtViteConfig,
      stdout: { write: () => true },
    })

    expect(loadNuxt).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(loadNuxtViteConfig).not.toHaveBeenCalled()
  })
  it.each(["option", "environment variable"])("requires the Telegram token in env check with simulation enabled by %s", async source => {
    const tmp = resolve(import.meta.dirname, "../.vitest-tmp");
    await mkdir(tmp, { recursive: true });
    const root = await mkdtemp(join(tmp, "cli-channel-env-"));
    roots.push(root);
    await mkdir(join(root, "server/agents"), { recursive: true });
    await writeFile(join(root, "server/agents/chat.ts"), `
import { defineAgent } from "vite-hub/agent"
import { telegram } from "vite-hub/channels/adapters"
export default defineAgent({ driver: { model: "openai/gpt-5.1-mini" }, channels: { telegram: telegram({ mode: "webhook" }) } })
`);
    await writeFile(join(root, "vite.config.ts"), `
import { vitehub } from "vite-hub"
export default { plugins: [vitehub({ agent: { channels: { simulate: ${source === "option"} } } })] }
`);

    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VITEHUB_CHANNELS", source === "option" ? undefined : "simulate");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", undefined);
    vi.stubEnv("VITEHUB_TELEGRAM_BOT_TOKEN", undefined);
    let stdout = "";
    let stderr = "";
    try {
      const code = await runViteHubCli({
        args: ["env", "check", "--stage", "production", "--json"],
        cwd: root,
        loadConfig: loadViteHubCliConfig,
        stdout: { write: chunk => { stdout += chunk; return true } },
        stderr: { write: chunk => { stderr += chunk; return true } },
      });
      expect(code, stderr).toBe(1);
    }
    finally {
      vi.unstubAllEnvs();
    }
    expect(JSON.parse(stdout)).toMatchObject({
      ok: false,
      stage: "production",
      entries: expect.arrayContaining([expect.objectContaining({ path: "env.server.telegram.botToken", required: true, status: "missing" })]),
    });
  });
})

describe("shipped ViteHub CLI production discovery", () => {
  const execFileAsync = promisify(execFile);
  const bin = resolve(import.meta.dirname, "../dist/bin.js");

  it.each([false, true])("infers content through the public entrypoint (throwing config: %s)", async throwingConfig => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-content-infer-"));
    roots.push(root);
    await mkdir(join(root, "posts"));
    await writeFile(join(root, "posts/guide.md"), "---\ntitle: Getting started\n---\nBody\n");
    if (throwingConfig) await writeFile(join(root, "vite.config.ts"), "throw new Error('project config must not load')\n");
    const output = join(root, "output.json");
    const file = await open(output, "w");
    try {
      const { error, status } = spawnSync(process.execPath, [bin, "content", "infer", "posts/**/*.md", "--json"], { cwd: root, stdio: ["ignore", file.fd, "inherit"], timeout: 5000 });
      if (error) throw error;
      expect(status).toBe(0);
    }
    finally {
      await file.close();
    }
    expect(JSON.parse(await readFile(output, "utf8"))).toMatchObject({ files: 1, titleField: "title", fields: [{ name: "title", required: true, type: "string" }] });
  });

  it.each([false, true])("checks a content-only folder through the public entrypoint (throwing config: %s)", async throwingConfig => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-content-only-"));
    roots.push(root);
    await mkdir(join(root, "content"));
    await writeFile(join(root, "content/guide.md"), "---\ntitle: Getting started\ndescription: This description contains enough detail to meet the minimum length for search results.\n---\nSee [setup](/setup).\n");
    await writeFile(join(root, "content/setup.md"), "---\ntitle: Project setup\ndescription: This setup description contains enough detail to meet the minimum length for search results.\n---\nBody\n");
    if (throwingConfig) await writeFile(join(root, "vite.config.ts"), "throw new Error('project config must not load')\n");
    const { stdout } = await execFileAsync(process.execPath, [bin, "content", "check", "--dir", "content", "--json"], { cwd: root });
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, errors: 0, warnings: 0, sources: [{ source: "default", pages: 2 }] });

    if (!throwingConfig) {
      const result = await execFileAsync(process.execPath, [bin, "content", "check", "--json"], { cwd: root }).catch((error: { code: number, stderr: string }) => error);
      expect(result).toMatchObject({ code: 1, stderr: expect.stringContaining("Unknown ViteHub CLI namespace: content") });
      await writeFile(join(root, "content/guide.md"), "[Broken link](/guide/missing)\n");
      const failed = await execFileAsync(process.execPath, [bin, "content", "check", "--dir", "content", "--json"], { cwd: root }).catch((error: { code: number, stdout: string }) => error);
      expect(failed).toMatchObject({ code: 1 });
      expect(JSON.parse(failed.stdout)).toMatchObject({ ok: false, errors: 1, findings: expect.arrayContaining([expect.objectContaining({ code: "CONTENT_R0062" })]) });
    }
  });

  it("inspects build-only Vite output through the framework entrypoint", async () => {
    const root = await createProject("vite");
    await writeFile(
      join(root, "vite.config.ts"),
      `
export default ({ command, mode }) => ({
  plugins: command === "build" && mode === "production" ? [{
    apply: "build",
    name: "production-output",
    vitehub: { inspect: { providerOutput: [{ owner: "test", path: ${JSON.stringify(join(root, ".vitehub/production.json"))} }] } },
  }] : [],
})
`,
    );
    const { stdout } = await execFileAsync(
      process.execPath,
      [bin, "inspect", "output", "--json"],
      { cwd: root },
    );
    expect(JSON.parse(stdout).providerOutput).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ owner: "test", path: ".vitehub/production.json" }),
      ]),
    );
  });

  it("keeps Nitro config logs out of JSON output", async () => {
    const tmp = resolve(import.meta.dirname, "../.vitest-tmp");
    await mkdir(tmp, { recursive: true });
    const root = await mkdtemp(join(tmp, "cli-json-nitro-"));
    roots.push(root);
    await writeFile(join(root, "index.html"), "<!doctype html><html><body></body></html>\n");
    await writeFile(
      join(root, "vite.config.ts"),
      `
import { hubBlob } from "@vite-hub/blob/vite"
import { hubEnv } from "@vite-hub/env/vite"
import { nitro } from "nitro/vite"
export default { plugins: [hubBlob({ driver: "fs" }), hubEnv({ server: {} }), nitro()] }
`,
    );
    const run = (args: string[]) => execFileAsync(
      process.execPath,
      [bin, ...args],
      { cwd: root, env: { ...process.env, CONSOLA_LEVEL: "3" } },
    ).then(
      result => ({ code: 0, ...result }),
      (error: { code: number, stderr: string, stdout: string }) => error,
    );

    const blob = await run(["blob", "list", "--json", "--url", "http://127.0.0.1:1"]);
    expect(blob).toMatchObject({ code: 1, stderr: expect.stringContaining("as renderer template") });
    expect(JSON.parse(blob.stdout)).toEqual({
      error: expect.objectContaining({ message: expect.stringContaining("http://127.0.0.1:1 failed") }),
    });

    const env = await run(["env", "check", "--json"]);
    expect(env).toMatchObject({ code: 0, stderr: expect.stringContaining("as renderer template") });
    expect(env.stdout).toBe(`${JSON.stringify({ entries: [], ok: true, stage: "development" }, null, 2)}\n`);
  }, 60_000);

  it("closes the Nitro dev runner after config discovery", async () => {
    const tmp = resolve(import.meta.dirname, "../.vitest-tmp");
    await mkdir(tmp, { recursive: true });
    const root = await mkdtemp(join(tmp, "cli-nitro-close-"));
    roots.push(root);
    await writeFile(join(root, "vite.config.ts"), `import { nitro } from "nitro/vite"\nexport default { plugins: [nitro()] }\n`);
    await writeFile(join(root, "discover.mts"), [
      `import { loadViteHubCliConfig } from ${JSON.stringify(resolve(import.meta.dirname, "../src/internal/cli-config.ts"))}`,
      `await loadViteHubCliConfig(process.cwd(), "serve")`,
      `console.log("discovered")`,
    ].join("\n"));

    const { stdout } = await execFileAsync(process.execPath, ["discover.mts"], { cwd: root, timeout: 30_000 });
    expect(stdout).toContain("discovered");
  }, 60_000);

  it("cancels an Agent Invocation through a deployed Console without loading the project config", async () => {
    const root = await createProject("vite");
    await writeFile(join(root, "vite.config.ts"), "throw new Error('project config loaded')\n");
    const calls: unknown[] = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      request.on("end", () => {
        calls.push({ authorization: request.headers.authorization, body: operationRpcRequest(`http://localhost${request.url}`, body), signature: request.headers["x-vitehub-signature"], url: request.url });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(operationRpcReply(`http://localhost${request.url}`, { ok: true, value: { id: "ainv_1", outcome: "requested", status: "running" } })));
      });
    });
    await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP address.");
      const ci = await consoleTestKey("CI");
      const { stdout } = await execFileAsync(
        process.execPath,
        [bin, "agent", "invocations", "cancel", "ainv_1", "--url", `http://127.0.0.1:${address.port}`],
        { cwd: root, env: { ...process.env, VITEHUB_CONSOLE_AUTHORIZATION: "Bearer cli-test", [`VITEHUB_CONSOLE_PRIVATE_KEY_${ci.key.name}`]: ci.key.privateKey } },
      );
      expect(stdout).toBe("ainv_1 cancel requested\n");
      expect(calls).toEqual([{
        authorization: undefined,
        signature: expect.stringContaining("key=CI"),
        body: { input: { id: "ainv_1" }, operation: "invocations.cancel" },
        url: "/_vitehub/rpc/invocations.cancel",
      }]);
    }
    finally {
      await new Promise(resolveClose => server.close(resolveClose));
    }
  });

  it("inspects production-only Nuxt output through the framework entrypoint", async () => {
    const root = await createProject("nuxt");
    await mkdir(join(root, "node_modules"));
    await symlink(
      resolve(import.meta.dirname, "../../cli/node_modules/nuxt"),
      join(root, "node_modules/nuxt"),
      "dir",
    );
    await writeFile(join(root, "package.json"), "{}\n");
    await writeFile(
      join(root, "nuxt.config.ts"),
      `export default { modules: ["./production-module.ts"] }`,
    );
    await writeFile(
      join(root, "production-module.ts"),
      `
export default function (_options, nuxt) {
  if (nuxt.options.vitehubCliDiscovery !== true) throw new Error("Missing CLI discovery marker")
  if (nuxt.options.devtools.enabled) throw new Error("CLI discovery enabled DevTools")
  if (nuxt.options.dev) return
  nuxt.options.vite.plugins ||= []
  nuxt.options.vite.plugins.push({
    apply: "build",
    name: "production-output",
    vitehub: { inspect: { providerOutput: [{ owner: "test", path: ${JSON.stringify(join(root, ".vitehub/nuxt-production.json"))} }] } },
  })
}
`,
    );
    const { stdout } = await execFileAsync(
      process.execPath,
      [bin, "inspect", "output", "--json"],
      { cwd: root },
    );
    expect(JSON.parse(stdout).providerOutput).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ owner: "test", path: ".vitehub/nuxt-production.json" }),
      ]),
    );
  }, 30_000);
});
