import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { cp, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { parse as parseModule } from "@babel/parser"
import { locateViteHubConfig } from "@vite-hub/internal/config-edit"
import { featureConfigKeys, featureIds, featureSupport } from "@vite-hub/internal/features"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"

import { createProject, fakePackageManager, pnpmManifest, runSetup, viteConfig } from "./setup-helpers.ts"

import type { ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { SetupAddPlan, SetupError, SetupMissing, SetupStatus } from "../src/setup/index.ts"
import type { SetupStack } from "../src/setup/stack.ts"

const docsHosts = fileURLToPath(new URL("../../../fixtures/docs-hosts/", import.meta.url))
const viteHubPackage = fileURLToPath(new URL("../../vite-hub", import.meta.url))
const execFileAsync = promisify(execFile)

async function linkViteHub(root: string, feature: "queue" | "realtime") {
  const modules = join(root, "node_modules")
  await mkdir(join(modules, "@vite-hub"), { recursive: true })
  await symlink(viteHubPackage, join(modules, "vite-hub"), "dir")
  await symlink(join(viteHubPackage, "node_modules", "@vite-hub", feature), join(modules, "@vite-hub", feature), "dir")
}

async function inspectDefinitions(root: string, kind: "queue" | "realtime") {
  const { stdout } = await execFileAsync(process.execPath, [join(viteHubPackage, "dist/bin.js"), "inspect", "definitions", "--kind", kind, "--json"], { cwd: root, timeout: 20_000 })
  return JSON.parse(stdout)
}

const contentStarter = `import { defineContent } from "vite-hub/content"
import { documents } from "vite-hub/content/collections"
import { z } from "zod"

export default defineContent({
  collections: {
    posts: documents({
      path: "posts/**/*.md",
      fields: {
        title: z.string(),
        date: z.coerce.date(),
      },
    }),
  },
})
`

async function copyFixture(name: string): Promise<string> {
  const root = await createProject()
  await cp(join(docsHosts, name), root, { recursive: true })
  return root
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  return Object.fromEntries(await Promise.all(files.map(async file => [relative(root, file), await readFile(file, "utf8")] as const)))
}

type AddResult = SetupAddPlan & { error?: SetupError, missing?: SetupMissing[], rerun?: string, snippet?: string }

function add(args: string[], root: string, spawn?: ViteHubCliSpawn) {
  return runSetup<AddResult>(["add", ...args, "--json"], root, {}, { spawn })
}

const fixtures: ReadonlyArray<readonly [string, ViteHubHost, string]> = [
  ["cloudflare", "cloudflare", "vite.config.ts"],
  ["vercel", "vercel", "vite.config.ts"],
  ["netlify", "netlify", "vite.config.ts"],
  ["deno", "deno", "vite.config.ts"],
  ["node-self-hosted", "node", "vite.config.ts"],
  ["installation", "node", "nuxt.config.ts"],
]

describe("vitehub add", () => {
  it.each(["--yes=false", "--dry-run=false", "--no-install=true", "--help=false", "--json=false"])("rejects %s without changing an app", async (flag) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    const before = await snapshot(root)
    const manager = fakePackageManager(root)
    const result = await add(["kv", flag], root, manager.spawn)
    expect(result.exitCode).toBe(1)
    expect(result.json).toMatchObject({ schemaVersion: 1, error: { code: "CLI_R0003", message: expect.stringContaining(flag) } })
    expect(manager.calls).toEqual([])
    expect(await snapshot(root)).toEqual(before)
  })

  it("accepts an inline option and a bare confirmation", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "vercel" }') })
    const result = await add(["kv", "--option=kv.driver=upstash", "--no-install", "-y"], root)
    expect(result.json.status).toBe("applied")
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("upstash")
  })

  it.each([
    ['{ host: "netlify", agent: true }', ["observability", "--option", "observability.service=api"]],
    ['{ host: "netlify" }', ["agent", "observability", "--option", "observability.service=api"]],
    ['{ host: "netlify", observability: { service: "api" } }', ["agent"]],
    ['{ host: "node", agent: { runtime: "deno" } }', ["observability", "--option", "observability.service=api"]],
    ['{ host: "node" }', ["agent", "observability", "--option", "agent.runtime=deno", "--option", "observability.service=api"]],
  ] as const)("rejects Observability with non-Nitro Agents before installing or writing (%s)", async (options, args) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options) })
    const before = await snapshot(root)
    let spawned = false
    const result = await add([...args, "--yes"], root, async () => {
      spawned = true
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.json.error?.why).toContain("Nitro-hosted Agents")
    expect(spawned).toBe(false)
    expect(await snapshot(root)).toEqual(before)
  })

  it.each(['{ host: "netlify", agent: false }', '{ host: "node", agent: true }'])("accepts compatible Observability and Agent configuration (%s)", async (options) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options) })
    const result = await add(["observability", "--option", "observability.service=api", "--dry-run"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toContain("evlog")
    expect(result.json.install.packages).not.toContain("posthog-node")
  })

  it("adds Observability without a service and installs the Agent package only with one", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    const plain = await add(["observability", "--dry-run"], root)
    expect(plain.exitCode, plain.stdout).toBe(0)
    expect(plain.json.install.packages).toContain("evlog")
    expect(plain.json.install.packages).not.toContain("@vite-hub/agent")
    const telemetry = await add(["observability", "--option", "observability.service=api", "--dry-run"], root)
    expect(telemetry.json.install.packages).toContain("@vite-hub/agent")
  })

  it.each([
    ["vercel", "@vercel/sandbox", "@cloudflare/sandbox"],
    ["cloudflare", "@cloudflare/sandbox", "@vercel/sandbox"],
  ] as const)("installs the %s Sandbox SDK with Sandbox Tasks", async (host, sdk, other) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "${host}" }`) })
    const result = await add(["sandbox", "--dry-run"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toContain(sdk)
    expect(result.json.install.packages).not.toContain(other)
  })

  it.each([
    ["queue", ["@vite-hub/queue", "@vercel/queue", "@vercel/functions"]],
    ["workflow", ["@vite-hub/workflow", "@vercel/functions"]],
  ] as const)("installs the Vercel provider SDKs with %s on Vercel", async (feature, packages) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "vercel" }') })
    const result = await add([feature, "--dry-run"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toEqual(packages)
  })

  it.each([
    ["", [], ["@vite-hub/rate-limit", "@vite-hub/kv", "@upstash/redis"]],
    [', kv: { driver: "redis" }', [], ["@vite-hub/rate-limit", "@vite-hub/kv"]],
    [', kv: { stores: { default: { driver: "redis" } } }', [], ["@vite-hub/rate-limit", "@vite-hub/kv"]],
    ["", ["--option", "rateLimit.driver=memory"], ["@vite-hub/rate-limit"]],
  ] as const)("plans the Rate Limit packages on Vercel with %s and %j", async (kv, options, packages) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel"${kv} }`) })
    const result = await add(["rateLimit", ...options, "--dry-run"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toEqual(packages)
  })

  it("requires KV for shared Vercel Rate Limit but not for memory", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "vercel", kv: false }') })

    const refused = await add(["rateLimit", "--dry-run"], root)
    expect(refused.exitCode, refused.stdout).toBe(2)
    expect(refused.json.error?.code).toBe("SETUP_INPUT_NEEDED")

    const shared = await add(["rateLimit", "kv", "--dry-run"], root)
    expect(shared.exitCode, shared.stdout).toBe(0)
    expect(shared.json.install.packages).toEqual(["@vite-hub/rate-limit", "@vite-hub/kv", "@upstash/redis"])

    const local = await add(["rateLimit", "--option", "rateLimit.driver=memory", "--dry-run"], root)
    expect(local.exitCode, local.stdout).toBe(0)
    expect(local.json.install.packages).toEqual(["@vite-hub/rate-limit"])
  })

  it("writes Sandbox Task provider options to the framework config", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "cloudflare" }') })
    const result = await add(["sandbox", "--option", "sandbox.tasks.driver=cloudflare", "--option", "sandbox.tasks.keepAlive=true", "--option", "sandbox.tasks.migrationTag=v2", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && config.site.keys.sandbox).toMatchObject({ value: { tasks: { driver: "cloudflare", keepAlive: true, migrationTag: "v2" } } })
  })

  it("enables Sandbox Tasks as sandbox.tasks", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    const result = await add(["sandbox", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && config.site.keys.sandbox).toMatchObject({ value: { tasks: true } })
  })

  it("keeps sandbox.driver when it enables Sandbox Tasks", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node", sandbox: { driver: "container" } }') })
    const result = await add(["sandbox", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && config.site.keys.sandbox).toMatchObject({ value: { driver: "container", tasks: true } })
  })

  it("enables Server Env and installs PostHog when selected", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node", env: false }') })
    const args = ["observability", "--option", "observability.service=api", "--option", "observability.posthog.apiKey=key", "--no-install", "--yes"]
    const result = await add(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.features).toContain("env")
    expect(result.json.install.packages).toContain("posthog-node")
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && config.site.keys.env).toMatchObject({ value: {} })
    expect((await add(args, root)).json.status).toBe("unchanged")
  })

  it.each(['{ host: "node" }', '{ host: "node", workspace: false }'])("enables Workspace for the Realtime starter (%s)", async (options) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options) })
    const args = ["realtime", "--option", "realtime.driver=memory", "--name", "docs", "--no-install", "--yes"]
    const result = await add(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.features).toContain("workspace")
    expect(result.json.install.packages).toContain("@vite-hub/workspace")
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && config.site.keys.workspace).toMatchObject({ value: true })
    expect((await add(args, root)).json.status).toBe("unchanged")
  })

  it.each([
    ["console", []],
    ["observability", ["--option", "observability.service=api", "--option", "observability.papercuts=true"]],
  ] as const)("preserves disabled Comments and Database when %s requires only Console", async (feature, options) => {
    for (const comments of [undefined, false]) {
      const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "deno", ${comments === false ? "comments: false," : ""} database: false }`) })
      const result = await add([feature, ...options, "--option", "console.auth=false", "--no-install", "--yes"], root)
      expect(result.exitCode, result.stdout).toBe(0)
      expect(result.json.install.packages).not.toContain("@vite-hub/comments")
      expect(result.json.install.packages).not.toContain("@vite-hub/database")
      const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
      expect(config.ok && config.site.keys.database).toMatchObject({ value: false })
      expect(config.ok && config.site.keys.comments).toEqual(comments === false ? { kind: "literal", value: false } : undefined)
    }
  })

  it("plans Evlog as an Observability production dependency", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    const result = await add(["observability", "--option", "observability.service=api", "--dry-run"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toContain("evlog")
  })

  it.each([
    '{ host: "netlify" }',
    '{ host: "node", agent: { runtime: "deno" } }',
  ])("rejects papercut reporting without Nitro-hosted Agents (%s)", async (options) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options) })
    const before = await snapshot(root)
    let spawned = false
    const result = await add(["observability", "--option", "observability.service=api", "--option", "observability.papercuts=true", "--yes"], root, async () => {
      spawned = true
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.json.error?.why).toContain("Nitro-hosted Agents")
    expect(spawned).toBe(false)
    expect(await snapshot(root)).toEqual(before)
  })

  it("turns the Console on for papercut reporting, with signed calls", async () => {
    for (const host of ["node", "cloudflare", "vercel", "deno"] as const) {
      const root = await createProject({
        "package.json": pnpmManifest,
        "vite.config.ts": viteConfig(`{ host: "${host}", agent: false, console: false, database: false }`),
      })
      const args = ["observability", "--option", "observability.service=api", "--option", "observability.papercuts=true", "--no-install", "--yes"]
      const applied = await add(args, root)
      expect(applied.exitCode, applied.stdout).toBe(0)
      expect(applied.json.features).toEqual(expect.arrayContaining(["observability", "console", "agent"]))
      expect(applied.json.install.packages).not.toContain("@vite-hub/database")
      const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
      expect(config.ok && config.site.keys.console).toMatchObject({ value: true })
      expect(config.ok && config.site.keys.agent).toMatchObject({ value: true })
      expect((await add(args, root)).json.status).toBe("unchanged")
    }
  })

  it("adds the Connections management API without the Console", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node", console: false }') })
    const applied = await add(["connections", "--option", "connections.management=true", "--no-install", "--yes"], root)
    expect(applied.exitCode, applied.stdout).toBe(0)
    expect(applied.json.features).not.toContain("console")
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && config.site.keys.console).toMatchObject({ value: false })
  })

  it("turns the Console on with signed calls, and needs no access choice", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    const added = await add(["console", "--no-install", "--yes"], root)
    expect(added.exitCode, added.stdout).toBe(0)
    expect(added.json.install.packages).not.toContain("@vite-hub/console-client")
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("console: true")
    expect((await add(["console", "--no-install", "--yes"], root)).json.status).toBe("unchanged")
  })

  it.each(["agent.invocations=database", "agent.invocations.store=database"])("enables Database for %s on native and explicit hosts", async (option) => {
    for (const host of ["node", "vercel"]) {
      const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "${host}", database: false }`) })
      const before = await snapshot(root)
      const args = ["agent", "--option", option, "--no-install", "--yes"]
      if (host === "vercel") {
        const missing = await add(args, root)
        expect(missing.exitCode, missing.stdout).toBe(2)
        expect(missing.json.missing).toEqual([{ field: "database.connection" }])
        expect(await snapshot(root)).toEqual(before)
        args.push("--option", "database.connection.url=libsql://example.com")
      }
      const result = await add(args, root)
      expect(result.exitCode, result.stdout).toBe(0)
      expect(result.json.features).toContain("database")
      expect(result.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/database", "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"]))
      expect(result.json.install.devPackages).toContain("drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0")
      const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
      expect(config.ok && config.site.keys.database).toMatchObject({ value: host === "node" ? true : { connection: { url: "libsql://example.com" } } })
      expect((await add(args, root)).json.status).toBe("unchanged")
    }
  })

  it.each([false, true])("rejects the Agent Deno runtime on Deno (existing: %s) before installing or writing", async (existing) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "deno"${existing ? ', agent: { runtime: "deno" }' : ""} }`) })
    const before = await snapshot(root)
    let spawned = false
    const result = await add(["agent", ...existing ? [] : ["--option", "agent.runtime=deno"], "--name", "helper", "--yes"], root, async () => {
      spawned = true
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_FEATURE_UNSUPPORTED")
    expect(result.json.error?.why).toContain("Nitro runtime")
    expect(spawned).toBe(false)
    expect(await snapshot(root)).toEqual(before)
  })

  it.each([
    ["node", "realtime", "realtime.driver=cloudflare"],
    ["cloudflare", "realtime", "realtime.driver=memory"],
    ["netlify", "cache", "cache.driver=fs-lite"],
  ])("rejects conflicting provider options on %s: %s %s before installing or writing", async (host, feature, option) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "${host}" }`) })
    const before = await snapshot(root)
    let spawned = false
    const result = await add([feature, "--option", option, "--yes"], root, async () => {
      spawned = true
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_FEATURE_UNSUPPORTED")
    expect(spawned).toBe(false)
    expect(await snapshot(root)).toEqual(before)
  })

  it.each([
    ["node", "realtime", "realtime.driver=memory"],
    ["node", "realtime", "realtime.driver=auto"],
    ["node", "realtime", "realtime.driver=postgres"],
    ["cloudflare", "realtime", "realtime.driver=cloudflare"],
    ["cloudflare", "realtime", "realtime.driver=auto"],
    ["node", "cache", "cache.driver=fs-lite"],
  ])("preserves supported provider options on %s: %s %s", async (host, feature, option) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "${host}" }`) })
    expect((await add([feature, "--option", option, "--no-install", "--yes"], root)).exitCode).toBe(0)
  })

  it.each(["agent.invocations=memory", "agent.invocations=database", "agent.invocations.store=database"])("rejects %s on Netlify before installing or writing", async (option) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "netlify", database: { connection: { url: "libsql://example.com" } } }') })
    const before = await snapshot(root)
    let spawned = false
    const result = await add(["agent", "--option", option, "--name", "helper", "--yes"], root, async () => {
      spawned = true
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_FEATURE_UNSUPPORTED")
    expect(result.json.error?.why).toContain("agent.invocations")
    expect(spawned).toBe(false)
    expect(await snapshot(root)).toEqual(before)
  })

  it("allows disabled Agent invocations on Netlify", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "netlify" }') })
    const result = await add(["agent", "--option", "agent.invocations=false", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("agent: { invocations: false }")
  })

  it("plans packages for an already-enabled Database prerequisite", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "cloudflare", database: true }') })
    const before = await snapshot(root)
    const result = await add(["comments", "--dry-run"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.implied).not.toContain("database")
    expect(result.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/comments", "@vite-hub/database", "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"]))
    expect(result.json.install.devPackages).toContain("drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0")
    expect(await snapshot(root)).toEqual(before)
  })

  it.each([
    ['{ host: "node", agent: true }', ["console", "--option", "console.auth=false"]],
    ['{ host: "node", console: { auth: false } }', ["agent"]],
    ['{ host: "node" }', ["console", "agent", "--option", "console.auth=false"]],
  ])("plans the Console Agent journal packages with %s", async (options, args) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options) })
    const calls: string[][] = []
    const result = await add([...args, "--yes"], root, async (_command, spawnArgs) => {
      calls.push([...spawnArgs])
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toContain("@libsql/client")
    expect(result.json.install.packages.filter(name => name === "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0")).toHaveLength(1)
    expect(calls[0]).toContain("@libsql/client")
    expect(result.json.install.packages).not.toContain("@better-auth/oauth-provider")
  })

  it("does not install session sign-in packages for Cloudflare Access", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "cloudflare" }') })
    const result = await add(["console", "--option", "console.auth.provider=cloudflare-access", "--option", "console.auth.teamDomain=example.cloudflareaccess.com", "--option", "console.auth.audience=console", "--dry-run"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).not.toContain("@vite-hub/auth")
    expect(result.json.install.packages).not.toContain("@better-auth/oauth-provider")
  })

  it.each([
    ['serverDir: process.env.SERVER_DIR || "backend"', {}],
    ['rootDir: process.env.APP_ROOT || "app"', {}],
    ['extends: ["./base"]', {}],
    ['srcDir: "src", $development: { serverDir: "backend" }', {}],
    ['srcDir: "src", $env: { staging: { rootDir: "app" } }', {}],
    ['srcDir: "src", theme: "./base"', { "base/nuxt.config.ts": 'export default { serverDir: "backend" }' }],
    ['srcDir: "src", _extends: "./base"', { "base/nuxt.config.ts": 'export default { serverDir: "backend" }' }],
    ['srcDir: "src"', { ".nuxtrc": "serverDir=backend\n" }],
    ["devtools: false", { ".nuxtrc": "extends[]=./base\n" }],
    ["devtools: false", { ".nuxtrc": "rootDir.0=app\n" }],
    ["devtools: false", { ".nuxtrc": "devtools=true\ndevtools[]=false\n" }],
  ])("rejects Nuxt starters when the application server directory is unresolved: %s %j", async (options, files) => {
    const root = await createProject({
      ...files,
      "package.json": pnpmManifest,
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], ${options}, vitehub: { host: "node" } })`,
    })
    const before = await snapshot(root)
    const result = await add(["queue", "--name", "jobs", "--no-install", "--yes"], root)
    expect(result.exitCode).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_SERVER_DIR_MANUAL")
    expect(await snapshot(root)).toEqual(before)
    expect((await add(["queue", "--no-install", "--yes"], root)).exitCode).toBe(0)
  })

  it("replaces an explicit opt-out when adding a Queue starter", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig("{ queue: false }") })
    const result = await add(["queue", "--name", "jobs", "--yes", "--no-install"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("queue: true")
    expect(existsSync(join(root, "server/queues/jobs.ts"))).toBe(true)
  })

  it("requires a ViteHub call before adding a Queue starter", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": "export default { plugins: [] }\n" })
    const result = await add(["queue", "--name", "jobs", "--yes", "--no-install"], root)
    expect(result.json.error).toMatchObject({ code: "SETUP_CONFIG_MANUAL" })
    expect(existsSync(join(root, "server/queues/jobs.ts"))).toBe(false)
  })

  it("adds the Content starter and its packages without a vitehub() key", async () => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })
    const result = await add(["content", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/content.ts"]])
    expect(await readFile(join(root, "server/content.ts"), "utf8")).toBe(contentStarter)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)
    expect(result.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/content", "@vite-hub/cms", "zod", "@vite-hub/database", "@vite-hub/workspace", "@vite-hub/blob"]))
    expect(result.json.install.packages.some(name => name.startsWith("drizzle-orm@"))).toBe(true)
    expect(result.json.install.devPackages.some(name => name.startsWith("drizzle-kit@"))).toBe(true)
    expect(result.json.nextSteps).toEqual(expect.arrayContaining([
      expect.stringContaining("Run `vitehub database generate`"),
      expect.stringContaining("https://vitehub.dev/docs/content/get-started"),
    ]))
    const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(status.features.find(feature => feature.id === "content")?.enabled).toBe("on")

    const again = await add(["content", "--no-install", "--yes"], root)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json).toMatchObject({ changes: [], status: "unchanged" })
  })

  it.each([
    ["Sources", 'import { defineContent } from "vite-hub/content"\nexport default defineContent({ sources: {} })\n', [], "content"],
    ["GitHub CMS", contentStarter.replace("  collections: {", '  store: { type: "github" },\n  collections: {'), ["database", "workspace"], "cms"],
  ] as const)("keeps an existing %s definition and uses its own storage", async (_label, definition, storage, id) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }'), "server/content.mts": definition })
    const result = await add([id, "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.changes).toEqual([])
    expect(existsSync(join(root, "server/content.ts"))).toBe(false)
    for (const id of storage) expect(result.json.install.packages).toContain(`@vite-hub/${id}`)
    const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(status.features.filter(item => item.reason === "implied" && item.enabled === "on").map(item => item.id).sort()).toEqual([...storage].sort())
    expect(result.json.install.packages).not.toContain("@vite-hub/blob")
    expect((await runSetup(["remove", "blob", "--dry-run", "--json"], root)).exitCode).toBe(0)
  })

  it.each(["blob", "workspace", "database"])("does not write Content with %s disabled", async (id) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "cloudflare", ${id}: false }`) })
    const result = await add(["content", "--no-install", "--yes"], root)
    expect(result.json.error?.why).toContain(`${id}: false`)
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(join(root, "server/content.ts"))).toBe(false)
  })

  it("rejects a Postgres connection for the Content starter", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "netlify", database: { connection: { url: "postgresql://db.example/app" } } }') })
    const result = await add(["content", "--no-install", "--yes"], root)
    expect(result.json.error?.why).toContain("SQLite")
    expect(existsSync(join(root, "server/content.ts"))).toBe(false)
  })

  it("rejects --name and options for Content", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    const before = await snapshot(root)
    const named = await add(["content", "--name", "posts", "--no-install", "--yes"], root)
    expect(named.exitCode).toBe(1)
    expect(JSON.stringify(named.json.error)).toContain("--name")
    const option = await add(["content", "--option", "content.x=1", "--no-install", "--yes"], root)
    expect(option.exitCode).toBe(1)
    expect(JSON.stringify(option.json.error)).toContain("no key in vitehub()")
    expect(await snapshot(root)).toEqual(before)
  })

  it("requires a ViteHub call before adding the Content starter", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": "export default { plugins: [] }\n" })
    const result = await add(["content", "--yes", "--no-install"], root)
    expect(result.json.error).toMatchObject({ code: "SETUP_CONFIG_MANUAL" })
    expect(existsSync(join(root, "server/content.ts"))).toBe(false)
  })

  it("adds Forms with a default contact starter, custom --name, and Database implication", async () => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })

    const first = await add(["forms", "--no-install", "--yes"], root)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(first.json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/forms/contact.ts"]])
    expect(await readFile(join(root, "server/forms/contact.ts"), "utf8")).toContain('import { defineForm } from "vite-hub/forms"')
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)
    expect(first.json.implied).toEqual(["database"])
    expect(first.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/forms", "valibot", "@vite-hub/database"]))

    const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(status.features.find(feature => feature.id === "forms")?.enabled).toBe("on")

    const again = await add(["forms", "--no-install", "--yes"], root)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json).toMatchObject({ changes: [], status: "unchanged" })

    const named = await add(["forms", "--name", "feedback", "--no-install", "--yes"], root)
    expect(named.exitCode, named.stdout).toBe(0)
    expect(named.json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/forms/feedback.ts"]])
  })

  it("adds Webhooks with a default notify starter, custom --name env prefix, and Database + Queue implications", async () => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })

    const first = await add(["webhooks", "--no-install", "--yes"], root)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(first.json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/webhooks/notify.ts"], ["patch", "vite.config.ts"]])
    const notify = await readFile(join(root, "server/webhooks/notify.ts"), "utf8")
    expect(notify).toContain('url: "NOTIFY_WEBHOOK_URL"')
    expect(notify).toContain('secret: "NOTIFY_WEBHOOK_SECRET"')
    const configured = await readFile(join(root, "vite.config.ts"), "utf8")
    expect(configured).toContain("database: true")
    expect(configured).toContain("queue: true")
    expect(first.json.implied).toEqual(["database", "queue"])
    expect(first.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/webhooks", "@vite-hub/database", "@vite-hub/queue"]))

    const named = await add(["webhooks", "--name", "slack-alerts", "--no-install", "--yes"], root)
    expect(named.exitCode, named.stdout).toBe(0)
    const alerts = await readFile(join(root, "server/webhooks/slack-alerts.ts"), "utf8")
    expect(alerts).toContain('url: "SLACK_ALERTS_WEBHOOK_URL"')
    expect(alerts).toContain('secret: "SLACK_ALERTS_WEBHOOK_SECRET"')
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(configured)
    const again = await add(["webhooks", "--no-install", "--yes"], root)
    expect(again.json).toMatchObject({ changes: [], status: "unchanged" })
  })

  it.each([
    ['{ host: "deno" }', {}, "No Deno Queue driver"],
    ['{ host: "node", queue: false }', {}, "queue: false"],
    ['{ host: "node", database: false }', {}, "database: false"],
    ['{ host: "node", database: { dialect: "postgresql" } }', {}, "SQLite Default Database"],
    ['{ host: "node", database: { connection: { url: "postgres://localhost/app" } } }', {}, "SQLite Default Database"],
    ['{ host: "node" }', { "server/databases/default.ts": 'export default defineDatabase({ dialect: "postgresql", schema: {} })' }, "SQLite Default Database"],
  ])("rejects an unusable Webhooks starter for %s", async (options, files, message) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options), ...files })
    const before = await snapshot(root)
    const result = await add(["webhooks", "--no-install", "--yes"], root)
    expect(result.json.error).toMatchObject({ code: "SETUP_FEATURE_UNSUPPORTED" })
    expect(result.stdout).toContain(message)
    expect(await snapshot(root)).toEqual(before)
  })

  it("keeps hosted SQLite options when adding Webhooks", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "vercel" }') })
    const missing = await add(["webhooks", "--no-install", "--yes"], root)
    expect(missing.json.error).toMatchObject({ code: "SETUP_INPUT_NEEDED" })
    expect(existsSync(join(root, "server/webhooks/notify.ts"))).toBe(false)
    const added = await add(["webhooks", "--option", "database.connection.url=libsql://db.example.test", "--no-install", "--yes"], root)
    expect(added.exitCode, added.stdout).toBe(0)
    const config = await readFile(join(root, "vite.config.ts"), "utf8")
    expect(config).toContain("libsql://db.example.test")
    expect(config).toContain("queue: true")
  })

  it("adds Sync with a default todos starter, custom --name, and Database implication", async () => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })

    const first = await add(["sync", "--no-install", "--yes"], root)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(first.json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/sync/todos.ts"]])
    const todos = await readFile(join(root, "server/sync/todos.ts"), "utf8")
    expect(todos).toContain('import { defineSync } from "vite-hub/sync"')
    expect(todos).toContain('export const todos = sqliteTable("todos"')
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)
    expect(first.json.implied).toEqual(["database"])
    expect(first.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/sync", "@vite-hub/database"]))
    expect(first.json.nextSteps).toEqual(expect.arrayContaining([
      expect.stringMatching(/create `server\/databases\/default\.ts`.*import.*`server\/sync\/todos\.ts`.*`schema`/u),
      expect.stringMatching(/vitehub database generate.*vitehub database migrate/u),
    ]))

    const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(status.features.find(feature => feature.id === "sync")?.enabled).toBe("on")

    const named = await add(["sync", "--name", "project-items", "--no-install", "--yes"], root)
    expect(named.exitCode, named.stdout).toBe(0)
    expect(await readFile(join(root, "server/sync/project-items.ts"), "utf8")).toContain('export const projectItems = sqliteTable("project_items"')
  })

  it.each(["2026-todos", "team--todos", "default", "text", "sqlite-table", "todo-"])("generates valid Sync source for %s", async (name) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    const result = await add(["sync", "--name", name, "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    const path = `server/sync/${name}.ts`
    const source = await readFile(join(root, path), "utf8")
    expect(source).toContain(`sqliteTable("${name.replaceAll("-", "_")}"`)
    expect(() => parseModule(source, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
    expect(result.json.nextSteps).toContainEqual(expect.stringContaining(`import the table from \`${path}\``))
  })

  it.each([
    ["implicit", '{ host: "node", database: { dialect: "postgresql" } }', {}],
    ["server", '{ host: "node" }', { "server/databases/default/index.ts": 'export default defineDatabase({ dialect: "postgresql" })' }],
    ["only", '{ host: "node" }', { "server/databases/reporting.ts": 'const db = defineDatabase({ name: "reporting", dialect: "postgresql" }); export default db' }],
    ["Vite", '{ host: "node" }', { "src/database.ts": 'export default defineDatabase({ dialect: "postgresql" })' }],
  ] as const)("rejects a Postgres %s Default Database before installing or writing", async (_kind, options, definitions) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options), ...definitions })
    const before = await snapshot(root)
    const result = await add(["sync", "--yes"], root, async () => { throw new Error("must not install") })

    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.stdout).toContain("requires a SQLite, libSQL, or D1 Default Database")
    expect(await snapshot(root)).toEqual(before)
  })

  it("keeps an existing SQLite Default Database and explains how to register the Sync table", async () => {
    const sqlite = "export default defineDatabase({ schema: { existing } })"
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": viteConfig('{ host: "node" }'),
      "server/databases/default.ts": sqlite,
      "server/databases/reporting.ts": 'export default defineDatabase({ name: "reporting", dialect: "postgresql" })',
    })
    const result = await add(["sync", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.nextSteps.join("\n")).toContain("add it to the `schema` object")
    expect(await readFile(join(root, "server/databases/default.ts"), "utf8")).toBe(sqlite)
  })

  it("rejects an ambiguous Default Database before installing or writing Sync", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": viteConfig('{ host: "node" }'),
      "server/databases/accounts.ts": 'export default defineDatabase({ name: "accounts" })',
      "server/databases/reporting.ts": 'export default defineDatabase({ name: "reporting" })',
    })
    const before = await snapshot(root)
    const result = await add(["sync", "--yes"], root, async () => { throw new Error("must not install") })

    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.stdout).toContain("Create a SQLite-compatible Database named default")
    expect(await snapshot(root)).toEqual(before)
  })

  it("adds Device by installing its package without editing vite.config.ts", async () => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })
    const pm = fakePackageManager(root)

    const before = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(before.features.find(feature => feature.id === "device")?.enabled).toBe("off")

    const first = await add(["device", "--yes"], root, pm.spawn)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(first.json.status).toBe("applied")
    expect(first.json.changes).toEqual([])
    expect(first.json.install.packages).toEqual(["@vite-hub/device"])
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)

    const after = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(after.features.find(feature => feature.id === "device")?.enabled).toBe("on")

    const again = await add(["device", "--yes"], root, pm.spawn)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json.status).toBe("unchanged")
  })

  it("adds Source with a default docs starter and custom --name without extra packages", async () => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })

    const first = await add(["source", "--no-install", "--yes"], root)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(first.json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/sources/docs.ts"]])
    expect(await readFile(join(root, "server/sources/docs.ts"), "utf8")).toContain('export default glob({ include: "docs/**/*.md" })')
    expect(first.json.install.packages).toEqual([])
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)

    const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(status.features.find(feature => feature.id === "source")?.enabled).toBe("on")

    const named = await add(["source", "--name", "handbook", "--no-install", "--yes"], root)
    expect(named.exitCode, named.stdout).toBe(0)
    expect(await readFile(join(root, "server/sources/handbook.ts"), "utf8")).toContain('include: "handbook/**/*.md"')
  })

  it("adds CMS with the editable server/content.ts starter and storage implications", async () => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })

    const first = await add(["cms", "--no-install", "--yes"], root)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(first.json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/content.ts"]])
    expect(await readFile(join(root, "server/content.ts"), "utf8")).toBe(contentStarter)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)
    expect(first.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/cms", "@vite-hub/content", "zod", "@vite-hub/database", "@vite-hub/workspace", "@vite-hub/blob"]))

    const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(status.features.find(feature => feature.id === "cms")?.enabled).toBe("on")

    const again = await add(["cms", "--no-install", "--yes"], root)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json).toMatchObject({ changes: [], status: "unchanged" })
  })

  it.each([
    ["forge", ["@vite-hub/forge"], [], "https://vitehub.dev/docs/forge"],
    ["gateways", ["@vite-hub/gateways"], [], "https://vitehub.dev/docs/gateways"],
    ["choices", ["@vite-hub/choices", "@vite-hub/gateways"], ["gateways"], "https://vitehub.dev/docs/choices"],
    ["shell", ["@vite-hub/shell"], [], "https://vitehub.dev/docs/shell"],
  ] as const)("adds %s by installing its packages without editing vite.config.ts", async (id, packages, implied, docsUrl) => {
    const config = viteConfig('{ host: "node" }')
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": config })
    const pm = fakePackageManager(root)

    const first = await add([id, "--yes"], root, pm.spawn)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(first.json.status).toBe("applied")
    expect(first.json.changes).toEqual([])
    expect(first.json.implied).toEqual([...implied])
    expect(first.json.install.packages).toEqual([...packages])
    expect(first.json.nextSteps).toEqual(expect.arrayContaining([expect.stringContaining(docsUrl)]))
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)

    const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
    expect(status.features.find(feature => feature.id === id)?.enabled).toBe("on")

    const again = await add([id, "--yes"], root, pm.spawn)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json.status).toBe("unchanged")
  })

  it.each([["cms", "content"], ["content", "cms"]])("scaffolds one Definition for add %s %s and a replayable stack", async (...ids) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const result = await add([...ids, "--yes", "--no-install"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.changes.map(change => change.path)).toEqual(["server/content.ts"])

    const { json } = await runSetup<SetupStatus & { stack: SetupStack }>(["status", "--json"], root)
    expect(json.features.filter(item => ids.includes(item.id)).map(item => item.enabled)).toEqual(["on", "on"])
    const replayFeatures = json.stack.command?.match(/--features ([\w,]+)/u)?.[1]?.split(",")
    expect(replayFeatures?.filter(id => ids.includes(id))).toEqual(["content"])
    const replay = await runSetup(["init", "replay", "--host", "node", "--features", replayFeatures!.join(","), "--framework", "vite", "--pm", "pnpm", "--yes", "--no-install", "--json"], await createProject())
    expect(replay.exitCode, replay.stdout).toBe(0)
  })

  it.each(["server/content.ts", "server/content.mjs"])("does not plan CMS over read-only %s", async (path) => {
    const definition = `import { defineContent } from "vite-hub/content"\nexport default defineContent({ sources: {} })\n`
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`), [path]: definition })
    const pm = fakePackageManager(root)
    for (const flags of [[], ["--no-install"], ["--dry-run"]]) {
      const { exitCode, json } = await add(["cms", "--yes", ...flags], root, pm.spawn)
      expect(exitCode).toBe(3)
      expect(json.error).toMatchObject({ code: "SETUP_CMS_STORE_MANUAL", fix: expect.stringContaining(path) })
    }
    expect(pm.calls).toEqual([])
    expect(await readFile(join(root, path), "utf8")).toBe(definition)
  })

  it.each([[", device: false", "off"], ["", "on"]])("reports Nuxt Device %s as %s and uses that state for stack replay", async (option, enabled) => {
    const root = await createProject({
      "package.json": JSON.stringify({ name: "app", dependencies: { "@vite-hub/device": "*", nuxt: "~4.7.0" } }),
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], vitehub: { host: "node"${option} } })`,
    })
    const { json } = await runSetup<SetupStatus & { stack: { command: string } }>(["status", "--json"], root)
    expect(json.features.find(feature => feature.id === "device")?.enabled).toBe(enabled)
    expect(json.stack.command.includes("device")).toBe(enabled === "on")
  })

  it.each(fixtures)("adds each native feature to a copy of docs-hosts/%s once", async (fixture, host, configFile) => {
    const native = featureConfigKeys.filter(id => featureSupport(id, host).level === "native")
    expect(native.length).toBeGreaterThan(5)
    const files = Object.fromEntries(await Promise.all(["vite.config.ts", "nuxt.config.ts"].map(async file => [file, await readFile(join(docsHosts, fixture, file), "utf8").catch(() => undefined)] as const)))
    for (const id of native) {
      const root = await createProject(Object.fromEntries(Object.entries(files).filter((entry): entry is [string, string] => entry[1] !== undefined)))
      const before = await readFile(join(root, configFile), "utf8")
      const options = [
        ...(id === "console" ? ["--option", "console.auth=false"] : []),
        ...(id === "i18n" ? ["--option", 'i18n.locales=["en","es"]'] : []),
        ...(id === "mcp" ? ["--option", "mcp.auth=false"] : []),
        ...(featureSupport("database", host).level === "explicit" && ["comments", "connections"].includes(id) ? ["--option", "database.connection.url=libsql://example.com"] : []),
      ]

      const first = await add([id, ...options, "--no-install", "--yes"], root)
      expect(first.exitCode, `${id}: ${first.stdout}`).toBe(0)
      expect(first.loadConfig).not.toHaveBeenCalled()
      const after = await readFile(join(root, configFile), "utf8")
      const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
      expect(status.host.name).toBe(host)
      expect(status.features.find(feature => feature.id === id)?.enabled, id).toBe("on")
      if (first.json.status === "applied") {
        expect(first.json.changes, id).toEqual([expect.objectContaining({ after, before, kind: "patch", path: configFile })])
        expect(first.json.changes[0]!.diff, id).toMatch(new RegExp(`^\\+.*\\b${id}: (true|\\{)`, "mu"))
      }
      else {
        expect(after, id).toBe(before)
      }

      const second = await add([id, ...options, "--no-install", "--yes"], root)
      expect(second.exitCode, id).toBe(0)
      expect(second.json).toMatchObject({ changes: [], status: "unchanged" })
      expect(await readFile(join(root, configFile), "utf8"), id).toBe(after)
    }
  }, 30_000)

  it("adds Agent without Workflow", async () => {
    const root = await copyFixture("node-self-hosted")

    const { exitCode, json } = await add(["agent", "--no-install", "--yes"], root)

    expect(exitCode).toBe(0)
    expect(json.implied).toEqual([])
    expect(json.install).toMatchObject({ command: "npm install @vite-hub/agent", packages: ["@vite-hub/agent"] })
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && Object.keys(config.site.keys)).toEqual(["host", "kv", "agent"])
  })

  it.each([
    ['rootDir: "app"', "app/server"],
    ['serverDir: "backend"', "backend"],
    ['rootDir: "app", serverDir: "backend"', "app/backend"],
    ['srcDir: "src"', "server"],
    ['srcDir: "src", serverDir: "backend"', "backend"],
    ['srcDir: "src", $production: { devtools: { enabled: false } }', "server"],
  ])("writes Nuxt starters into the application server directory: %s", async (options, serverDir) => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], ${options}, vitehub: { host: "node" } })`,
    })
    const args = ["queue", "database", "--name", "jobs", "--no-install", "--yes"]
    const result = await add(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    const files = Object.keys(await snapshot(root))
    expect(files).toContain(`${serverDir}/queues/jobs.ts`)
    expect(files).toContain(`${serverDir}/databases/jobs.ts`)
    expect(files.filter(file => file.endsWith("/jobs.ts")).every(file => file.startsWith(`${serverDir}/`))).toBe(true)
    expect((await add(args, root)).json.status).toBe("unchanged")
  })

  it("adds, discovers, and removes starters under the Vite root", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": 'import { vitehub } from "vite-hub"; export default { root: "src", plugins: [vitehub()] }',
      "server/queues/other.ts": "export default {}",
    })
    const args = ["queue", "--name", "jobs", "--no-install", "--yes"]
    const starter = join(root, "src/server/queues/jobs.ts")
    const before = await runSetup<SetupStatus>(["status", "--offline", "--json"], root)
    expect(before.json.features).toContainEqual(expect.objectContaining({ id: "queue", enabled: "off" }))
    const result = await add(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(existsSync(starter)).toBe(true)
    expect((await add(args, root)).json.status).toBe("unchanged")
    const status = await runSetup<SetupStatus>(["status", "--offline", "--json"], root)
    expect(status.json.features).toContainEqual(expect.objectContaining({ id: "queue", enabled: "on", reason: "config" }))
    const removed = await runSetup(["remove", "queue", "--no-uninstall", "--yes", "--json"], root)
    expect(removed.exitCode, removed.stdout).toBe(0)
    expect(existsSync(starter)).toBe(false)
    expect(existsSync(join(root, "server/queues/other.ts"))).toBe(true)
  })

  it("enables an existing queue under the Vite root before Vite resolves the config", async () => {
    const definition = 'import { defineQueue } from "vite-hub/queue"; export default defineQueue({ run: async () => {} })'
    const root = await createProject({
      "package.json": JSON.stringify({ ...JSON.parse(pnpmManifest), dependencies: { "@vite-hub/queue": "*" } }),
      "vite.config.ts": 'import { vitehub } from "vite-hub"; export default { root: "src", plugins: [vitehub()] }',
      "src/server/queues/jobs.ts": definition,
    })
    await linkViteHub(root, "queue")
    const status = await runSetup<SetupStatus>(["status", "--offline", "--json"], root)
    expect(status.json.features).toContainEqual(expect.objectContaining({ id: "queue", enabled: "on", reason: "default" }))
    const args = ["queue", "--no-install", "--yes"]
    const result = await add(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("queue: true")
    expect(await inspectDefinitions(root, "queue")).toMatchObject({ definitions: [{ kind: "queue", definitions: [{ name: "jobs" }] }] })
    expect((await add(args, root)).json.status).toBe("unchanged")
    expect(await readdir(join(root, "src/server/queues"))).toEqual(["jobs.ts"])
    expect(await readFile(join(root, "src/server/queues/jobs.ts"), "utf8")).toBe(definition)
  }, 30_000)

  it("adds, inspects, and removes realtime starters at the project root", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ ...JSON.parse(pnpmManifest), dependencies: { "@vite-hub/realtime": "*" } }),
      "vite.config.ts": 'import { vitehub } from "vite-hub"; export default { root: "src", plugins: [vitehub()] }',
      "src/server/realtime/ignored.ts": "export default {}",
    })
    await linkViteHub(root, "realtime")
    const before = await runSetup<SetupStatus>(["status", "--offline", "--json"], root)
    expect(before.json.features).toContainEqual(expect.objectContaining({ id: "realtime", enabled: "off" }))
    const result = await add(["realtime", "--name", "jobs", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    const starter = join(root, "server/realtime/jobs.ts")
    expect(existsSync(starter)).toBe(true)
    expect(await inspectDefinitions(root, "realtime")).toMatchObject({ definitions: [{ kind: "realtime", definitions: [{ name: "jobs" }] }] })
    const status = await runSetup<SetupStatus>(["status", "--offline", "--json"], root)
    expect(status.json.features).toContainEqual(expect.objectContaining({ id: "realtime", enabled: "on" }))
    const removed = await runSetup(["remove", "realtime", "--no-uninstall", "--yes", "--json"], root)
    expect(removed.exitCode, removed.stdout).toBe(0)
    expect(existsSync(starter)).toBe(false)
    expect(existsSync(join(root, "src/server/realtime/ignored.ts"))).toBe(true)
  }, 30_000)

  it("keeps the Daemon starter in the project when the Vite root is a subdirectory", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": 'import { vitehub } from "vite-hub"; export default { root: "src", plugins: [vitehub()] }',
    })
    const result = await add(["daemon", "--name", "jobs", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    const starter = join(root, "server/daemons/jobs.ts")
    expect(existsSync(starter)).toBe(true)
    const removed = await runSetup(["remove", "daemon", "--no-uninstall", "--yes", "--json"], root)
    expect(removed.exitCode, removed.stdout).toBe(0)
    expect(existsSync(starter)).toBe(false)
  })

  it("does not write a starter when the Vite root needs evaluation", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": 'import { vitehub } from "vite-hub"; export default { root: process.env.ROOT, plugins: [vitehub()] }',
    })
    const before = await snapshot(root)
    const result = await add(["queue", "--name", "jobs", "--no-install", "--yes"], root)
    expect(result.json.error?.code).toBe("SETUP_SERVER_DIR_MANUAL")
    const status = await runSetup<SetupStatus>(["status", "--offline", "--json"], root)
    expect(status.json.features).toContainEqual(expect.objectContaining({ id: "queue", enabled: "unknown" }))
    const removed = await runSetup<{ error?: SetupError }>(["remove", "queue", "--no-uninstall", "--yes", "--json"], root)
    expect(removed.json.error?.code).toBe("SETUP_SERVER_DIR_MANUAL")
    expect(await snapshot(root)).toEqual(before)
  })

  it("adds, discovers, and removes Nuxt starters with unrelated RC settings", async () => {
    const workspace = await createProject({
      ".nuxtrc": "devtools.enabled=false\n",
      "pnpm-workspace.yaml": "packages: ['apps/*']\n",
      "apps/site/.nuxtrc": "# Project settings\napp.head.title=Example\n",
      "apps/site/nuxt.config.ts": 'export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], srcDir: "src", vitehub: { host: "node" } })',
      "apps/site/package.json": pnpmManifest,
      "user/.nuxtrc": 'modules[]="@nuxt/devtools"\n',
    })
    const root = join(workspace, "apps/site")
    const env = { XDG_CONFIG_HOME: join(workspace, "user") }
    const starter = join(root, "server/queues/jobs.ts")
    const result = await runSetup<AddResult>(["add", "queue", "--name", "jobs", "--no-install", "--yes", "--json"], root, env)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(existsSync(starter)).toBe(true)

    const status = await runSetup<SetupStatus>(["status", "--json"], root, env)
    expect(status.json.features).toContainEqual(expect.objectContaining({ id: "queue", enabled: "on", reason: "default" }))

    const removed = await runSetup(["remove", "queue", "--yes", "--json"], root, env)
    expect(removed.exitCode, removed.stdout).toBe(0)
    expect(existsSync(starter)).toBe(false)
  })

  it.each(["schedule.runtime.interval=30s", "schedule.runtime.driver=other", "schedule.runtime=false"])("requires a valid Node Schedule runtime driver for %s", async (option) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const before = await snapshot(root)
    const result = await add(["schedule", "--option", option, "--no-install", "--yes"], root)
    expect(result.exitCode).toBe(2)
    expect(result.json.missing).toEqual([{ choices: ["process"], field: "schedule.runtime.driver" }])
    expect(await snapshot(root)).toEqual(before)
    const rerun = await runSetup<AddResult>(result.json.rerun!.split(" ").slice(1), root)
    expect(rerun.exitCode, rerun.stdout).toBe(0)
    const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
    expect(config.ok && config.site.keys.schedule).toMatchObject({ value: { runtime: { driver: "process", ...(option.includes("interval") ? { interval: "30s" } : {}) } } })
  })

  it.each(["node", "netlify"])("enables a disabled Database prerequisite on %s", async (host) => {
    for (const feature of ["comments", "connections"]) {
      const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "${host}", database: false }`) })
      if (host === "netlify") {
        const before = await snapshot(root)
        const first = await add([feature, "--no-install", "--yes"], root)
        expect(first.exitCode).toBe(2)
        expect(first.json.missing).toEqual([{ field: "database.connection" }])
        expect(await snapshot(root)).toEqual(before)
      }
      const options = host === "netlify" ? ["--option", "database.connection.url=libsql://example.com"] : []
      const result = await add([feature, ...options, "--no-install", "--yes"], root)
      expect(result.exitCode, result.stdout).toBe(0)
      expect(result.json.features).toContain("database")
      expect(result.json.install.packages).toContain("@vite-hub/database")
      const config = locateViteHubConfig("vite.config.ts", await readFile(join(root, "vite.config.ts"), "utf8"))
      expect(config.ok && config.site.keys.database).toMatchObject({ value: host === "node" ? true : { connection: { url: "libsql://example.com" } } })
      expect((await add([feature, ...options, "--no-install", "--yes"], root)).json.status).toBe("unchanged")
    }
  })

  it("rejects a config changed during installation before writing starters", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const changed = viteConfig(`{ host: "node", kv: true }`)
    const spawn: ViteHubCliSpawn = async () => {
      await writeFile(join(root, "vite.config.ts"), changed)
      return { exitCode: 0 }
    }
    const result = await add(["schedule", "--option", "runtime.driver=process", "--name", "jobs", "--yes"], root, spawn)
    expect(result.exitCode).toBe(4)
    expect(result.json.error?.code).toBe("SETUP_STALE_PLAN")
    expect(await snapshot(root)).toEqual({ "package.json": pnpmManifest, "vite.config.ts": changed })
  })

  it("exits 3 for a feature that the host does not support and writes nothing", async () => {
    const root = await copyFixture("netlify")
    const before = await snapshot(root)

    const { exitCode, json } = await add(["rateLimit", "--yes"], root)

    expect(exitCode).toBe(3)
    expect(json.error).toMatchObject({ code: "SETUP_FEATURE_UNSUPPORTED", message: "rateLimit is not supported on the netlify host." })
    expect(json.error?.fix).toContain("vitehub catalog")
    expect(await snapshot(root)).toEqual(before)
  })

  it("exits 2 with missing and a rerun that works when the host needs an explicit option", async () => {
    const root = await copyFixture("vercel")

    const first = await add(["email", "--no-install", "--yes"], root)

    expect(first.exitCode).toBe(2)
    expect(first.json.error?.code).toBe("SETUP_INPUT_NEEDED")
    expect(first.json.missing).toEqual([{ choices: ["resend", "log"], field: "email.driver" }])
    expect(first.json.rerun).toBe("vitehub add email --option email.driver=resend --no-install --yes --json")

    const rerun = await runSetup<AddResult>(first.json.rerun!.split(" ").slice(1), root)
    expect(rerun.exitCode).toBe(0)
    expect(rerun.json.status).toBe("applied")
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("email: { driver: 'resend' },")

    expect((await add(["email", "--no-install", "--yes"], root)).json.status).toBe("unchanged")
  })

  it("names the --option value to pass when the host needs a value that has no choices", async () => {
    const root = await copyFixture("vercel")

    const first = await add(["database", "--no-install", "--yes"], root)

    expect(first.exitCode).toBe(2)
    expect(first.json.error?.code).toBe("SETUP_INPUT_NEEDED")
    expect(first.json.missing).toEqual([{ field: "database.connection" }])
    expect(first.json.rerun).toBeUndefined()
    expect(first.json.error?.fix).toContain("Pass `--option database.connection.url=libsql://<host>`, or set `database.connection` in the config.")
    expect(first.json.error?.fix).not.toContain("rerun")

    const second = await add(["database", "--option", "database.connection.url=libsql://example.com", "--no-install", "--yes"], root)
    expect(second.exitCode, second.stdout).toBe(0)
    expect(second.json.status).toBe("applied")
  })

  it("does not name a rerun command when it prints none", async () => {
    const root = await copyFixture("vercel")

    const { exitCode, json } = await add(["--no-install", "--yes"], root)

    expect(exitCode).toBe(2)
    expect(json.rerun).toBeUndefined()
    expect(json.error).toMatchObject({ code: "SETUP_INPUT_NEEDED", fix: "Pass the missing values, then run the command again." })
  })

  it("adds kv with the cache driver that Netlify needs", async () => {
    const root = await copyFixture("netlify")

    const { json } = await add(["cache", "--no-install"], root)

    expect(json.missing).toEqual([{ choices: ["kv"], field: "cache.driver" }, { choices: ["upstash"], field: "kv.driver" }])
    expect(json.rerun).toBe("vitehub add cache kv --option cache.driver=kv --option kv.driver=upstash --no-install --yes --json")
    const rerun = await runSetup<AddResult>(json.rerun!.split(" ").slice(1), root)
    expect(rerun.exitCode).toBe(0)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("kv: { driver: 'upstash' }")
  })

  it("collects the KV prerequisite when the cache driver is supplied", async () => {
    const root = await copyFixture("netlify")
    const before = await snapshot(root)

    const first = await add(["cache", "--option", "cache.driver=kv", "--no-install", "--yes"], root)
    expect(first.exitCode).toBe(2)
    expect(first.json.missing).toEqual([{ choices: ["upstash"], field: "kv.driver" }])
    expect(await snapshot(root)).toEqual(before)

    const rerun = await runSetup<AddResult>(first.json.rerun!.split(" ").slice(1), root)
    expect(rerun.exitCode).toBe(0)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("kv: { driver: 'upstash' }")
    expect((await add(["cache", "--option", "cache.driver=kv", "--no-install", "--yes"], root)).json.status).toBe("unchanged")
  })

  it.each([["netlify", "upstash"], ["node", "fs-lite"]])("enables supplied cache prerequisites on %s", async (host, driver) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "${host}" }`) })
    const args = ["cache", "--option", "cache.driver=kv", "--option", `kv.driver=${driver}`, "--no-install", "--yes"]

    const result = await add(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.features).toEqual(["cache", "kv"])
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain(`kv: { driver: "${driver}" }`)
    expect((await add(args, root)).json.status).toBe("unchanged")
  })

  it("adds Node Schedules with no wake configuration", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const first = await add(["schedule", "--no-install", "--yes"], root)
    expect(first.exitCode, first.stdout).toBe(0)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("schedule: true")
    expect((await add(["schedule", "--no-install", "--yes"], root)).json.status).toBe("unchanged")
  })

  it("preserves manual Node Schedule wake ownership", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node", schedule: { providerOutput: false } }`) })
    expect((await add(["schedule", "--no-install", "--yes"], root)).json.status).toBe("unchanged")
  })

  it("repairs a Node Schedule wake configuration that selects provider output", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node", schedule: { runtime: { driver: "process" }, providerOutput: "standalone" } }`) })
    const first = await add(["schedule", "--no-install", "--yes"], root)
    expect(first.exitCode).toBe(2)
    expect(first.json.missing).toEqual([{ choices: ["auto"], field: "schedule.providerOutput" }])
    const rerun = await runSetup<AddResult>(first.json.rerun!.split(" ").slice(1), root)
    expect(rerun.exitCode).toBe(0)
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain('providerOutput: "auto"')
  })

  it.each(["netlify", "deno"])("collects provider inputs for implied Database features on %s", async (host) => {
    for (const feature of ["comments", "connections"]) {
      const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "${host}" }`) })
      const before = await snapshot(root)

      const first = await add([feature, "--no-install", "--yes"], root)
      expect(first.exitCode, feature).toBe(2)
      expect(first.json.missing).toEqual([{ field: "database.connection" }])
      expect(first.json.rerun).toBeUndefined()
      expect(await snapshot(root)).toEqual(before)

      const second = await add([feature, "--option", "database.connection.url=libsql://example.com", "--no-install", "--yes"], root)
      expect(second.exitCode, second.stdout).toBe(0)
      expect(second.json.implied).toContain("database")
      expect(second.json.nextSteps.some(step => step.includes("Set `database.connection`"))).toBe(false)
      expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain('database: { connection: { url: "libsql://example.com" } }')
      expect((await add([feature, "--no-install", "--yes"], root)).json.status).toBe("unchanged")
    }
  })

  it("adds Email with the log driver, which needs no provider", async () => {
    const root = await copyFixture("vercel")
    const result = await add(["email", "--option", "email.driver=log", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.status).toBe("applied")
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain("email: { driver: 'log' },")
  })

  it("rejects the Cloudflare Email driver on other hosts before writing", async () => {
    const root = await copyFixture("vercel")
    const before = await snapshot(root)
    const result = await add(["email", "--option", "email.driver=cloudflare", "--yes"], root)
    expect(result.exitCode).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_FEATURE_UNSUPPORTED")
    expect(await snapshot(root)).toEqual(before)
  })

  it("rejects the SMTP Email driver on Cloudflare before writing", async () => {
    const root = await copyFixture("cloudflare")
    const before = await snapshot(root)
    const result = await add(["email", "--option", "email.driver=smtp", "--yes"], root)
    expect(result.exitCode).toBe(3)
    expect(result.json.error).toMatchObject({ code: "SETUP_FEATURE_UNSUPPORTED", why: expect.stringContaining("\"smtp\" driver") })
    expect(await snapshot(root)).toEqual(before)
  })

  it.each([
    ["node-self-hosted", "smtp", true],
    ["node-self-hosted", "resend", false],
    ["cloudflare", "resend", false],
  ])("plans Email on %s with the %s driver", async (fixture, driver, nodemailer) => {
    const result = await add(["email", "--option", `email.driver=${driver}`, "--dry-run"], await copyFixture(fixture))
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toContain("@vite-hub/email")
    expect(result.json.install.packages.includes("nodemailer")).toBe(nodemailer)
  })

  it("builds the feature object from --option", async () => {
    const root = await copyFixture("node-self-hosted")

    const { exitCode, json } = await add(["schedule", "--option", "runtime.driver=process", "--option", "schedule.providerOutput=false", "--no-install", "--yes"], root)

    expect(exitCode).toBe(0)
    expect(json.changes[0]!.diff).toContain("+      schedule: { runtime: { driver: 'process' }, providerOutput: false },")
    expect((await add(["schedule", "--option", "runtime.driver=process", "--no-install", "--yes"], root)).json.status).toBe("unchanged")
  })

  it("writes nothing with --dry-run", async () => {
    const root = await copyFixture("cloudflare")
    const before = await snapshot(root)

    const { exitCode, json, stdout } = await add(["kv", "queue", "--name", "welcome-email", "--dry-run"], root)

    expect(exitCode).toBe(0)
    expect(stdout.trim().split("\n")).toHaveLength(1)
    expect(json).toMatchObject({ features: ["kv", "queue"], host: { name: "cloudflare", source: "config" }, status: "planned" })
    expect(json.changes.map(change => [change.kind, change.path])).toEqual([["create", "server/queues/welcome-email.ts"], ["patch", "vite.config.ts"]])
    expect(await snapshot(root)).toEqual(before)

    const human = await runSetup(["add", "kv", "--dry-run"], root)
    expect(human.stdout).toContain("+++ b/vite.config.ts\n")
    expect(human.stdout).toContain("+      kv: true,\n")
    expect(await snapshot(root)).toEqual(before)
  })

  it("asks for --yes without a terminal and writes nothing", async () => {
    const root = await copyFixture("cloudflare")
    const before = await snapshot(root)

    const { exitCode, json } = await add(["kv"], root)

    expect(exitCode).toBe(2)
    expect(json).toMatchObject({ error: { code: "CLI_R0004" }, rerun: "vitehub add kv --yes --json", status: "planned" })
    expect(json.changes).toHaveLength(1)
    expect(await snapshot(root)).toEqual(before)
  })

  it("creates a starter Definition and never overwrites a file", async () => {
    const root = await copyFixture("cloudflare")

    const first = await add(["queue", "--name", "welcome-email", "--no-install", "--yes"], root)
    expect(first.exitCode).toBe(0)
    expect(first.json.changes.map(change => change.path)).toEqual(["server/queues/welcome-email.ts"])
    const starter = await readFile(join(root, "server/queues/welcome-email.ts"), "utf8")
    expect(starter).toContain(`import { defineQueue } from "vite-hub/queue"`)

    expect((await add(["queue", "--name", "welcome-email", "--no-install", "--yes"], root)).json.status).toBe("unchanged")

    await writeFile(join(root, "server/queues/welcome-email.ts"), `${starter}// edited\n`)
    const conflict = await add(["queue", "--name", "welcome-email", "--no-install", "--yes"], root)
    expect(conflict.exitCode).toBe(3)
    expect(conflict.json.error?.code).toBe("SETUP_FILE_EXISTS")
    expect(await readFile(join(root, "server/queues/welcome-email.ts"), "utf8")).toBe(`${starter}// edited\n`)
  })

  it("writes no key when the starter Definition turns the feature on", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "cloudflare" }') })

    const { exitCode, json } = await add(["queue", "--name", "welcome-email", "--no-install", "--yes"], root)

    expect(exitCode, JSON.stringify(json.error)).toBe(0)
    expect(json.changes.map(change => change.path)).toEqual(["pnpm-workspace.yaml", "server/queues/welcome-email.ts"])
    expect(await readFile(join(root, "pnpm-workspace.yaml"), "utf8")).toBe("allowBuilds:\n  esbuild: false\n  workerd: false\n")
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(viteConfig('{ host: "cloudflare" }'))
    expect((await runSetup<SetupStatus>(["status", "--json"], root)).json.features.find(item => item.id === "queue")).toMatchObject({ enabled: "on", reason: "default" })
  })

  it("rejects --name for a feature without Definitions and an unsafe name", async () => {
    const root = await copyFixture("cloudflare")

    expect((await add(["kv", "--name", "cache"], root)).json.error?.code).toBe("CLI_R0003")
    expect((await add(["queue", "--name", "../escape"], root)).json.error?.code).toBe("CLI_R0003")
    expect((await add(["kv", "--option", "nope"], root)).json.error?.code).toBe("CLI_R0003")
    expect((await add(["email", "--option", "database.connection.url=libsql://example.com"], root)).json.error?.code).toBe("CLI_R0003")
    expect((await add(["nope"], root)).json.error?.code).toBe("CLI_R0003")
  })

  it("exits 2 with the feature choices when no feature is named", async () => {
    const root = await copyFixture("cloudflare")

    const { exitCode, json } = await add([], root)

    expect(exitCode).toBe(2)
    expect(json.missing).toEqual([{ choices: [...featureIds], field: "feature" }])
  })

  it("exits 3 with the snippet to paste when the options are not a literal", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": `const options = { host: "node" as const }\n${viteConfig("options")}`,
    })
    const before = await snapshot(root)

    const { exitCode, json } = await add(["kv", "--option", "driver=fs-lite", "--yes", "--no-install"], root)

    expect(exitCode).toBe(3)
    expect(json.error).toMatchObject({ code: "SETUP_CONFIG_MANUAL" })
    expect(json.error?.why).toContain("(dynamic-options)")
    expect(json.snippet).toBe(`kv: { driver: "fs-lite" },`)
    expect(await snapshot(root)).toEqual(before)
  })

  it("installs the owner packages with the package manager before it writes files", async () => {
    const calls: Array<{ args: string[], command: string, cwd?: string, stderr?: string, stdout?: string }> = []
    const spawn: ViteHubCliSpawn = async (command, args, options) => {
      calls.push({ args, command, cwd: options?.cwd, stderr: options?.stderr, stdout: options?.stdout })
      return { exitCode: 0 }
    }
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })

    const { exitCode, json } = await add(["database", "--yes"], root, spawn)

    expect(exitCode).toBe(0)
    expect(json.install).toEqual({ command: 'pnpm add @vite-hub/database "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0" && pnpm add -D "drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"', devPackages: ["drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"], packages: ["@vite-hub/database", "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"] })
    expect(calls).toEqual([
      { args: ["add", "@vite-hub/database", "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"], command: "pnpm", cwd: root, stderr: "pipe", stdout: "pipe" },
      { args: ["add", "-D", "drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"], command: "pnpm", cwd: root, stderr: "pipe", stdout: "pipe" },
    ])
  })

  it("installs the Drizzle adapter and the Drizzle release that Auth requires as peers", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const { exitCode, json } = await add(["auth", "--dry-run"], root)
    expect(exitCode, JSON.stringify(json)).toBe(0)
    expect(json.install).toMatchObject({ command: 'pnpm add @vite-hub/auth better-auth @better-auth/drizzle-adapter "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"', packages: ["@vite-hub/auth", "better-auth", "@better-auth/drizzle-adapter", "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"] })
  })

  it("declares owner packages in the target manifest even when hoisted", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "node_modules/@vite-hub/database/package.json": "{}",
      "node_modules/drizzle-orm/package.json": "{}",
      "node_modules/drizzle-kit/package.json": "{}",
      "app/package.json": pnpmManifest,
      "app/vite.config.ts": viteConfig(`{ host: "node" }`),
    })
    const result = await add(["database", "--dry-run"], join(root, "app"))
    expect(result.exitCode).toBe(0)
    expect(result.json.install.packages).toEqual(["@vite-hub/database", "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"])
    expect(result.json.install.devPackages).toEqual(["drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"])
  })

  it("uses target manifest declarations even before dependencies are installed", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: { "@vite-hub/database": "*", "drizzle-orm": "*" }, devDependencies: { "drizzle-kit": "*" } }),
      "vite.config.ts": viteConfig(`{ host: "node" }`),
    })
    const result = await add(["database", "--dry-run"], root)
    expect(result.exitCode).toBe(0)
    expect(result.json.install).toEqual({ packages: [], devPackages: [] })
  })

  it("reports dependency mutations when a second install fails without writing starter or config files", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const config = await readFile(join(root, "vite.config.ts"), "utf8")
    let calls = 0
    const spawn: ViteHubCliSpawn = async () => {
      calls++
      await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { "@vite-hub/database": "*", "drizzle-orm": "*" } }))
      await writeFile(join(root, "pnpm-lock.yaml"), `install ${calls}`)
      return { exitCode: calls === 1 ? 0 : 1 }
    }
    const result = await add(["database", "--name", "main", "--yes"], root, spawn)
    expect(calls).toBe(2)
    expect(result.exitCode).toBe(1)
    expect(result.json.error?.code).toBe("SETUP_INSTALL_FAILED")
    expect(result.json.error?.message).toContain('pnpm add -D "drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"')
    expect(result.json.error?.fix).toContain("package manager may have changed")
    expect(await readFile(join(root, "package.json"), "utf8")).not.toBe(pnpmManifest)
    expect(await readFile(join(root, "pnpm-lock.yaml"), "utf8")).toBe("install 2")
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe(config)
    expect(Object.keys(await snapshot(root))).not.toContain("server/databases/main.ts")
  })

  it("changes no file when the install fails", async () => {
    const spawn: ViteHubCliSpawn = async () => ({ exitCode: 1 })
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const before = await snapshot(root)

    const { exitCode, json } = await add(["schedule", "--option", "runtime.driver=process", "--name", "cleanup", "--yes"], root, spawn)

    expect(exitCode).toBe(1)
    expect(json.error).toMatchObject({ code: "SETUP_INSTALL_FAILED", message: "`pnpm add @vite-hub/schedule` exited with code 1." })
    expect(await snapshot(root)).toEqual(before)
  })

  it("declines the Workflow build scripts in the pnpm workspace before the install", async () => {
    const workspace = "packages:\n  - .\nallowBuilds:\n  esbuild: true\n"
    const root = await createProject({ "package.json": pnpmManifest, "pnpm-workspace.yaml": workspace, "vite.config.ts": viteConfig(`{ host: "cloudflare" }`) })
    const atInstall: string[] = []
    const spawn: ViteHubCliSpawn = async () => {
      atInstall.push(await readFile(join(root, "pnpm-workspace.yaml"), "utf8"))
      return { exitCode: 0 }
    }

    const { exitCode, json, stdout } = await add(["workflow", "--yes"], root, spawn)

    expect(exitCode, stdout).toBe(0)
    expect(json.changes[0]).toMatchObject({ before: workspace, kind: "patch", path: "pnpm-workspace.yaml" })
    expect(atInstall.length).toBeGreaterThan(0)
    for (const text of atInstall) {
      expect(text.startsWith(workspace)).toBe(true)
      expect(parse(text)).toEqual({ allowBuilds: { "@swc/core": false, "cbor-extract": false, "esbuild": true, "workerd": false }, packages: ["."] })
    }
  })

  it("creates the pnpm build policy for a Workflow install with --no-install", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })

    const { exitCode, json, stdout } = await add(["workflow", "--yes", "--no-install"], root)

    expect(exitCode, stdout).toBe(0)
    expect(json.changes[0]).toMatchObject({ kind: "create", path: "pnpm-workspace.yaml" })
    expect(parse(await readFile(join(root, "pnpm-workspace.yaml"), "utf8"))).toEqual({ allowBuilds: { "@swc/core": false, "cbor-extract": false, "esbuild": false } })
  })

  it("does not shadow version-qualified build decisions", async () => {
    const allowBuilds = { "esbuild@0.25.1": true, "@swc/core@^1.0.0 || ^2.0.0": true }
    const root = await createProject({
      "package.json": pnpmManifest,
      "pnpm-workspace.yaml": "allowBuilds:\n  esbuild@0.25.1: true\n  '@swc/core@^1.0.0 || ^2.0.0': true\n",
      "vite.config.ts": viteConfig(`{ host: "node" }`),
    })
    const result = await add(["workflow", "--yes", "--no-install"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(parse(await readFile(join(root, "pnpm-workspace.yaml"), "utf8"))).toEqual({ allowBuilds: { ...allowBuilds, "cbor-extract": false } })
  })

  it.each([
    ["stdout", "\u001B[31mERR_PNPM_IGNORED_BUILDS\u001B[39m Ignored build scripts: sharp@0.34.5, @parcel/watcher@2.5.1\n\nRun \"pnpm approve-builds\" to pick which dependencies should be allowed to run scripts.\n"],
    ["stderr", "Error: ERR_PNPM_IGNORED_BUILDS\n\n  × adding a new package\n  ╰─▶ Ignored build scripts: sharp@0.34.5, @parcel/watcher@2.5.1,\n      esbuild@0.25.1, workerd@1.0.0\n  help: Run \"pnpm approve-builds\" to pick which dependencies should be allowed to run scripts.\n"],
  ] as const)("uses pnpm %s to show the install error and build policy", async (stream, pnpmError) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })
    const spawn: ViteHubCliSpawn = async (_command, _args, options) => ({ exitCode: 1, ...(options?.[stream] === "pipe" ? { [stream]: pnpmError } : {}) })

    const { exitCode, json, stderr } = await add(["schedule", "--option", "runtime.driver=process", "--name", "cleanup", "--yes"], root, spawn)

    expect(exitCode).toBe(1)
    expect(stderr).toContain(pnpmError)
    expect(json.error?.code).toBe("SETUP_INSTALL_FAILED")
    expect(json.error?.why).toContain("Ignored build scripts: sharp@0.34.5, @parcel/watcher@2.5.1")
    expect(json.error?.fix).toContain(stream === "stdout" ? "`sharp`, `@parcel/watcher`" : "`sharp`, `@parcel/watcher`, `esbuild`, `workerd`")
    expect(json.error?.fix).toContain(join(root, "pnpm-workspace.yaml"))
  })

  it("asks for the Workflow provider on deno and keeps its dependency bundled", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "deno" }`) })

    const missing = await add(["workflow", "--dry-run"], root)
    expect(missing.exitCode, missing.stdout).toBe(2)
    expect(missing.json.missing).toEqual([{ choices: ["openworkflow"], field: "workflow.driver" }])

    const durable = await add(["workflow", "--option", "workflow.driver=openworkflow", "--dry-run"], root)
    expect(durable.json.nextSteps.join("\n")).not.toContain("inline")
    expect(durable.json.install.packages).toEqual(["@vite-hub/workflow"])
  })

  it.each([
    [],
    ["workflow.sqlite.path=.data/workflows.db"],
    ["workflow.postgres.url=postgres://localhost/workflows"],
    ["workflow.worker.concurrency=4"],
  ])("uses OpenWorkflow on node without an inline warning (%s)", async (...options) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "node" }`) })

    const { exitCode, json } = await add(["workflow", ...options.flatMap(option => ["--option", option]), "--dry-run"], root)

    expect(exitCode).toBe(0)
    expect(json.install.packages).toEqual(["@vite-hub/workflow"])
    expect(json.nextSteps.join("\n")).not.toContain("inline")
  })

  it("says that the Vercel Workspace keeps files in memory until a Blob token is set", async () => {
    const root = await copyFixture("vercel")

    const memory = await runSetup<AddResult>(["add", "workspace", "--dry-run", "--json"], root)
    expect(memory.json.nextSteps).toContainEqual(expect.stringContaining("Workspace on vercel uses memory / Blob / GitHub by default. Process-local memory by default."))

    const blob = await runSetup<AddResult>(["add", "workspace", "--dry-run", "--json"], root, { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test" })
    expect(blob.json.nextSteps.join("\n")).not.toContain("memory")
  })

  it.each([
    ["deno", "blob"],
    ["node-self-hosted", "blob.stores.default"],
  ])("installs the S3 SDK on %s for %s", async (fixture, option) => {
    const root = await copyFixture(fixture)

    const { exitCode, json } = await add(["blob", "--option", `${option}.driver=s3`, "--option", `${option}.bucket=app-assets`, "--dry-run"], root)

    expect(exitCode).toBe(0)
    expect(json.install.packages).toEqual(["@vite-hub/blob", "@aws-sdk/client-s3", "@aws-sdk/lib-storage", "@aws-sdk/s3-presigned-post", "@aws-sdk/s3-request-presigner"])
  })

  it.each([
    ["", "server", "queues/jobs.cts"],
    ["", "server", "queues/jobs.cjs"],
    ['serverDir: "backend",', "backend", "queues/jobs.mjs"],
    ['rootDir: "app",', "app/server", "queues/jobs.cts"],
    ['rootDir: "app", serverDir: "backend",', "app/backend", "queues/jobs.cjs"],
    ['rootDir: "app", serverDir: "backend",', "app", "src/jobs.queue.mjs"],
  ])("rejects equivalent Nuxt Definitions without writing: %s %s/%s", async (options, serverDir, definition) => {
    const root = await createProject({
      [`${serverDir}/${definition}`]: "export default {}\n",
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], ${options} vitehub: { host: "node" } })`,
      "package.json": pnpmManifest,
    })
    const before = await snapshot(root)
    const { exitCode, json } = await add(["queue", "--name", "jobs", "--no-install", "--yes"], root)
    expect(exitCode).toBe(3)
    expect(json.error?.code).toBe("SETUP_FILE_EXISTS")
    expect(await snapshot(root)).toEqual(before)
  })

  it.each(["cts", "cjs"])("rejects Vite suffix Definitions with .%s extensions", async (extension) => {
    const root = await createProject({
      [`src/jobs.queue.${extension}`]: "export default {}\n",
      "package.json": pnpmManifest,
      "vite.config.ts": viteConfig('{ host: "node" }'),
    })
    const before = await snapshot(root)
    expect((await add(["queue", "--name", "jobs", "--no-install", "--yes"], root)).exitCode).toBe(3)
    expect(await snapshot(root)).toEqual(before)
  })

  it.each([
    ["server/databases/main/index.ts", "main"],
    ["server/databases/team/main.ts", "team/main"],
  ])("writes the default Database beside the named Definition %s", async (definition, name) => {
    const root = await createProject({
      [definition]: `export default { name: ${JSON.stringify(name)} }\n`,
      "package.json": pnpmManifest,
      "vite.config.ts": viteConfig('{ host: "node" }'),
    })
    const { exitCode } = await add(["database", "--name", "default", "--no-install", "--yes"], root)

    expect(exitCode).toBe(0)
    expect(await readFile(join(root, "server/databases/default.ts"), "utf8")).toContain("defineDatabase({\n  schema: {")
  })

  it("names a named starter Database after its file", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig('{ host: "node" }') })
    expect((await add(["database", "--name", "analytics", "--no-install", "--yes"], root)).exitCode).toBe(0)
    expect(await readFile(join(root, "server/databases/analytics.ts"), "utf8")).toContain('defineDatabase({\n  name: "analytics",\n  schema: {')
  })

  it("refuses a starter that would be a second Definition of the same name", async () => {
    const root = await copyFixture("cloudflare")
    await writeFile(join(root, "src/welcome-email.queue.ts"), "export default {}\n")
    const before = await snapshot(root)

    for (const [args, file, starter] of [
      [["database", "--name", "default"], "src/database.ts", "server/databases/default.ts"],
      [["database", "--name", "main"], "src/database.ts", "server/databases/main.ts"],
      [["queue", "--name", "welcome-email"], "src/welcome-email.queue.ts", "server/queues/welcome-email.ts"],
    ] as const) {
      const { exitCode, json } = await add([...args, "--no-install", "--yes"], root)
      expect(exitCode, args.join(" ")).toBe(3)
      expect(json.error, args.join(" ")).toMatchObject({ code: "SETUP_FILE_EXISTS", message: `${file} already defines a ${args[0] === "queue" ? "Queue" : "Database"} Definition that conflicts with ${starter}, so the build would reject both.` })
    }
    expect(await snapshot(root)).toEqual(before)
  })
})
