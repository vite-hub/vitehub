import { ownModule } from "@vite-hub/internal/build/paths"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { agentInvocationsVitePlugin } from "../src/agent-invocations-vite.ts"

const packageRoot = resolve(import.meta.dirname, "..")
const libsqlModule = ownModule(import.meta.url, "internal/agent-invocations-libsql")
const agentRoot = resolve(packageRoot, "../agent")
const internalSource = resolve(packageRoot, "../internal/src")
type PackageExports = Record<string, { import?: string }>
const exportsOf = (root: string): PackageExports => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).exports
const viteHubExports = exportsOf(packageRoot)
const agentExports = exportsOf(agentRoot)
// A static `import` or `export ... from` that is not type-only, or a dynamic `import()` with a literal specifier.
const valueImport = /^(?:import|export)\s+(?!type\s)(?:[^;"']*?\sfrom\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm

function withoutComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
}

function exportSource(root: string, exports: PackageExports, subpath: string): string | undefined {
  const target = exports[subpath]?.import
  return target ? join(root, target.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts")) : undefined
}

/** The source file of a relative, `vite-hub/*`, `@vite-hub/agent/*`, or `@vite-hub/internal/*` specifier. */
function sourceFile(specifier: string, importer?: string): string | undefined {
  if (specifier.startsWith(`${packageRoot}/`)) return specifier.replace(`${packageRoot}/dist/`, `${packageRoot}/src/`).replace(/\.js$/, ".ts")
  // The generated plugin imports `@vite-hub/agent/invocations/app` by the path that vite-hub resolves.
  if (specifier.startsWith(`${agentRoot}/dist/`)) {
    const subpath = Object.entries(agentExports).find(([, target]) => target.import && join(agentRoot, target.import) === specifier)?.[0]
    return subpath ? exportSource(agentRoot, agentExports, subpath) : undefined
  }
  if (specifier.startsWith(".") && importer) return resolve(dirname(importer), specifier)
  if (specifier.startsWith("vite-hub/")) return exportSource(packageRoot, viteHubExports, `./${specifier.slice("vite-hub/".length)}`)
  if (specifier.startsWith("@vite-hub/agent/")) return exportSource(agentRoot, agentExports, `./${specifier.slice("@vite-hub/agent/".length)}`)
  if (specifier.startsWith("@vite-hub/internal/")) return join(internalSource, `${specifier.slice("@vite-hub/internal/".length)}.ts`)
}

/**
 * The files and packages that the default journal plugin can load through static and dynamic imports. A bundler
 * keeps every one of them in the output, and workerd compiles every module of a Worker when an isolate starts.
 */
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

/** The journal plugin that the Agent Invocations Vite plugin generates for a host and command. */
async function generatedPlugin(options: { command: "build" | "serve", d1?: string, databaseUrl?: string, host: string }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-journal-libsql-"))
  try {
    const plugin = agentInvocationsVitePlugin({
      database: false,
      ...(options.databaseUrl ? { default: { databaseUrl: options.databaseUrl } } : {}),
      host: options.host,
      resolveD1Binding: () => options.d1,
    })
    const configHook = plugin.config
    if (!configHook) throw new TypeError("Expected an Agent Invocations config hook.")
    const configHandler = "handler" in configHook ? configHook.handler : configHook
    await Reflect.apply(configHandler, {}, [{ root }, { command: options.command, mode: "production" }])
    return await readFile(join(root, ".vitehub/nitro/agent/invocations.mjs"), "utf8")
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

describe("default Agent Invocation journal libSQL driver", () => {
  it.each(["DB", undefined])("keeps libSQL out of a Cloudflare production build with D1 binding %s", async (d1) => {
    const generated = await generatedPlugin({ command: "build", d1, host: "cloudflare" })
    if (d1) expect(generated).toContain(`d1: { binding: "DB"`)
    const { files, packages } = journalGraph(generated)
    expect(files).toContain(join(agentRoot, "src/invocations/default-core.ts"))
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

async function buildWarnings(options: { d1?: string, databaseUrl?: string, host: string }): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-journal-warning-"))
  try {
    const plugin = agentInvocationsVitePlugin({
      database: false,
      ...(options.databaseUrl ? { default: { databaseUrl: options.databaseUrl } } : {}),
      host: options.host,
      resolveD1Binding: () => options.d1,
    })
    const configHook = plugin.config
    const resolvedHook = plugin.configResolved
    if (!configHook || !resolvedHook) throw new TypeError("Expected Agent Invocations config hooks.")
    await Reflect.apply("handler" in configHook ? configHook.handler : configHook, {}, [{ root }, { command: "build", mode: "production" }])
    const warnings: string[] = []
    await Reflect.apply("handler" in resolvedHook ? resolvedHook.handler : resolvedHook, {}, [{ command: "build", root, logger: { info() {}, warn: (message: string) => warnings.push(message) }, plugins: [] }])
    return warnings
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

describe("default Agent Invocation journal build warning", () => {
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

  it("does not warn when the build env sets a remote journal URL", async () => {
    vi.stubEnv("VITEHUB_AGENT_INVOCATIONS_DATABASE_URL", "libsql://journal.example.com")
    try {
      expect(await buildWarnings({ host: "vercel" })).toEqual([])
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("still warns when the build env sets a local journal file", async () => {
    vi.stubEnv("VITEHUB_AGENT_INVOCATIONS_DATABASE_URL", "file:/tmp/agent-invocations.sqlite")
    try {
      expect(await buildWarnings({ host: "vercel" })).toEqual([expect.stringContaining("the vercel host has no persistent filesystem")])
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})
