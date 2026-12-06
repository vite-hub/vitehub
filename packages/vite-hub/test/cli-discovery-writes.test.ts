import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { afterEach, describe, expect, it } from "vitest"
import type { InlineConfig } from "vite"

import { createCliDiscoveryNitroCloser, viteCliProjectConfig } from "@vite-hub/internal/cli"

import { loadViteHubCliConfig } from "../src/internal/cli-config.ts"

type LoadNuxt = (options: { overrides?: Record<string, unknown> }) => Promise<{ close?: () => Promise<void>, options: { rootDir: string, vite?: InlineConfig } }>

const roots: string[] = []
const settled = new Date("2020-01-01T00:00:00Z")
const nuxtAppManifest = join(".nuxt", "manifest")

const ownRoots = [join(".vitehub", "cli"), join(".vitehub", "node-test")]

afterEach(async () => {
  Reflect.deleteProperty(process.env, "APP_NAME")
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, maxRetries: 3, recursive: true })))
})

const vitehubOptions = `{
  host: "node",
  env: { public: { appName: env({ default: "dev" }) }, server: { dryRun: env.boolean({ default: true }) } },
  queue: true,
  realtime: true,
  workflow: true,
}`

const sources: Record<string, string> = {
  ".env.preview": "APP_NAME=preview\n",
  "package.json": `{ "type": "module" }\n`,
  "server/queues/welcome-email.ts": `import { defineQueue } from "vite-hub/queue"\nexport default defineQueue<{ email: string }>({ handler: async () => {} })\n`,
  "server/realtime/docs.ts": `import { defineRealtime } from "vite-hub/realtime"\nexport default defineRealtime({})\n`,
  "server/workflows/onboard-user.ts": `import { defineWorkflow } from "vite-hub/workflow"\nexport default defineWorkflow<{ email: string }>({\n  async run(event, step) {\n    return await step.do("create user", async () => ({ email: event.payload.email }))\n  },\n})\n`,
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

async function snapshot(root: string, options: { declarations?: boolean } = {}) {
  const files = (await projectFiles(root)).filter((file) => {
    const path = relative(root, file)
    if (options.declarations === false && path.endsWith(".d.ts")) return false
    return !path.startsWith(nuxtAppManifest) && !ownRoots.some(own => path.startsWith(`${own}/`))
  })
  const entries = await Promise.all(files.map(async (file) => {
    const [contents, info] = await Promise.all([readFile(file), stat(file)])
    return [relative(root, file), `${createHash("sha256").update(contents).digest("hex")} ${info.mtimeMs}`] as const
  }))
  return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)))
}

async function startDevServer(inlineConfig: InlineConfig, command: "build" | "serve", mode: string) {
  const { root, ...rest } = inlineConfig
  Reflect.deleteProperty(rest, "vitehubCliDiscovery")
  return await startViteServer({ ...rest, root }, command, mode)
}

async function startNodeTestServer(inlineConfig: InlineConfig, command: "build" | "serve", mode: string) {
  return await startViteServer({ ...inlineConfig, vitehubNodeTest: true } as InlineConfig, command, mode)
}

async function startViteServer(inlineConfig: InlineConfig, _command: "build" | "serve", mode: string) {
  const { createServer } = await import("vite")
  const { root, ...rest } = inlineConfig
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

async function prepareAsDevServer(form: keyof typeof forms) {
  const root = await createProject(form)
  await loadViteHubCliConfig(root, "serve", undefined, {
    loadNuxt: form === "nuxt" ? await loadDevServerNuxt(root) : undefined,
    resolveViteConfig: startDevServer,
  })
  await settle(root)
  return root
}

const loads = {
  "a serve config": (root: string) => loadViteHubCliConfig(root, "serve"),
  "a build config, as `vitehub inspect routes` does": (root: string) => loadViteHubCliConfig(root, "build"),
  "the preview stage, as `vitehub env list --stage preview` does": (root: string) => loadViteHubCliConfig(root, "serve", "preview"),
}

const cases = (Object.keys(forms) as (keyof typeof forms)[]).flatMap(form => (Object.keys(loads) as (keyof typeof loads)[]).map(load => [form, load] as const))

describe("CLI discovery writes no files", () => {
  it("indexes generated Nitro declarations when the CLI prepares a clean project", async () => {
    const root = await createProject("nitro")

    await loadViteHubCliConfig(root, "serve")

    expect(await readFile(join(root, ".vitehub/types.d.ts"), "utf8")).toContain('/// <reference path="./nitro/standard-context-types.d.ts" />')
    expect(await readFile(join(root, ".vitehub/nitro/standard-context-types.d.ts"), "utf8")).toContain("import type")
    expect(await readFile(join(root, ".vitehub/cli/nitro/standard-context.mjs"), "utf8")).toContain("installStandardContext")
  }, 120_000)

  it.each(cases)("leaves every file of a %s project that the dev server prepared unchanged when the CLI resolves %s", async (form, load) => {
    const root = await prepareAsDevServer(form)
    const before = await snapshot(root)

    await loads[load](root)

    expect(await snapshot(root)).toEqual(before)
  }, 120_000)

  it.each(Object.keys(forms) as (keyof typeof forms)[])("gives the Node test runner of a %s project its own current Workflow registry and leaves the dev server's generated code unchanged", async (form) => {
    const root = await prepareAsDevServer(form)
    await writeFile(join(root, "server/workflows/send-digest.ts"), "import { defineWorkflow } from \"vite-hub/workflow\"\nexport default defineWorkflow({\n  async run(event, step) {\n    return await step.do(\"send\", async () => ({ sent: true }))\n  },\n})\n")
    const before = await snapshot(root, { declarations: false })

    await loadViteHubCliConfig(root, "serve", "test", { nodeTest: true, resolveViteConfig: startNodeTestServer })

    expect(await snapshot(root, { declarations: false })).toEqual(before)
    expect(await readFile(join(root, ".vitehub/node-test/nitro/workflow/dev-registry.mjs"), "utf8")).toContain("send-digest")
  }, 120_000)
})
