import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { afterEach, describe, expect, it, vi } from "vitest"
import type { InlineConfig } from "vite"

import { createCliDiscoveryNitroCloser, viteCliProjectConfig } from "@vite-hub/internal/cli"

import { loadViteHubCliConfig } from "../src/internal/cli-config.ts"

type LoadNuxt = (options: { overrides?: Record<string, unknown> }) => Promise<{ close?: () => Promise<void>, options: { rootDir: string, vite?: InlineConfig } }>

const roots: string[] = []
const settled = new Date("2020-01-01T00:00:00Z")
const nuxtAppManifest = join(".nuxt", "manifest")
const cliOutput = join(".vitehub", "cli")

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

const vitehubOptions = `{
  host: "node",
  env: { server: { dryRun: env.boolean({ default: true }), theme: process.env.VITEHUB_DISCOVERY_TEST_THEME || "dev-theme" } },
  queue: true,
  realtime: true,
  workflow: true,
}`

const sources: Record<string, string> = {
  ".env.preview": "VITEHUB_DISCOVERY_TEST_THEME=preview-theme\n",
  "package.json": `{ "type": "module" }\n`,
  "server/queues/welcome-email.ts": `import { defineQueue } from "vite-hub/queue"\nexport default defineQueue<{ email: string }>({ handler: async () => {} })\n`,
  "server/realtime/docs.ts": `import { defineRealtime } from "vite-hub/realtime"\nexport default defineRealtime({})\n`,
  "server/workflows/onboard-user/01.create-user.ts": `export default async function createUser(input: { email: string }) {\n  return { email: input.email }\n}\n`,
}

const forms = {
  nitro: `import { nitro } from "nitro/vite"\nimport { vitehub } from "vite-hub"\nimport { env } from "vite-hub/env"\nexport default { plugins: [vitehub(${vitehubOptions}), nitro()] }\n`,
  nuxt: `import { env } from "vite-hub/env"\nexport default { modules: ["vite-hub/nuxt"], vitehub: ${vitehubOptions} }\n`,
}

async function createProject(form: keyof typeof forms) {
  const tmp = resolve(import.meta.dirname, "../.vitest-tmp")
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, `cli-discovery-writes-${form}-`))
  roots.push(root)
  for (const [file, source] of Object.entries({ ...sources, [form === "nuxt" ? "nuxt.config.ts" : "vite.config.ts"]: forms[form] })) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), source)
  }
  return root
}

async function projectFiles(root: string, directory = root): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : await projectFiles(root, path)
    return entry.isFile() ? [path] : []
  }))
  return files.flat()
}

async function settle(root: string) {
  await Promise.all((await projectFiles(root)).map(file => utimes(file, settled, settled)))
}

async function snapshot(root: string) {
  const files = (await projectFiles(root)).filter((file) => {
    const path = relative(root, file)
    return !path.startsWith(nuxtAppManifest) && !path.startsWith(cliOutput)
  })
  const entries = await Promise.all(files.map(async (file) => {
    const [contents, info] = await Promise.all([readFile(file), stat(file)])
    return [relative(root, file), `${createHash("sha256").update(contents).digest("hex")} ${info.mtimeMs}`] as const
  }))
  return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)))
}

async function startDevServer(inlineConfig: InlineConfig, _command: "build" | "serve", mode: string) {
  const { createServer } = await import("vite")
  const { root, ...rest } = inlineConfig
  Reflect.deleteProperty(rest, "vitehubCliDiscovery")
  const project = root && rest.configFile === undefined ? viteCliProjectConfig(root) : undefined
  const config: InlineConfig = project ? { ...rest, ...project, plugins: [...rest.plugins ?? [], ...project.plugins] } : { ...rest, root }
  const nitro = createCliDiscoveryNitroCloser()
  const server = await createServer({ ...config, logLevel: "silent", mode, plugins: [...config.plugins ?? [], nitro.plugin], server: { hmr: false, middlewareMode: true, ws: false } })
  try {
    return server.config
  }
  finally {
    await server.close()
    await nitro.close()
  }
}

async function loadDevServerNuxt(root: string): Promise<LoadNuxt> {
  const kit = await import(pathToFileURL(createRequire(join(root, "package.json")).resolve("nuxt/kit")).href) as { loadNuxt: LoadNuxt }
  return options => kit.loadNuxt({ ...options, overrides: { ...options.overrides, vitehubCliDiscovery: false } })
}

describe("CLI discovery preserves dev-owned files", () => {
  it.each(Object.keys(forms) as (keyof typeof forms)[])("leaves every file of a %s project that the dev server prepared unchanged", async (form) => {
    const root = await createProject(form)
    await loadViteHubCliConfig(root, "serve", undefined, {
      loadNuxt: form === "nuxt" ? await loadDevServerNuxt(root) : undefined,
      resolveViteConfig: startDevServer,
    })
    await settle(root)
    const before = await snapshot(root)

    await loadViteHubCliConfig(root, "serve")

    expect(await snapshot(root)).toEqual(before)
    expect(await readFile(join(root, cliOutput, "nitro/realtime/handler.ts"), "utf8")).toBeTruthy()
  }, 120_000)

  it("isolates Nuxt build and stage-specific discovery from dev output", async () => {
    vi.stubEnv("VITEHUB_DISCOVERY_TEST_THEME", undefined)
    const root = await createProject("nuxt")
    await loadViteHubCliConfig(root, "serve", undefined, {
      loadNuxt: await loadDevServerNuxt(root),
      resolveViteConfig: startDevServer,
    })
    await settle(root)
    const before = await snapshot(root)
    const devHandler = await readFile(join(root, ".vitehub/nitro/realtime/handler.ts"), "utf8")

    await loadViteHubCliConfig(root, "build")
    expect(await readFile(join(root, cliOutput, "nitro/realtime/handler.ts"), "utf8")).not.toBe(devHandler)
    expect((await snapshot(root))[join(".vitehub", "nitro/realtime/handler.ts")]).toBe(before[join(".vitehub", "nitro/realtime/handler.ts")])

    await loadViteHubCliConfig(root, "serve", "preview")
    expect(await readFile(join(root, cliOutput, "env/server.mjs"), "utf8")).toContain("preview-theme")
    expect((await snapshot(root))[join(".vitehub", "env/server.mjs")]).toBe(before[join(".vitehub", "env/server.mjs")])
  }, 120_000)
})
