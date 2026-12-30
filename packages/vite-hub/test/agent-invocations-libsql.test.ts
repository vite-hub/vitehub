import { ownModule } from "@vite-hub/internal/build/paths"
import { existsSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { agentInvocationsVitePlugin } from "../src/agent-invocations-vite.ts"
import { runConfigHook, runPluginHook, tempDir } from "./support/temp-dir.ts"

const packageRoot = resolve(import.meta.dirname, "..")
const libsqlModule = ownModule(import.meta.url, "internal/agent-invocations-libsql")
const agentRoot = resolve(packageRoot, "../agent")
const internalSource = resolve(packageRoot, "../internal/src")
type PackageExports = Record<string, { import?: string }>
const exportsOf = (root: string): PackageExports => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).exports
const viteHubExports = exportsOf(packageRoot)
const agentExports = exportsOf(agentRoot)
const valueImport = /^(?:import|export)\s+(?!type\s)(?:[^;"']*?\sfrom\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm

function withoutComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
}

function exportSource(root: string, exports: PackageExports, subpath: string): string | undefined {
  const target = exports[subpath]?.import
  return target ? join(root, target.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts")) : undefined
}

function sourceFile(specifier: string, importer?: string): string | undefined {
  if (specifier.startsWith(`${packageRoot}/`)) return specifier.replace(`${packageRoot}/dist/`, `${packageRoot}/src/`).replace(/\.js$/, ".ts")
  if (specifier.startsWith(`${agentRoot}/dist/`)) {
    const subpath = Object.entries(agentExports).find(([, target]) => target.import && join(agentRoot, target.import) === specifier)?.[0]
    return subpath ? exportSource(agentRoot, agentExports, subpath) : undefined
  }
  if (specifier.startsWith(".") && importer) return resolve(dirname(importer), specifier)
  if (specifier.startsWith("vite-hub/")) return exportSource(packageRoot, viteHubExports, `./${specifier.slice("vite-hub/".length)}`)
  if (specifier.startsWith("@vite-hub/agent/")) return exportSource(agentRoot, agentExports, `./${specifier.slice("@vite-hub/agent/".length)}`)
  if (specifier.startsWith("@vite-hub/internal/")) return join(internalSource, `${specifier.slice("@vite-hub/internal/".length)}.ts`)
}

function journalGraph(code: string): { files: Set<string>, packages: Set<string> } {
  const files = new Set<string>()
  const packages = new Set<string>()
  const visit = (specifier: string, importer?: string): void => {
    const file = sourceFile(specifier, importer)
    if (!file) {
      packages.add(specifier)
      return
    }
    if (files.has(file) || !existsSync(file)) return
    files.add(file)
    for (const match of withoutComments(readFileSync(file, "utf8")).matchAll(valueImport)) visit((match[1] ?? match[2])!, file)
  }
  for (const match of withoutComments(code).matchAll(valueImport)) visit((match[1] ?? match[2])!)
  return { files, packages }
}

async function generatedPlugin(options: { command: "build" | "serve", d1?: string, databaseUrl?: string, host: string }): Promise<string> {
  const root = await tempDir("vitehub-journal-libsql-")
  const plugin = agentInvocationsVitePlugin({
    database: false,
    ...(options.databaseUrl ? { default: { databaseUrl: options.databaseUrl } } : {}),
    host: options.host,
    resolveD1Binding: () => options.d1,
  })
  await runConfigHook(plugin, { root }, { command: options.command, mode: "production" })
  return await readFile(join(root, ".vitehub/nitro/agent/invocations.mjs"), "utf8")
}

describe("default Agent Invocation journal libSQL driver", () => {
  it("keeps libSQL out of the deferred journal runtime", () => {
    const { files, packages } = journalGraph('import "@vite-hub/agent/invocations/app"')
    expect(files).toContain(join(agentRoot, "src/invocations/default-core.ts"))
    expect(packages).not.toContain("@libsql/client")
  })

  it.each(["DB", undefined])("keeps libSQL out of a Cloudflare production build with D1 binding %s", async (d1) => {
    const generated = await generatedPlugin({ command: "build", d1, host: "cloudflare" })
    if (d1) expect(generated).toContain(`d1: { binding: "DB"`)
    const { files, packages } = journalGraph(generated)
    expect(files).toEqual(new Set([join(agentRoot, "src/invocations/install.ts")]))
    expect(packages).not.toContain("@libsql/client")
  })

  it.each([
    { command: "serve", host: "cloudflare" },
    { command: "build", databaseUrl: "libsql://journal.example.com", host: "cloudflare" },
    { command: "build", host: "node" },
    { command: "build", host: "vercel" },
  ] as const)("loads libSQL when the journal can select SQLite or libSQL: %j", async (options) => {
    const generated = await generatedPlugin(options)
    expect(generated).toContain(`libsql: () => import(${JSON.stringify(libsqlModule)})`)
    expect(journalGraph(generated).packages).toContain("@libsql/client")
  })
})

async function buildWarnings(options: { agents?: false, d1?: string, databaseUrl?: string, host: string }): Promise<string[]> {
  const root = await tempDir("vitehub-journal-warning-", options.agents === false ? undefined : {
    "server/agents/support.ts": `import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({ driver: { run: () => "done" } })\n`,
  })
  const plugin = agentInvocationsVitePlugin({
    database: false,
    ...(options.databaseUrl ? { default: { databaseUrl: options.databaseUrl } } : {}),
    host: options.host,
    resolveD1Binding: () => options.d1,
  })
  await runConfigHook(plugin, { root })
  const warnings: string[] = []
  await runPluginHook(plugin, "configResolved", [{ command: "build", root, logger: { info() {}, warn: (message: string) => warnings.push(message) }, plugins: [] }])
  return warnings
}

describe("default Agent Invocation journal build warning", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("warns when a Cloudflare build keeps the journal in Worker memory", async () => {
    const [warning] = await buildWarnings({ host: "cloudflare" })
    expect(warning).toContain("loses its records when the isolate stops")
    expect(warning).toContain("D1 binding on the `default` or only Database Definition")
    expect(warning).toContain("agent.invocations.databaseUrl")
  })

  it.each([
    { d1: "DB", host: "cloudflare" },
    { databaseUrl: "libsql://journal.example.com", host: "cloudflare" },
    { host: "node" },
  ])("does not warn when the journal keeps records: %j", async (options) => {
    expect(await buildWarnings(options)).toEqual([])
  })

  it("warns when the host has no persistent filesystem", async () => {
    const warnings = await buildWarnings({ host: "vercel" })
    expect(warnings).toEqual([expect.stringContaining("the vercel host has no persistent filesystem")])
    expect(warnings[0]).toContain("Set VITEHUB_AGENT_INVOCATIONS_DATABASE_URL to a remote libSQL URL")
  })

  it.each(["cloudflare", "vercel"])("does not warn on %s when the app has no Agent Definitions", async (host) => {
    expect(await buildWarnings({ agents: false, host })).toEqual([])
  })

  it("does not warn when the build env sets a remote journal URL", async () => {
    vi.stubEnv("VITEHUB_AGENT_INVOCATIONS_DATABASE_URL", "libsql://journal.example.com")
    expect(await buildWarnings({ host: "vercel" })).toEqual([])
  })

  it("still warns when the build env sets a local journal file", async () => {
    vi.stubEnv("VITEHUB_AGENT_INVOCATIONS_DATABASE_URL", "file:/tmp/agent-invocations.sqlite")
    expect(await buildWarnings({ host: "vercel" })).toEqual([expect.stringContaining("the vercel host has no persistent filesystem")])
  })
})
