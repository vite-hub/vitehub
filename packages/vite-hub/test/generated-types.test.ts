import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { runInNewContext } from "node:vm"

import { afterEach, describe, expect, it, vi } from "vitest"

const generatedHandlerReadGate = vi.hoisted<{
  path: string | undefined
  blockAtRead: number
  error: Error | undefined
  reads: number
  started: (() => void) | undefined
  wait: Promise<void> | undefined
}>(() => ({
  path: undefined,
  blockAtRead: 2,
  error: undefined,
  reads: 0,
  started: undefined,
  wait: undefined,
}))

const generatedTypeDirectoryReadGate = vi.hoisted<{
  error: Error | undefined
  failedPath: string | undefined
  paths: string[]
}>(() => ({
  error: undefined,
  failedPath: undefined,
  paths: [],
}))

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...fs,
    async readdir(...args: Parameters<typeof fs.readdir>) {
      const path = String(args[0])
      if (!generatedTypeDirectoryReadGate.failedPath
        && generatedTypeDirectoryReadGate.error
        && generatedTypeDirectoryReadGate.paths.includes(path)) {
        generatedTypeDirectoryReadGate.failedPath = path
        throw generatedTypeDirectoryReadGate.error
      }
      return fs.readdir(...args)
    },
    async readFile(...args: Parameters<typeof fs.readFile>) {
      if (String(args[0]) === generatedHandlerReadGate.path) {
        generatedHandlerReadGate.reads += 1
        if (generatedHandlerReadGate.reads === generatedHandlerReadGate.blockAtRead) {
          generatedHandlerReadGate.started?.()
          await generatedHandlerReadGate.wait
          if (generatedHandlerReadGate.error) throw generatedHandlerReadGate.error
        }
      }
      return fs.readFile(...args)
    },
  }
})

import { VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { hubAuth } from "@vite-hub/auth/vite"
import { hubSource, mergeGeneratedSourceNitroConfig, prepareSourceGeneration, toRuntimeModuleSpecifier, toTypeModuleSpecifier } from "@vite-hub/source/vite"

import { viteHubTypesPlugin } from "../src/internal/types.ts"

import type { ViteHubCliContext, ViteHubCliContributingPlugin } from "@vite-hub/internal/cli"
import type { Plugin } from "vite"

const tempDirectories: string[] = []

const frameworkImports = { contentImportBase: "vite-hub/content", importBase: "vite-hub/source" }

/** The Source plugins as `vitehub()` composes them: generated code imports `vite-hub/*`. */
function frameworkHubSource(options: Parameters<typeof hubSource>[0] = {}) {
  const source = hubSource({ ...frameworkImports, ...options })
  return [source, viteHubTypesPlugin({ prepareSources: source.api.prepareSources })] as const
}

function prepareFrameworkSourceGeneration(options: Parameters<typeof prepareSourceGeneration>[0]) {
  return prepareSourceGeneration({ ...frameworkImports, ...options })
}

async function createNestedProject() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-generated-types-"))
  tempDirectories.push(root)
  await Promise.all([
    mkdir(join(root, "frontend"), { recursive: true }),
    mkdir(join(root, ".vitehub/env"), { recursive: true }),
    mkdir(join(root, ".vitehub/data/blob"), { recursive: true }),
    mkdir(join(root, ".vitehub/sandbox-task/runtime"), { recursive: true }),
    mkdir(join(root, ".vitehub/types"), { recursive: true }),
    writeFile(join(root, "package.json"), JSON.stringify({ name: "generated-types-test" })),
  ])
  return { root, viteRoot: join(root, "frontend") }
}

function collectionModule(name: string): string {
  return [
    `export const ${name} = {`,
    `  access: "public" as const,`,
    `  async page() { return { items: [], nextCursor: null } },`,
    `  async parseQuery(input: object) { return input },`,
    `}`,
    ``,
  ].join("\n")
}

/** Counts evaluations of the server/content.ts fixture. */
const contentEvaluations = "__vitehubContentEvaluations"

function contentModule(): string {
  return [
    `Reflect.set(globalThis, ${JSON.stringify(contentEvaluations)}, (Reflect.get(globalThis, ${JSON.stringify(contentEvaluations)}) ?? 0) + 1)`,
    `export default {`,
    `  async handler(request: Request) {`,
    `    return Response.json({`,
    `      aborted: request.signal.aborted,`,
    `      body: await request.text(),`,
    `      header: request.headers.get("x-content-test"),`,
    `      method: request.method,`,
    `      url: request.url,`,
    `    })`,
    `  },`,
    `}`,
    ``,
  ].join("\n")
}

function configResolved(plugin: Plugin) {
  // SAFETY: This fixture invokes the documented Vite configResolved hook signature.
  return plugin.configResolved as unknown as (config: {
    auth?: false | Record<string, never>
    nitro?: Record<string, unknown>
    plugins?: Plugin[]
    root: string
    [VITEHUB_PROJECT_ROOT]?: string
    [VITEHUB_SERVER_DIRS]?: string[]
  }) => Promise<void>
}

function sourcePlugin() {
  return hubSource({
    contentImportBase: "vite-hub/content",
    importBase: "vite-hub/source",
  })
}

type ConfigHookInput = {
  base?: string
  define?: Record<string, string>
  nitro?: Record<string, unknown>
  root?: string
  [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean
  [VITEHUB_PROJECT_ROOT]?: string
  [VITEHUB_SERVER_DIRS]?: string[]
}

function config(plugin: Plugin) {
  const hook = plugin.config instanceof Function ? plugin.config : plugin.config?.handler
  // SAFETY: This fixture invokes the documented Vite config hook signature.
  const configHook = hook as (config: ConfigHookInput, env: { command: "build" | "serve", mode: string }) => Promise<{
    define?: Record<string, string>
    nitro?: Record<string, unknown>
  } | void>
  // Vite always passes the config env; Source reads `command` since #2627.
  return (viteConfig: ConfigHookInput) => configHook(viteConfig, { command: "serve", mode: "development" })
}

function buildStart(plugin: Plugin) {
  if (plugin.buildStart && !(plugin.buildStart instanceof Function)) {
    // SAFETY: This fixture invokes the documented Vite buildStart hook signature.
    return plugin.buildStart.handler as () => Promise<void>
  }
  // SAFETY: This fixture invokes the documented Vite buildStart hook signature.
  return plugin.buildStart as () => Promise<void>
}

function buildEnd(plugin: Plugin) {
  if (plugin.buildEnd && !(plugin.buildEnd instanceof Function)) {
    // SAFETY: This fixture invokes the documented Vite buildEnd hook signature.
    return plugin.buildEnd.handler as () => Promise<void>
  }
  // SAFETY: This fixture invokes the documented Vite buildEnd hook signature.
  return plugin.buildEnd as () => Promise<void>
}

interface TestPluginEnvironment {
  id: symbol
}

function closeBundle(plugin: Plugin, environment: TestPluginEnvironment) {
  if (plugin.closeBundle && !(plugin.closeBundle instanceof Function)) {
    const hook = plugin.closeBundle.handler
    return () => {
      // SAFETY: This fixture invokes the documented Vite closeBundle hook with its owning environment.
      return hook.call({ environment } as never)
    }
  }
  // SAFETY: This fixture invokes the documented Vite closeBundle hook signature.
  return () => (plugin.closeBundle as (() => Promise<void> | void)).call({ environment })
}

function configureServer(
  plugin: Plugin,
  options: { restartReplacesEnvironments?: (restartCall: number) => boolean } = {},
) {
  const configureServer = plugin.configureServer
  const rawHook = configureServer instanceof Function ? configureServer : configureServer?.handler
  if (!rawHook) throw new TypeError("Expected a configureServer hook.")
  type TestViteServer = {
    config: {
      logger: { error: (message: string) => void }
      root?: string
      [VITEHUB_PROJECT_ROOT]?: string
    }
    environments: Record<string, TestPluginEnvironment>
    restart: () => Promise<void>
    watcher: {
      add: (paths: string[]) => void
      on: (event: string, callback: (file: string) => void) => void
    }
  }
  return (server: Omit<TestViteServer, "environments">) => {
    const environment = { id: Symbol("test-plugin-environment") }
    const viteServer = { ...server, environments: { client: environment } }
    const restart = viteServer.restart
    let restartCall = 0
    viteServer.restart = async () => {
      restartCall += 1
      await restart()
      if (options.restartReplacesEnvironments?.(restartCall) ?? true) {
        viteServer.environments = { ...viteServer.environments }
      }
    }
    // SAFETY: This fixture supplies the watcher and restart fields used by the Source plugin.
    rawHook.call({} as never, viteServer as never)
    return environment
  }
}

function prepareFeature(plugin: Plugin & ViteHubCliContributingPlugin) {
  const contributor = plugin.vitehub?.cli
  if (!contributor || contributor instanceof Function) throw new TypeError("Expected static CLI metadata.")
  const feature = contributor.namespaces
    .find(namespace => namespace.name === "types")
    ?.features.find(candidate => candidate.name === "prepare")
  if (!feature) throw new TypeError("Expected the types prepare feature.")
  return feature
}

function contributesCli(plugin: Plugin): plugin is Plugin & ViteHubCliContributingPlugin {
  return "vitehub" in plugin
}

afterEach(async () => {
  generatedHandlerReadGate.path = undefined
  generatedHandlerReadGate.blockAtRead = 2
  generatedHandlerReadGate.error = undefined
  generatedHandlerReadGate.reads = 0
  generatedHandlerReadGate.started = undefined
  generatedHandlerReadGate.wait = undefined
  generatedTypeDirectoryReadGate.error = undefined
  generatedTypeDirectoryReadGate.failedPath = undefined
  generatedTypeDirectoryReadGate.paths = []
  await Promise.all(tempDirectories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

describe("framework generated types", () => {
  it("defines the Collection client base URL for plain Vite", async () => {
    const { viteRoot } = await createNestedProject()
    const viteConfig = {
      base: "/portal/",
      define: { EXISTING: "true" },
      root: viteRoot,
    }

    const contribution = await config(sourcePlugin())(viteConfig)

    expect(viteConfig.define).toEqual({ EXISTING: "true" })
    expect({ ...viteConfig.define, ...contribution?.define }).toEqual({
      EXISTING: "true",
      __VITEHUB_APP_BASE_URL__: JSON.stringify("/portal/"),
    })
  })

  it.each([undefined, "", "./", "../", "https://cdn.example.com/", "//cdn.example.com/"])(
    "normalizes the non-root-relative Vite base %j to the application origin",
    async base => {
      const { viteRoot } = await createNestedProject()
      const viteConfig = { base, root: viteRoot }

      const contribution = await config(sourcePlugin())(viteConfig)

      expect(contribution).toMatchObject({
        define: { __VITEHUB_APP_BASE_URL__: JSON.stringify("/") },
      })
    },
  )

  it("normalizes POSIX and Windows Collection files to ESM file URLs", () => {
    expect(toRuntimeModuleSpecifier("/repo/server/collections/meals.ts")).toBe(
      "file:///repo/server/collections/meals.ts",
    )
    expect(toRuntimeModuleSpecifier(String.raw`C:\repo\server\collections\meals.ts`)).toBe(
      "file:///C:/repo/server/collections/meals.ts",
    )
    expect(toTypeModuleSpecifier(String.raw`C:\repo\server\collections\meals.ts`)).toBe(
      "C:/repo/server/collections/meals.ts",
    )
  })

  it("writes a sorted self-excluding entry at the ViteHub project root", async () => {
    const { root, viteRoot } = await createNestedProject()
    await Promise.all([
      mkdir(join(root, ".vitehub/sandbox-task/.runtime-generations/current"), { recursive: true }),
      mkdir(join(root, ".vitehub/workflow/sources/0"), { recursive: true }),
      mkdir(join(root, ".vitehub/workflow-generations/one/sources/0"), { recursive: true }),
      mkdir(join(root, ".vitehub/cli/env"), { recursive: true }),
      mkdir(join(root, ".vitehub/test"), { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(root, ".vitehub/types/custom.d.ts"), 'declare module "custom-module" {}\n'),
      writeFile(join(root, ".vitehub/env/env.d.ts"), "interface ImportMetaEnv {}\n"),
      writeFile(join(root, ".vitehub/data/blob/upload.d.ts"), "invalid uploaded declaration\n"),
      writeFile(join(root, ".vitehub/workflow/sources/0/stale.d.ts"), "invalid retained declaration\n"),
      writeFile(join(root, ".vitehub/workflow-generations/one/sources/0/stale.d.ts"), "invalid generation declaration\n"),
      writeFile(join(root, ".vitehub/cli/env/server.d.ts"), 'declare module "#vitehub/env/server" {}\n'),
      writeFile(join(root, ".vitehub/test/workflow.d.ts"), 'declare module "vite-hub/workflow" {}\n'),
      writeFile(join(root, ".vitehub/sandbox-task/.runtime-generations/current/sandbox-task.d.ts"), 'declare module "#vitehub/sandbox-task" {}\n'),
      writeFile(join(root, ".vitehub/types.d.ts"), "stale self reference\n"),
    ])
    await rm(join(root, ".vitehub/sandbox-task/runtime"), { recursive: true })
    await symlink(".runtime-generations/current", join(root, ".vitehub/sandbox-task/runtime"), "dir")

    const plugin = viteHubTypesPlugin()
    await configResolved(plugin)({ root: viteRoot })

    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toBe(
      [
        `/// <reference path="./env/env.d.ts" />`,
        `/// <reference path="./sandbox-task/runtime/sandbox-task.d.ts" />`,
        `/// <reference path="./types/custom.d.ts" />`,
        ``,
        `export {}`,
        ``,
      ].join("\n"),
    )
    await expect(readFile(join(viteRoot, ".vitehub/types.d.ts"), "utf8")).rejects.toThrow()
  })

  it("clears declarations from disabled plugins before collecting generated types", async () => {
    const { root, viteRoot } = await createNestedProject()
    const workflowTypes = join(root, ".vitehub/workflow.d.ts")
    await writeFile(workflowTypes, 'import "../server/workflows/removed-step.ts"\n')
    await writeFile(join(root, ".vitehub/env/env.d.ts"), "interface ImportMetaEnv {}\n")
    await configResolved(viteHubTypesPlugin())({ root: viteRoot })
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain("./workflow.d.ts")

    const plugin = viteHubTypesPlugin({ disabledTypeFiles: ["workflow.d.ts"] })
    await config(plugin)({ root: viteRoot })
    await configResolved(plugin)({ root: viteRoot })

    await expect(readFile(workflowTypes, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    const entry = await readFile(join(root, ".vitehub/types.d.ts"), "utf8")
    expect(entry).not.toContain("workflow.d.ts")
    expect(entry).toContain("./env/env.d.ts")
    await expect(readFile(join(root, ".vitehub/env/env.d.ts"), "utf8")).resolves.toBe("interface ImportMetaEnv {}\n")
  })

  it("ignores directory symlinks that revisit a generated type directory", async () => {
    const { root, viteRoot } = await createNestedProject()
    const generatedTypes = join(root, ".vitehub/types")
    await mkdir(join(generatedTypes, "cycle"), { recursive: true })
    await writeFile(join(generatedTypes, "cycle/local.d.ts"), "interface LocalType {}\n")
    await symlink("..", join(generatedTypes, "cycle/current"), "dir")

    const plugin = viteHubTypesPlugin()
    await configResolved(plugin)({ root: viteRoot })

    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toBe(
      [
        `/// <reference path="./types/cycle/local.d.ts" />`,
        ``,
        `export {}`,
        ``,
      ].join("\n"),
    )
  })

  it("includes a live alias after another alias disappears during traversal", async () => {
    const { root, viteRoot } = await createNestedProject()
    const generatedTypes = join(root, ".vitehub/types")
    const generation = join(generatedTypes, ".type-generations/current")
    const firstAlias = join(generatedTypes, "first")
    const secondAlias = join(generatedTypes, "second")
    await mkdir(generation, { recursive: true })
    await writeFile(join(generation, "local.d.ts"), "interface LocalType {}\n")
    await Promise.all([
      symlink(".type-generations/current", firstAlias, "dir"),
      symlink(".type-generations/current", secondAlias, "dir"),
    ])
    generatedTypeDirectoryReadGate.paths = [firstAlias, secondAlias]
    generatedTypeDirectoryReadGate.error = Object.assign(new Error("alias replaced"), { code: "ENOENT" })

    const plugin = viteHubTypesPlugin()
    await configResolved(plugin)({ root: viteRoot })

    const failedAlias = generatedTypeDirectoryReadGate.failedPath
    expect(failedAlias).toBeDefined()
    const liveAlias = failedAlias === firstAlias ? "second" : "first"
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain(
      `./types/${liveAlias}/local.d.ts`,
    )
  })

  it("ignores a cross-realm missing alias during traversal", async () => {
    const { root, viteRoot } = await createNestedProject()
    const generatedTypes = join(root, ".vitehub/types")
    const missingAlias = join(generatedTypes, "missing")
    await mkdir(missingAlias, { recursive: true })
    generatedTypeDirectoryReadGate.paths = [missingAlias]
    generatedTypeDirectoryReadGate.error = runInNewContext("Object.assign(new Error('alias replaced'), { code: 'ENOENT' })") as Error

    const plugin = viteHubTypesPlugin()
    await expect(configResolved(plugin)({ root: viteRoot })).resolves.toBeUndefined()
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toBe("export {}\n")
  })

  it("refreshes build output and exposes the prepare lifecycle", async () => {
    const { root, viteRoot } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await Promise.all([
      writeFile(join(root, ".vitehub/types/env.d.ts"), "interface ImportMetaEnv {}\n"),
      writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals")),
    ])

    const plugin = viteHubTypesPlugin()
    await configResolved(plugin)({ root: viteRoot })
    await writeFile(join(root, ".vitehub/types/workspace.d.ts"), 'declare module "#vitehub/workspace" {}\n')
    await buildEnd(plugin)()

    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain("./types/workspace.d.ts")

    await rm(join(root, ".vitehub/types.d.ts"))
    const stdout = { write: vi.fn() }
    const rawContext: unknown = {
      rootDir: viteRoot,
      stdout,
    }
    // SAFETY: The feature uses only the rootDir and stdout fields supplied by this focused fixture.
    const context = rawContext as ViteHubCliContext
    await prepareFeature(viteHubTypesPlugin()).run([], context)

    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain("./types/env.d.ts")
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain("./types/source/collections.d.ts")
    await expect(readFile(join(root, ".vitehub/types/source/collections.d.ts"), "utf8")).resolves.toContain(
      `"meals": typeof import(${JSON.stringify(join(root, "server/collections/meals.ts"))})["meals"]`,
    )
    expect(stdout.write).toHaveBeenCalledWith("types: prepared .vitehub/types.d.ts\n")
  })

  it("uses configured server directories during CLI preparation", async () => {
    const { root, viteRoot } = await createNestedProject()
    const serverDir = join(root, "api")
    await mkdir(join(serverDir, "collections"), { recursive: true })
    await writeFile(join(serverDir, "collections/meals.ts"), collectionModule("meals"))

    const plugin = viteHubTypesPlugin()
    await configResolved(plugin)({ root: viteRoot, [VITEHUB_SERVER_DIRS]: [serverDir] })
    const rawContext: unknown = { rootDir: viteRoot, stdout: { write: vi.fn() } }
    // SAFETY: The feature uses only the rootDir and stdout fields supplied by this focused fixture.
    const context = rawContext as ViteHubCliContext
    await prepareFeature(plugin).run([], context)

    await expect(readFile(join(root, ".vitehub/types/source/collections.d.ts"), "utf8")).resolves.toContain(
      JSON.stringify(join(serverDir, "collections/meals.ts")),
    )
  })

  it("binds the framework Source plugin to framework imports", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await Promise.all([
      writeFile(join(root, "server/content.ts"), contentModule()),
      writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals")),
    ])

    const [source, types] = frameworkHubSource()
    await configResolved(source!)({ root })
    await configResolved(types!)({ root })

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toContain(
      'from "vite-hub/source/server"',
    )
    await expect(readFile(join(root, ".vitehub/content/route.mjs"), "utf8")).resolves.toContain(
      'from "vite-hub/content"',
    )
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain(
      `./types/source/collections.d.ts`,
    )
  })

  it("binds direct framework Source preparation to framework imports", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))

    await prepareFrameworkSourceGeneration({ projectRoot: root })

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toContain(
      'from "vite-hub/source/server"',
    )
  })

  it("binds the owner Source plugin to the owner Content import", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "server/content.ts"), contentModule())

    await hubSource().api.prepareSources({ projectRoot: root })

    await expect(readFile(join(root, ".vitehub/content/route.mjs"), "utf8")).resolves.toContain(
      'from "@vite-hub/content"',
    )
  })

  it("preserves a custom framework import base during CLI preparation", async () => {
    const { root, viteRoot } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))

    const [source, types] = frameworkHubSource({ importBase: "custom-source" })
    await configResolved(source!)({ root: viteRoot })
    await configResolved(types!)({ root: viteRoot })
    const rawContext: unknown = { rootDir: viteRoot, stdout: { write: vi.fn() } }
    // SAFETY: The feature uses only the rootDir and stdout fields supplied by this focused fixture.
    const context = rawContext as ViteHubCliContext
    if (!types || !contributesCli(types)) throw new TypeError("Expected a CLI-contributing types plugin.")
    await prepareFeature(types).run([], context)

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toContain(
      'from "custom-source/server"',
    )
  })

  it("registers server Collections by filename", async () => {
    const { root, viteRoot } = await createNestedProject()
    await Promise.all([
      mkdir(join(root, "server/collections/admin"), { recursive: true }),
      mkdir(join(root, "server/collections/*"), { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(root, "server/collections/*/specials.ts"), collectionModule("specials")),
      writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals")),
      writeFile(join(root, "server/collections/admin/history.ts"), collectionModule("history")),
    ])

    const plugin = sourcePlugin()
    await configResolved(plugin)({ root: viteRoot })
    const handlers = await plugin.api.prepareSources({ projectRoot: root })
    await viteHubTypesPlugin().api.prepareTypes({ projectRoot: root })

    await expect(readFile(join(root, ".vitehub/types/source/collections.d.ts"), "utf8")).resolves.toBe(
      [
        `declare global {`,
        `  interface ViteHubCollectionMap {`,
        `    "*/specials": typeof import(${JSON.stringify(join(root, "server/collections/*/specials.ts"))})["specials"]`,
        `    "admin/history": typeof import(${JSON.stringify(join(root, "server/collections/admin/history.ts"))})["history"]`,
        `    "meals": typeof import(${JSON.stringify(join(root, "server/collections/meals.ts"))})["meals"]`,
        `  }`,
        `}`,
        ``,
        `export {}`,
        ``,
      ].join("\n"),
    )
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain(`./types/source/collections.d.ts`)
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.not.toContain(`./source/collections.d.ts`)
    expect(handlers).toEqual([
      {
        handler: join(root, ".vitehub/source/routes/*/specials.mjs"),
        method: "get",
        route: "/api/%2A/specials",
      },
      {
        handler: join(root, ".vitehub/source/routes/admin/history.mjs"),
        method: "get",
        route: "/api/admin/history",
      },
      {
        handler: join(root, ".vitehub/source/routes/meals.mjs"),
        method: "get",
        route: "/api/meals",
      },
    ])
    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toBe(
      [
        `import { defineCollectionHandler } from "vite-hub/source/server"`,
        `import { meals as collection } from ${JSON.stringify(pathToFileURL(join(root, "server/collections/meals.ts")).href)}`,
        ``,
        `export default defineCollectionHandler(collection)`,
        ``,
      ].join("\n"),
    )
  })

  it("passes Auth's authorizer to generated Collection routes when Auth is enabled", async () => {
    const { root, viteRoot } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))

    await writeFile(join(root, "server/auth.ts"), "import { defineAuth } from '@vite-hub/auth'\nexport default defineAuth({ appName: 'ViteHub' })\n")
    const auth = hubAuth()
    await configResolved(auth)({ root })
    const [source] = frameworkHubSource({ auth: true })
    await configResolved(source!)({ plugins: [auth], root: viteRoot })
    await (source as ReturnType<typeof sourcePlugin>).api.prepareSources({ projectRoot: root })

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toBe(
      [
        `import { defineCollectionHandler } from "vite-hub/source/server"`,
        `import { withAuthorization } from "#vitehub/auth/server"`,
        `import { meals as collection } from ${JSON.stringify(pathToFileURL(join(root, "server/collections/meals.ts")).href)}`,
        ``,
        `export default defineCollectionHandler(collection, { withAuthorization })`,
        ``,
      ].join("\n"),
    )
  })

  it.each(["server/auth.ts", "server.auth.ts"])("fails closed until standalone Auth discovery finds %s", async (authPath) => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))
    const auth = hubAuth()
    await configResolved(auth)({ root })
    const source = hubSource({ auth: true })
    await config(source)({ root })
    await configResolved(source)({ plugins: [auth], root })
    const route = join(root, ".vitehub/source/routes/meals.mjs")
    await expect(readFile(route, "utf8")).resolves.not.toContain("withAuthorization")

    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    configureServer(source)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })
    const definition = join(root, authPath)
    await writeFile(definition, "import { defineAuth } from '@vite-hub/auth'\nexport default defineAuth({ appName: 'ViteHub' })\n")
    await listeners.get("add")?.(definition)
    await expect(readFile(route, "utf8")).resolves.toContain("withAuthorization")

    await rm(definition)
    await listeners.get("unlink")?.(definition)
    await expect(readFile(route, "utf8")).resolves.not.toContain("withAuthorization")
    await source.api.prepareSources({ projectRoot: root })
    await expect(readFile(route, "utf8")).resolves.not.toContain("withAuthorization")

    await writeFile(definition, "import { defineAuth } from '@vite-hub/auth'\nexport default defineAuth({ appName: 'ViteHub' })\n")
    await configResolved(source)({ plugins: [], root })
    await expect(readFile(route, "utf8")).resolves.not.toContain("withAuthorization")
  })

  it("serves server/content.ts through the Comark Content runtime", async () => {
    const { root } = await createNestedProject()
    await Promise.all([
      mkdir(join(root, "server"), { recursive: true }),
      symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir"),
    ])
    await writeFile(join(root, "server/content.ts"), contentModule())

    const plugin = sourcePlugin()
    expect(plugin.api.getContentDefinition(root)).toBeUndefined()
    const handlers = await plugin.api.prepareSources({ projectRoot: root })

    expect(handlers).toEqual([{
      handler: join(root, ".vitehub/content/preview.mjs"),
      plugin: true,
    }, {
      handler: join(root, ".vitehub/content/types.mjs"),
      plugin: true,
    }, {
      handler: join(root, ".vitehub/content/route.mjs"),
      route: "/api/content/**",
    }])
    // Agents receive this file's default export as the content primitive.
    expect(plugin.api.getContentDefinition(root)).toEqual({ handler: join(root, "server/content.ts") })
    await expect(readFile(join(root, ".vitehub/content/route.mjs"), "utf8")).resolves.toBe(
      [
        `import { defineContentHandler } from "vite-hub/content"`,
        `import content from ${JSON.stringify(pathToFileURL(join(root, "server/content.ts")).href)}`,
        ``,
        `export default defineContentHandler(content)`,
        ``,
      ].join("\n"),
    )
    await expect(readFile(join(root, ".vitehub/content/preview.mjs"), "utf8")).resolves.toBe(
      [
        `import { defineContentPreviewPlugin } from "vite-hub/content/preview"`,
        ``,
        `export default defineContentPreviewPlugin(() => import(${JSON.stringify(pathToFileURL(join(root, "server/content.ts")).href)}).then(module => module.default))`,
        ``,
      ].join("\n"),
    )
    Reflect.deleteProperty(globalThis, contentEvaluations)
    const previewModule: unknown = await import(pathToFileURL(handlers[0]!.handler).href)
    const previewPlugin = Reflect.get(Object(previewModule), "default")
    if (!(previewPlugin instanceof Function)) throw new TypeError("Expected a generated Content preview plugin.")
    // The plugin wraps Nitro's fetch entry; a request without the preview cookie passes straight through, and the
    // server starts without loading server/content.ts.
    const nitroApp = { fetch: (_request?: Request) => "next" }
    previewPlugin(nitroApp)
    expect(nitroApp.fetch(new Request("https://example.test/blog"))).toBe("next")
    expect(Reflect.get(globalThis, contentEvaluations)).toBeUndefined()
    // The first preview request loads it. This runtime has no preview, so the request passes through.
    await expect(nitroApp.fetch(new Request("https://example.test/blog", { headers: { cookie: "vitehub-content-preview=v1.1.token" } }))).resolves.toBe("next")
    expect(Reflect.get(globalThis, contentEvaluations)).toBe(1)
    await expect(readFile(join(root, ".vitehub/content/types.mjs"), "utf8")).resolves.toBe(
      [
        `import { defineContentTypesPlugin } from "vite-hub/content"`,
        `import { useRuntimeConfig } from "nitro/runtime-config"`,
        ``,
        `// A production build drops this branch, so the server does not load Content at startup.`,
        `const write = async (declarations) => {`,
        `  const response = await fetch(useRuntimeConfig().vitehubContentTypesWriter, { method: "POST", body: declarations })`,
        '  if (!response.ok) throw new Error(`Content types writer returned ${response.status}`)',
        `}`,
        `export default import.meta.dev ? defineContentTypesPlugin(async () => (await import(${JSON.stringify(pathToFileURL(join(root, "server/content.ts")).href)})).default, write, { moduleName: "vite-hub/content" }) : () => {}`,
        ``,
      ].join("\n"),
    )
    // Until a development server writes the types, `.vitehub/types.d.ts` references an empty file.
    await expect(readFile(join(root, ".vitehub/types/content.d.ts"), "utf8")).resolves.toBe("export {}\n")
    const generatedModule: unknown = await import(pathToFileURL(handlers[2]!.handler).href)
    const generatedHandler = Reflect.get(Object(generatedModule), "default")
    const fetchHandler: unknown = Reflect.get(Object(generatedHandler), "fetch")
    if (!(fetchHandler instanceof Function)) throw new TypeError("Expected a generated Content handler.")
    const response: unknown = await fetchHandler(new Request("https://example.test/api/content/custom", {
      body: "content body",
      headers: { "x-content-test": "preserved" },
      method: "POST",
    }))
    if (!(response instanceof Response)) throw new TypeError("Expected the Content handler to return a response.")
    await expect(response.json()).resolves.toEqual({
      aborted: false,
      body: "content body",
      header: "preserved",
      method: "POST",
      url: "https://example.test/api/content/custom",
    })

    const abort = new AbortController()
    abort.abort()
    const abortedResponse: unknown = await fetchHandler(new Request("https://example.test/api/content/aborted", { signal: abort.signal }))
    if (!(abortedResponse instanceof Response)) throw new TypeError("Expected an aborted Content response.")
    await expect(abortedResponse.json()).resolves.toMatchObject({ aborted: true })
  })

  it("removes the Content API route without removing preview or SEO routes", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server"), { recursive: true })
    const file = join(root, "server/content.ts")
    const write = async (route: string) => await writeFile(file, `import { defineContent } from "vite-hub/content"
const publicRoute = ${route}
export default defineContent({ route: publicRoute, source: { async items() { return [] } }, seo: { sitemap: true, robots: true } })
`)
    await write("true")
    expect(await sourcePlugin().api.prepareSources({ projectRoot: root })).toContainEqual({ handler: join(root, ".vitehub/content/route.mjs"), route: "/api/content/**" })
    await write("false")
    const handlers = await sourcePlugin().api.prepareSources({ projectRoot: root })
    expect(handlers).toEqual(expect.arrayContaining([
      { handler: join(root, ".vitehub/content/sitemap.mjs"), method: "get", route: "/sitemap.xml" },
      { handler: join(root, ".vitehub/content/robots.mjs"), method: "get", route: "/robots.txt" },
    ]))
    expect(handlers.some((handler: { route?: string }) => handler.route === "/api/content/**")).toBe(false)
    await expect(readFile(join(root, ".vitehub/content/route.mjs"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await write("true")
    expect(await sourcePlugin().api.prepareSources({ projectRoot: root })).toContainEqual({ handler: join(root, ".vitehub/content/route.mjs"), route: "/api/content/**" })
  })

  it("keeps cache isolation for Source-only Content and removes it with the Content entry", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server"), { recursive: true })
    const file = join(root, "server/content.ts")
    const preview = { handler: join(root, ".vitehub/content/preview.mjs"), plugin: true }
    const write = async (options: string) => await writeFile(file, `import { defineContent } from "vite-hub/content"
export default defineContent(${options})
`)
    // Signed Source links need cache isolation even without collection previews.
    await write("{ sources: { docs: { async items() { return [] } } } }")
    expect(await sourcePlugin().api.prepareSources({ projectRoot: root })).toContainEqual(preview)
    await write(`{ workspace: "content", collections: { posts } }`)
    expect(await sourcePlugin().api.prepareSources({ projectRoot: root })).toContainEqual(preview)
    await write("{ sources: { docs: { async items() { return [] } } }, route: false }")
    expect(await sourcePlugin().api.prepareSources({ projectRoot: root })).toContainEqual(preview)
    await rm(file)
    expect(await sourcePlugin().api.prepareSources({ projectRoot: root })).not.toContainEqual(preview)
    await expect(readFile(preview.handler, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("generates /sitemap.xml, /robots.txt, /rss.xml, and /mcp when defineContent() sets seo", async () => {
    const { root } = await createNestedProject()
    await Promise.all([
      mkdir(join(root, "server"), { recursive: true }),
      symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir"),
    ])
    const write = async (seo: string) => await writeFile(join(root, "server/content.ts"), [
      `import { defineContent } from "vite-hub/content"`,
      `export default defineContent({ access: "public", source: { async items() { return [] } }, seo: ${seo} })`,
      ``,
    ].join("\n"))
    await write(`{ sitemap: true, robots: { disallow: ["/admin"] }, rss: { title: "Example" }, mcp: true }`)

    const handlers = await sourcePlugin().api.prepareSources({ projectRoot: root })
    expect(handlers.filter((handler: { route?: string }) => handler.route !== undefined)).toEqual([
      { handler: join(root, ".vitehub/content/route.mjs"), route: "/api/content/**" },
      { handler: join(root, ".vitehub/content/mcp.mjs"), route: "/mcp" },
      { handler: join(root, ".vitehub/content/robots.mjs"), method: "get", route: "/robots.txt" },
      { handler: join(root, ".vitehub/content/rss.mjs"), method: "get", route: "/rss.xml" },
      { handler: join(root, ".vitehub/content/sitemap.mjs"), method: "get", route: "/sitemap.xml" },
    ])
    const load = async (name: string) => {
      const module: unknown = await import(`${pathToFileURL(join(root, `.vitehub/content/${name}.mjs`)).href}?t=${Date.now()}`)
      const handler = Reflect.get(Object(module), "default")
      const fetchHandler: unknown = Reflect.get(Object(handler), "fetch")
      if (!(fetchHandler instanceof Function)) throw new TypeError(`Expected a generated ${name} handler.`)
      return { fetch: (request: Request): Promise<Response> => fetchHandler.call(handler, request) }
    }
    // Nitro 3 passes the Web request; the request origin fills in the site.
    const robots = await (await load("robots")).fetch(new Request("https://example.test/robots.txt"))
    expect(robots.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    await expect(robots.text()).resolves.toBe("User-agent: *\nDisallow: /admin\n\nSitemap: https://example.test/sitemap.xml\n")
    const sitemap = await (await load("sitemap")).fetch(new Request("https://site.test/sitemap.xml"))
    expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8")
    await expect(sitemap.text()).resolves.toContain("<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">")
    const rss = await (await load("rss")).fetch(new Request("https://site.test/rss.xml"))
    expect(rss.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8")
    await expect(rss.text()).resolves.toContain("<title>Example</title>")
    const mcp = await (await load("mcp")).fetch(new Request("https://site.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list-pages" } }) }))
    await expect(mcp.json()).resolves.toMatchObject({ result: { content: [{ type: "text", text: "[]" }], isError: false } })

    // Only the routes the call turns on are generated, and removed again when they are off.
    await write(`{ sitemap: true, robots: false }`)
    expect((await sourcePlugin().api.prepareSources({ projectRoot: root })).flatMap((handler: { route?: string }) => handler.route ?? [])).toEqual(["/api/content/**", "/sitemap.xml"])
    await expect(readFile(join(root, ".vitehub/content/robots.mjs"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await expect(readFile(join(root, ".vitehub/content/rss.mjs"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await expect(readFile(join(root, ".vitehub/content/mcp.mjs"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await write(`{ site: "https://example.com" }`)
    expect((await sourcePlugin().api.prepareSources({ projectRoot: root })).flatMap((handler: { route?: string }) => handler.route ?? [])).toEqual(["/api/content/**"])
  })

  it("generates Markdown copy middleware when defineContent() sets seo.markdown", async () => {
    const { root } = await createNestedProject()
    await Promise.all([
      mkdir(join(root, "server"), { recursive: true }),
      symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir"),
    ])
    const write = async (seo: string) => await writeFile(join(root, "server/content.ts"), [
      `import { defineContent } from "vite-hub/content"`,
      `export default defineContent({ access: "public", route: false, source: { async items() { return [] } }, seo: ${seo} })`,
      ``,
    ].join("\n"))
    await write(`{ markdown: true }`)

    const handlers = await sourcePlugin().api.prepareSources({ projectRoot: root })
    expect(handlers.filter((handler: { route?: string }) => handler.route !== undefined)).toEqual([
      { handler: join(root, ".vitehub/content/markdown.mjs"), middleware: true, lazy: false, route: "/**" },
    ])
    // A route or a server middleware at /** does not conflict with it.
    expect(mergeGeneratedSourceNitroConfig({ handlers: [{ handler: "app.mjs", route: "/**" }] }, handlers).handlers).toContainEqual(
      expect.objectContaining({ handler: join(root, ".vitehub/content/markdown.mjs"), middleware: true, lazy: false, route: "/**" }),
    )
    // It loads when the server starts, so it imports only the light Markdown entry and loads server/content.ts on demand.
    await expect(readFile(join(root, ".vitehub/content/markdown.mjs"), "utf8")).resolves.toMatch(/^import \{ defineContentMarkdownHandler \} from "vite-hub\/content\/markdown"\nimport \{ serverFetch \} from "nitro"\n\nexport default defineContentMarkdownHandler\(\(\) => import\(/)
    const module: unknown = await import(`${pathToFileURL(join(root, ".vitehub/content/markdown.mjs")).href}?t=${Date.now()}`)
    const middleware = Reflect.get(Object(module), "default")
    if (!(middleware instanceof Function)) throw new TypeError("Expected a generated Markdown handler.")
    // Without a published Markdown document at the path, the request passes through to the app.
    await expect(middleware({ req: new Request("https://example.test/guide.md") })).resolves.toBeUndefined()

    await write(`{ markdown: false }`)
    expect((await sourcePlugin().api.prepareSources({ projectRoot: root })).some((handler: { route?: string }) => handler.route === "/**")).toBe(false)
    await expect(readFile(join(root, ".vitehub/content/markdown.mjs"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("generates the llms routes and the Markdown middleware when defineContent() sets seo.llms", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server"), { recursive: true })
    const write = async (seo: string) => await writeFile(join(root, "server/content.ts"), [
      `import { defineContent } from "vite-hub/content"`,
      `export default defineContent({ access: "public", route: false, source: { async items() { return [] } }, seo: ${seo} })`,
      ``,
    ].join("\n"))
    await write(`{ llms: { title: "Docs" } }`)
    const llms = join(root, ".vitehub/content/llms.mjs")
    expect((await sourcePlugin().api.prepareSources({ projectRoot: root })).filter((handler: { route?: string }) => handler.route !== undefined)).toEqual([
      { handler: llms, method: "get", route: "/:locale/llms-full.txt" },
      { handler: join(root, ".vitehub/content/markdown.mjs"), middleware: true, lazy: false, route: "/**" },
      { handler: llms, method: "get", route: "/llms-full.txt" },
      { handler: llms, method: "get", route: "/llms.txt" },
      { handler: llms, method: "get", route: "/sitemap.md" },
    ])
    await expect(readFile(llms, "utf8")).resolves.toContain("export default defineContentLlmsHandler(content)")

    await write(`{ llms: false }`)
    expect((await sourcePlugin().api.prepareSources({ projectRoot: root })).flatMap((handler: { route?: string }) => handler.route ?? [])).toEqual([])
    await expect(readFile(llms, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects Content definitions that ViteHub cannot serve unambiguously", async () => {
    const { root } = await createNestedProject()
    const firstServerDir = join(root, "api")
    const secondServerDir = join(root, "admin")
    await Promise.all([mkdir(firstServerDir), mkdir(secondServerDir)])
    await Promise.all([
      writeFile(join(firstServerDir, "content.ts"), contentModule()),
      writeFile(join(secondServerDir, "content.ts"), contentModule()),
    ])

    await expect(sourcePlugin().api.prepareSources({
      projectRoot: root,
      serverDirs: [firstServerDir, secondServerDir],
    })).rejects.toThrow("Content is defined in more than one server directory")

    await rm(join(secondServerDir, "content.ts"))
    await writeFile(join(firstServerDir, "content.ts"), "export const other = {}\n")
    await expect(sourcePlugin().api.prepareSources({
      projectRoot: root,
      serverDirs: [firstServerDir],
    })).rejects.toThrow("must default-export the result of defineContent()")

    await writeFile(join(firstServerDir, "content.ts"), "export const content = {}\n")
    await expect(sourcePlugin().api.prepareSources({
      projectRoot: root,
      serverDirs: [firstServerDir],
    })).rejects.toThrow(expect.objectContaining({ code: "SOURCE_B0009", message: expect.stringContaining("`export default defineContent({ ... })`") }))
  })

  it("preserves generated Collection artifacts when Content discovery fails", async () => {
    const { root } = await createNestedProject()
    const collectionsDirectory = join(root, "server/collections")
    await mkdir(collectionsDirectory, { recursive: true })
    await Promise.all([
      writeFile(join(collectionsDirectory, "meals.ts"), collectionModule("meals")),
      writeFile(join(root, "server/content.ts"), contentModule()),
    ])

    await sourcePlugin().api.prepareSources({ projectRoot: root })
    const collectionRoute = join(root, ".vitehub/source/routes/meals.mjs")
    const collectionTypes = join(root, ".vitehub/types/source/collections.d.ts")
    const [routeBeforeFailure, typesBeforeFailure] = await Promise.all([
      readFile(collectionRoute, "utf8"),
      readFile(collectionTypes, "utf8"),
    ])

    await Promise.all([
      rm(join(collectionsDirectory, "meals.ts")),
      writeFile(join(root, "server/content.ts"), "export const other = {}\n"),
    ])
    await expect(sourcePlugin().api.prepareSources({ projectRoot: root })).rejects.toThrow(
      "must default-export the result of defineContent()",
    )

    await expect(readFile(collectionRoute, "utf8")).resolves.toBe(routeBeforeFailure)
    await expect(readFile(collectionTypes, "utf8")).resolves.toBe(typesBeforeFailure)
  })

  it("rejects a manual route that bypasses generated Content serving", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "server/content.ts"), contentModule())

    await expect(config(sourcePlugin())({
      nitro: { handlers: [{ handler: "server/api/content.post.ts", method: "post", route: "/api/content/**" }] },
      root,
    })).rejects.toThrow('Generated Content route "/api/content/**" conflicts with an existing handler')
  })

  it("adds the Content preview Nitro plugin without touching route handlers", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "server/content.ts"), contentModule())
    const authMiddleware = { handler: "server/middleware/auth.ts", middleware: true, route: "/**" }

    const contribution = await config(sourcePlugin())({ nitro: { handlers: [authMiddleware] }, root })

    expect(Reflect.get(Object(contribution), "nitro")).toEqual({
      handlers: [{ handler: join(root, ".vitehub/content/route.mjs"), lazy: true, route: "/api/content/**" }],
      modules: [expect.objectContaining({ name: "vite-hub/generated-route-guard" })],
      plugins: [join(root, ".vitehub/content/preview.mjs"), join(root, ".vitehub/content/types.mjs")],
    })
  })

  it.each([
    ["meals.mjs", "meals.d.mts"],
    ["meals.cjs", "meals.d.cts"],
  ])("ignores declaration files next to %s Collections", async (moduleFile, declarationFile) => {
    const { root } = await createNestedProject()
    const collectionsDirectory = join(root, "server/collections")
    await mkdir(collectionsDirectory, { recursive: true })
    await Promise.all([
      writeFile(join(collectionsDirectory, moduleFile), collectionModule("meals")),
      writeFile(join(collectionsDirectory, declarationFile), "export declare const meals: object\n"),
    ])

    const handlers = await sourcePlugin().api.prepareSources({ projectRoot: root })
    const collectionTypes = await readFile(join(root, ".vitehub/types/source/collections.d.ts"), "utf8")

    expect(handlers).toEqual([
      {
        handler: join(root, ".vitehub/source/routes/meals.mjs"),
        method: "get",
        route: "/api/meals",
      },
    ])
    expect(collectionTypes).toContain(JSON.stringify(join(collectionsDirectory, moduleFile)))
    expect(collectionTypes).not.toContain(declarationFile)
  })

  it("loads a generated Collection handler through its normalized module specifier", async () => {
    const { root } = await createNestedProject()
    await Promise.all([
      mkdir(join(root, "server/collections"), { recursive: true }),
      symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir"),
    ])
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))

    const [handler] = await sourcePlugin().api.prepareSources({ projectRoot: root })

    await expect(import(pathToFileURL(handler!.handler).href)).resolves.toHaveProperty("default.fetch", expect.any(Function))
  })

  it("registers generated Collection handlers in plain Vite Nitro config", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))
    const existing = { handler: "server/health.ts", method: "get", route: "/api/health" }
    const userConfig: {
      nitro: { handlers: (typeof existing)[]; modules?: Array<{ name?: string }> }
      root: string
    } = { nitro: { handlers: [existing] }, root }

    const contribution = await config(sourcePlugin())(userConfig)

    expect(userConfig.nitro.handlers).toEqual([existing])
    expect(contribution?.nitro).toMatchObject({
      handlers: [
        {
          handler: join(root, ".vitehub/source/routes/meals.mjs"),
          method: "get",
          route: "/api/meals",
        },
      ],
    })
    expect(Reflect.get(Object(contribution?.nitro), "modules")).toContainEqual(
      expect.objectContaining({ name: "vite-hub/generated-route-guard" }),
    )
  })

  it("keeps generated handlers out of a reused inline Vite config", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(dirname(collection), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const existing = { handler: "server/health.ts", method: "get", route: "/api/health" }
    const inlineConfig = { nitro: { handlers: [existing] }, root }
    const plugin = sourcePlugin()

    const generated = await config(plugin)(inlineConfig)
    expect(inlineConfig.nitro.handlers).toEqual([existing])
    expect(Reflect.get(Object(generated?.nitro), "handlers")).toContainEqual(
      expect.objectContaining({ route: "/api/meals" }),
    )

    await rm(collection)
    const removed = await config(plugin)(inlineConfig)
    expect(inlineConfig.nitro.handlers).toEqual([existing])
    expect(removed).not.toHaveProperty("nitro")
  })

  it("replaces generated handlers when discovery changes between Vite config hooks", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(dirname(collection), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const existing = { handler: "server/health.ts", method: "get", route: "/api/health" }
    const viteConfig: { nitro: Record<string, unknown>; root: string } = {
      nitro: { handlers: [existing] },
      root,
    }
    const plugin = sourcePlugin()

    const contribution = await config(plugin)(viteConfig)
    viteConfig.nitro = {
      ...viteConfig.nitro,
      ...contribution?.nitro,
      handlers: [existing, ...Reflect.get(Object(contribution?.nitro), "handlers")],
    }
    await rm(collection)
    await configResolved(plugin)(viteConfig)

    expect(viteConfig.nitro.handlers).toEqual([existing])
  })

  it("keeps Nitro contribution ownership scoped across interleaved project roots", async () => {
    const first = await createNestedProject()
    const second = await createNestedProject()
    const firstCollection = join(first.root, "server/collections/meals.ts")
    const secondCollection = join(second.root, "server/collections/drinks.ts")
    await Promise.all([
      mkdir(dirname(firstCollection), { recursive: true }),
      mkdir(dirname(secondCollection), { recursive: true }),
    ])
    await Promise.all([
      writeFile(firstCollection, collectionModule("meals")),
      writeFile(secondCollection, collectionModule("drinks")),
    ])
    const plugin = sourcePlugin()
    const firstConfig: { nitro?: Record<string, unknown>; root: string } = { root: first.root }
    const secondConfig: { nitro?: Record<string, unknown>; root: string } = { root: second.root }

    const firstContribution = await config(plugin)(firstConfig)
    firstConfig.nitro = firstContribution?.nitro
    const secondContribution = await config(plugin)(secondConfig)
    secondConfig.nitro = secondContribution?.nitro
    await rm(firstCollection)
    await configResolved(plugin)(firstConfig)

    expect(Reflect.get(Object(firstConfig.nitro), "handlers")).toEqual([])
    expect(Reflect.get(Object(secondConfig.nitro), "handlers")).toContainEqual(
      expect.objectContaining({ route: "/api/drinks" }),
    )
  })

  it("does not contribute duplicate Nitro handlers when Source is composed twice", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))
    const viteConfig: { nitro?: Record<string, unknown>; root: string } = { root }

    const first = await config(sourcePlugin())(viteConfig)
    viteConfig.nitro = first?.nitro
    const second = await config(sourcePlugin())(viteConfig)

    expect(Reflect.get(Object(first?.nitro), "handlers")).toHaveLength(1)
    expect(second).not.toHaveProperty("nitro")
  })

  it("restarts the Vite host when Source refresh changes Nitro handlers", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    const restart = vi.fn(async () => {})
    const watcherAdd = vi.fn()

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart,
      watcher: { add: watcherAdd, on: (event, callback) => listeners.set(event, callback) },
    })
    expect(watcherAdd).toHaveBeenCalledWith([join(root, "server")])

    await writeFile(collection, `${collectionModule("meals")}\n`)
    await listeners.get("change")?.(collection)
    expect(restart).not.toHaveBeenCalled()

    await rm(collection)
    await listeners.get("unlink")?.(collection)
    expect(restart).toHaveBeenCalledOnce()

    await config(plugin)({ root })
    await writeFile(collection, collectionModule("meals"))
    await listeners.get("add")?.(collection)
    expect(restart).toHaveBeenCalledOnce()
  })

  it("refreshes generated Collection routes when Auth discovery changes", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    const auth = join(root, "server/auth.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    await writeFile(auth, "export const auth = {}\n")
    let authEnabled = true
    const plugin = hubSource({
      auth: () => authEnabled,
      contentImportBase: "vite-hub/content",
      importBase: "vite-hub/source",
    })
    await config(plugin)({ root })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toContain(
      `import { withAuthorization } from "#vitehub/auth/server"`,
    )
    authEnabled = false
    await rm(auth)
    await listeners.get("unlink")?.(auth)

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.not.toContain(
      `import { withAuthorization } from "#vitehub/auth/server"`,
    )
  })

  it("refreshes generated Collection routes when root-level Auth discovery changes", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    const auth = join(root, "server.auth.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    await writeFile(auth, "export const auth = {}\n")
    let authEnabled = true
    const plugin = hubSource({
      auth: () => authEnabled,
      contentImportBase: "vite-hub/content",
      importBase: "vite-hub/source",
    })
    await config(plugin)({ root })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toContain(
      `import { withAuthorization } from "#vitehub/auth/server"`,
    )
    authEnabled = false
    await rm(auth)
    await listeners.get("unlink")?.(auth)

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.not.toContain(
      `import { withAuthorization } from "#vitehub/auth/server"`,
    )
  })

  it("restarts the Vite host when a generated handler changes its source target", async () => {
    const { root } = await createNestedProject()
    const typescriptCollection = join(root, "server/collections/meals.ts")
    const javascriptCollection = join(root, "server/collections/meals.js")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(typescriptCollection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    const restart = vi.fn(async () => {})

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rename(typescriptCollection, javascriptCollection)
    await listeners.get("unlink")?.(typescriptCollection)

    expect(restart).toHaveBeenCalledOnce()
    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toContain(
      toRuntimeModuleSpecifier(javascriptCollection),
    )
  })

  it("keeps the Vite restart fallback for passive generated-handler observers", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const observer = vi.fn(() => {
      throw new Error("passive observer failed")
    })
    plugin.api.onGeneratedHandlersChanged(observer)
    const listeners = new Map<string, (file: string) => void>()
    const restart = vi.fn(async () => {})
    const loggerError = vi.fn()

    configureServer(plugin)({
      config: { logger: { error: loggerError } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rm(collection)
    listeners.get("unlink")?.(collection)

    await vi.waitFor(() => {
      expect(observer).toHaveBeenCalledWith([])
      expect(restart).toHaveBeenCalledOnce()
      expect(loggerError).toHaveBeenCalledWith("Error: passive observer failed")
    })
  })

  it("binds generated-handler listeners registered before Vite configuration", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(dirname(collection), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    const observer = vi.fn()
    plugin.api.onGeneratedHandlersChanged(observer)
    await config(plugin)({ root })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rm(collection)
    await listeners.get("unlink")?.(collection)

    expect(observer).toHaveBeenCalledWith([])
  })

  it("uses the framework project root when Vite runs from a nested root", async () => {
    const { root, viteRoot } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(dirname(collection), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    const viteConfig = { root: viteRoot, [VITEHUB_PROJECT_ROOT]: root }
    await config(plugin)(viteConfig)
    await configResolved(plugin)(viteConfig)
    const observer = vi.fn(async () => {})
    plugin.api.onGeneratedHandlersChanged(observer, { projectRoot: root })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    const watcherAdd = vi.fn()

    configureServer(plugin)({
      config: { logger: { error: vi.fn() }, ...viteConfig },
      restart: vi.fn(async () => {}),
      watcher: { add: watcherAdd, on: (event, callback) => listeners.set(event, callback) },
    })

    expect(watcherAdd).toHaveBeenCalledWith([join(root, "server")])
    await rm(collection)
    await listeners.get("unlink")?.(collection)
    expect(observer).toHaveBeenCalledWith([])
  })

  it("keeps duplicate listener registrations independently removable", async () => {
    const first = await createNestedProject()
    const second = await createNestedProject()
    const secondCollection = join(second.root, "server/collections/drinks.ts")
    await mkdir(dirname(secondCollection), { recursive: true })
    await writeFile(secondCollection, collectionModule("drinks"))
    const plugin = sourcePlugin()
    const observer = vi.fn(async () => {})
    const removeFirst = plugin.api.onGeneratedHandlersChanged(observer, { projectRoot: first.root })
    plugin.api.onGeneratedHandlersChanged(observer, { projectRoot: second.root })
    await config(plugin)({ root: first.root })
    await config(plugin)({ root: second.root })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    configureServer(plugin)({
      config: { logger: { error: vi.fn() }, root: second.root },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    removeFirst()
    await rm(secondCollection)
    await listeners.get("unlink")?.(secondCollection)

    expect(observer).toHaveBeenCalledWith([])
  })

  it("does not let a stalled passive observer block the Vite restart fallback", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const observer = vi.fn(() => new Promise<void>(() => {}))
    plugin.api.onGeneratedHandlersChanged(observer)
    const listeners = new Map<string, (file: string) => void>()
    const restart = vi.fn(async () => {})

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rm(collection)
    listeners.get("unlink")?.(collection)

    await vi.waitFor(() => {
      expect(observer).toHaveBeenCalledWith([])
      expect(restart).toHaveBeenCalledOnce()
    })
  })

  it("lets a generated-handler listener take host restart ownership", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const restartHost = vi.fn(async () => {})
    plugin.api.onGeneratedHandlersChanged(restartHost, { handlesHostRestart: true })
    const listeners = new Map<string, (file: string) => void>()
    const restart = vi.fn(async () => {})

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rm(collection)
    listeners.get("unlink")?.(collection)

    await vi.waitFor(() => expect(restartHost).toHaveBeenCalledWith([]))
    await Promise.resolve()
    expect(restart).not.toHaveBeenCalled()
  })

  it("does not let a stalled restart owner block a successful owner", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const stalledRestart = vi.fn(() => new Promise<void>(() => {}))
    const completedRestart = vi.fn(async () => {})
    plugin.api.onGeneratedHandlersChanged(stalledRestart, { handlesHostRestart: true })
    plugin.api.onGeneratedHandlersChanged(completedRestart, { handlesHostRestart: true })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    const restart = vi.fn(async () => {})

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rm(collection)
    await listeners.get("unlink")?.(collection)

    expect(stalledRestart).toHaveBeenCalledWith([])
    expect(completedRestart).toHaveBeenCalledWith([])
    expect(restart).not.toHaveBeenCalled()
  })

  it("retries a generated topology until a restart-owning listener succeeds", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/admin/users.ts")
    await mkdir(dirname(collection), { recursive: true })
    await writeFile(collection, collectionModule("users"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const restartHost = vi.fn()
      .mockRejectedValueOnce(new Error("host restart failed"))
      .mockResolvedValue(undefined)
    plugin.api.onGeneratedHandlersChanged(restartHost, { handlesHostRestart: true })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    const restart = vi.fn(async () => {})
    const loggerError = vi.fn()

    configureServer(plugin)({
      config: { logger: { error: loggerError } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rm(collection)
    await listeners.get("unlink")?.(collection)

    expect(restartHost).toHaveBeenCalledWith([])
    expect(restart).not.toHaveBeenCalled()
    expect(loggerError).toHaveBeenCalledWith("Error: host restart failed")
    await expect(readFile(join(root, ".vitehub/source/routes/admin/users.mjs"), "utf8"))
      .resolves.toContain("users")

    await vi.waitFor(() => expect(restartHost).toHaveBeenCalledTimes(2))
    expect(restart).not.toHaveBeenCalled()
    await expect(readFile(join(root, ".vitehub/source/routes/admin/users.mjs"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" })

    await listeners.get("unlink")?.(collection)
    expect(restartHost).toHaveBeenCalledTimes(2)
  })

  it("restores Content declarations when removing Content fails to restart the host", async () => {
    const { root } = await createNestedProject()
    const definition = join(root, "server/content.ts")
    await mkdir(dirname(definition), { recursive: true })
    await writeFile(definition, "export default defineContent({})")
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const types = join(root, ".vitehub/types/content.d.ts")
    const declarations = "// Existing Content declarations\nexport {}\n"
    await writeFile(types, declarations)
    const restartHost = vi.fn().mockRejectedValueOnce(new Error("host restart failed")).mockResolvedValue(undefined)
    plugin.api.onGeneratedHandlersChanged(restartHost, { handlesHostRestart: true })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })
    await rm(definition)
    await listeners.get("unlink")?.(definition)
    await expect(readFile(types, "utf8")).resolves.toBe(declarations)
    await vi.waitFor(() => expect(restartHost).toHaveBeenCalledTimes(2))
    await expect(readFile(types, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("retries when Vite fulfills a failed restart without replacing the server", async () => {
    vi.useFakeTimers()
    try {
      const { root } = await createNestedProject()
      const collection = join(root, "server/collections/meals.ts")
      await mkdir(join(root, "server/collections"), { recursive: true })
      await writeFile(collection, collectionModule("meals"))
      const plugin = sourcePlugin()
      await config(plugin)({ root })
      const listeners = new Map<string, (file: string) => Promise<void> | void>()
      const loggerError = vi.fn()
      const restart = vi.fn()
        .mockImplementationOnce(async () => loggerError("server restart failed"))
        .mockResolvedValue(undefined)

      configureServer(plugin, { restartReplacesEnvironments: call => call > 1 })({
        config: { logger: { error: loggerError } },
        restart,
        watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
      })

      await rm(collection)
      await listeners.get("unlink")?.(collection)
      expect(restart).toHaveBeenCalledOnce()
      expect(loggerError).toHaveBeenCalledWith("server restart failed")

      await vi.runAllTimersAsync()
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(2))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("keeps a generated topology retry after unrelated watcher events", async () => {
    vi.useFakeTimers()
    try {
      const { root } = await createNestedProject()
      const collection = join(root, "server/collections/meals.ts")
      await mkdir(join(root, "server/collections"), { recursive: true })
      await writeFile(collection, collectionModule("meals"))
      const plugin = sourcePlugin()
      await config(plugin)({ root })
      const listeners = new Map<string, (file: string) => Promise<void> | void>()
      const restartHost = vi.fn()
        .mockRejectedValueOnce(new Error("host restart failed"))
        .mockResolvedValue(undefined)
      plugin.api.onGeneratedHandlersChanged(restartHost, { handlesHostRestart: true })

      configureServer(plugin)({
        config: { logger: { error: vi.fn() } },
        restart: vi.fn(async () => {}),
        watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
      })

      await rm(collection)
      await listeners.get("unlink")?.(collection)
      expect(restartHost).toHaveBeenCalledOnce()

      await listeners.get("change")?.(join(root, "README.md"))
      await vi.runAllTimersAsync()
      await vi.waitFor(() => expect(restartHost).toHaveBeenCalledTimes(2))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("cancels generated topology retries when the Vite server closes", async () => {
    vi.useFakeTimers()
    try {
      const { root } = await createNestedProject()
      const collection = join(root, "server/collections/meals.ts")
      await mkdir(join(root, "server/collections"), { recursive: true })
      await writeFile(collection, collectionModule("meals"))
      const plugin = sourcePlugin()
      await config(plugin)({ root })
      const restartHost = vi.fn().mockRejectedValue(new Error("host restart failed"))
      plugin.api.onGeneratedHandlersChanged(restartHost, { handlesHostRestart: true })
      const listeners = new Map<string, (file: string) => Promise<void> | void>()
      const restart = vi.fn(async () => {})

      const environment = configureServer(plugin)({
        config: { logger: { error: vi.fn() } },
        restart,
        watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
      })

      await rm(collection)
      await listeners.get("unlink")?.(collection)
      expect(restartHost).toHaveBeenCalledOnce()

      await closeBundle(plugin, environment)()
      await vi.runAllTimersAsync()
      expect(restartHost).toHaveBeenCalledOnce()
      expect(restart).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("stops in-flight and queued Source refreshes when the Vite server closes", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    let finishObserver: (() => void) | undefined
    const observerFinished = new Promise<void>((resolve) => {
      finishObserver = resolve
    })
    const observer = vi.fn(() => observerFinished)
    plugin.api.onGeneratedHandlersChanged(observer, { handlesHostRestart: true })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    const restart = vi.fn(async () => {})

    const environment = configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    await rm(collection)
    const inFlightRefresh = listeners.get("unlink")?.(collection)
    await vi.waitFor(() => expect(observer).toHaveBeenCalledOnce())

    await writeFile(collection, collectionModule("meals"))
    const queuedRefresh = listeners.get("add")?.(collection)
    await closeBundle(plugin, environment)()
    finishObserver?.()
    await Promise.all([inFlightRefresh, queuedRefresh])

    expect(observer).toHaveBeenCalledOnce()
    expect(restart).not.toHaveBeenCalled()
  })

  it("does not dispatch a Source refresh after its Vite server closes", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    const replacementCollection = join(root, "server/collections/meals.js")
    const generatedHandler = join(root, ".vitehub/source/routes/meals.mjs")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const observer = vi.fn()
    plugin.api.onGeneratedHandlersChanged(observer, { handlesHostRestart: true })
    const listeners = new Map<string, (file: string) => Promise<void> | void>()
    const restart = vi.fn(async () => {})
    const environment = configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart,
      watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
    })

    let releaseHandlerRead: (() => void) | undefined
    generatedHandlerReadGate.path = generatedHandler
    generatedHandlerReadGate.wait = new Promise<void>((resolve) => {
      releaseHandlerRead = resolve
    })
    const handlerReadStarted = new Promise<void>((resolve) => {
      generatedHandlerReadGate.started = resolve
    })

    generatedHandlerReadGate.reads = 0
    await rename(collection, replacementCollection)
    const refresh = listeners.get("unlink")?.(collection)
    await handlerReadStarted
    expect(generatedHandlerReadGate.reads).toBe(2)
    await closeBundle(plugin, environment)()
    releaseHandlerRead?.()
    await refresh

    generatedHandlerReadGate.path = undefined
    generatedHandlerReadGate.reads = 0
    generatedHandlerReadGate.started = undefined
    generatedHandlerReadGate.wait = undefined

    expect(observer).not.toHaveBeenCalled()
    expect(restart).not.toHaveBeenCalled()
  })

  it("keeps replacement Source refreshes active when the old Vite server closes", async () => {
    const { root } = await createNestedProject()
    const collection = join(root, "server/collections/meals.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    let finishObserver: (() => void) | undefined
    const observerFinished = new Promise<void>((resolve) => {
      finishObserver = resolve
    })
    const observer = vi.fn().mockImplementationOnce(() => observerFinished)
    plugin.api.onGeneratedHandlersChanged(observer, { handlesHostRestart: true })
    const oldListeners = new Map<string, (file: string) => Promise<void> | void>()
    const replacementListeners = new Map<string, (file: string) => Promise<void> | void>()
    const oldRestart = vi.fn(async () => {})
    const replacementRestart = vi.fn(async () => {})
    const oldEnvironment = configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: oldRestart,
      watcher: { add: vi.fn(), on: (event, callback) => oldListeners.set(event, callback) },
    })

    await rm(collection)
    const oldRefresh = oldListeners.get("unlink")?.(collection)
    await vi.waitFor(() => expect(observer).toHaveBeenCalledOnce())

    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: replacementRestart,
      watcher: { add: vi.fn(), on: (event, callback) => replacementListeners.set(event, callback) },
    })

    const replacementRefresh = replacementListeners.get("unlink")?.(collection)
    await vi.waitFor(() => expect(observer).toHaveBeenCalledTimes(2))
    await replacementRefresh
    expect(replacementRestart).not.toHaveBeenCalled()

    await closeBundle(plugin, oldEnvironment)()
    finishObserver?.()
    await oldRefresh

    expect(oldRestart).not.toHaveBeenCalled()
  })

  it("prevents superseded Vite servers from replacing generated Source handlers", async () => {
    const { root } = await createNestedProject()
    const meals = join(root, "api/collections/meals.ts")
    const drinks = join(root, "backend/collections/drinks.ts")
    await mkdir(dirname(meals), { recursive: true })
    await mkdir(dirname(drinks), { recursive: true })
    await writeFile(meals, collectionModule("meals"))
    await writeFile(drinks, collectionModule("drinks"))
    const plugin = sourcePlugin()
    await config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["api"] })
    const oldListeners = new Map<string, (file: string) => Promise<void> | void>()
    const oldRestart = vi.fn(async () => {})
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: oldRestart,
      watcher: { add: vi.fn(), on: (event, callback) => oldListeners.set(event, callback) },
    })

    await config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["backend"] })
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: vi.fn() },
    })

    await oldListeners.get("change")?.(meals)

    await expect(readFile(join(root, ".vitehub/source/routes/drinks.mjs"), "utf8")).resolves.toContain(
      toRuntimeModuleSpecifier(drinks),
    )
    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).rejects.toThrow()
    expect(oldRestart).not.toHaveBeenCalled()
  })

  it("keeps replacement artifacts after a superseded non-replacing restart finishes", async () => {
    const { root } = await createNestedProject()
    const meals = join(root, "api/collections/meals.ts")
    const specials = join(root, "api/collections/specials.ts")
    const drinks = join(root, "backend/collections/drinks.ts")
    await mkdir(dirname(meals), { recursive: true })
    await mkdir(dirname(drinks), { recursive: true })
    await writeFile(meals, collectionModule("meals"))
    await writeFile(drinks, collectionModule("drinks"))
    const plugin = sourcePlugin()
    await config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["api"] })
    const oldListeners = new Map<string, (file: string) => Promise<void> | void>()
    let finishOldRestart: (() => void) | undefined
    const oldRestartFinished = new Promise<void>((resolve) => {
      finishOldRestart = resolve
    })
    const oldRestart = vi.fn(() => oldRestartFinished)
    configureServer(plugin, { restartReplacesEnvironments: () => false })({
      config: { logger: { error: vi.fn() } },
      restart: oldRestart,
      watcher: { add: vi.fn(), on: (event, callback) => oldListeners.set(event, callback) },
    })

    await writeFile(specials, collectionModule("specials"))
    const oldRefresh = oldListeners.get("add")?.(specials)
    await vi.waitFor(() => expect(oldRestart).toHaveBeenCalledOnce())

    await config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["backend"] })
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: vi.fn() },
    })
    finishOldRestart?.()
    await oldRefresh

    await expect(readFile(join(root, ".vitehub/source/routes/drinks.mjs"), "utf8")).resolves.toContain(
      toRuntimeModuleSpecifier(drinks),
    )
    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).rejects.toThrow()
    await expect(readFile(join(root, ".vitehub/source/routes/specials.mjs"), "utf8")).rejects.toThrow()
  })

  it("lets replacement preparation finish after an in-flight superseded refresh", async () => {
    const { root } = await createNestedProject()
    const meals = join(root, "api/collections/meals.ts")
    const drinks = join(root, "backend/collections/drinks.ts")
    const generatedMealsHandler = join(root, ".vitehub/source/routes/meals.mjs")
    await mkdir(dirname(meals), { recursive: true })
    await mkdir(dirname(drinks), { recursive: true })
    await writeFile(meals, collectionModule("meals"))
    await writeFile(drinks, collectionModule("drinks"))
    const plugin = sourcePlugin()
    await config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["api"] })
    const oldListeners = new Map<string, (file: string) => Promise<void> | void>()
    const oldRestart = vi.fn(async () => {})
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: oldRestart,
      watcher: { add: vi.fn(), on: (event, callback) => oldListeners.set(event, callback) },
    })

    let releaseOldPreparation: (() => void) | undefined
    generatedHandlerReadGate.path = generatedMealsHandler
    generatedHandlerReadGate.blockAtRead = 1
    generatedHandlerReadGate.error = new Error("preparation failed")
    generatedHandlerReadGate.wait = new Promise<void>((resolve) => {
      releaseOldPreparation = resolve
    })
    const oldPreparationStarted = new Promise<void>((resolve) => {
      generatedHandlerReadGate.started = resolve
    })

    const oldRefresh = oldListeners.get("change")?.(meals)
    await oldPreparationStarted
    const replacementPreparation = config(plugin)({
      root,
      [VITEHUB_SERVER_DIRS]: ["backend"],
    })
    releaseOldPreparation?.()
    await expect(oldRefresh).rejects.toThrow("preparation failed")
    await replacementPreparation

    await expect(readFile(join(root, ".vitehub/source/routes/drinks.mjs"), "utf8")).resolves.toContain(
      toRuntimeModuleSpecifier(drinks),
    )
    await expect(readFile(generatedMealsHandler, "utf8")).rejects.toThrow()
    expect(oldRestart).not.toHaveBeenCalled()
  })

  it("runs replacement preparation after an in-flight preparation fails", async () => {
    const { root } = await createNestedProject()
    const meals = join(root, "api/collections/meals.ts")
    const drinks = join(root, "backend/collections/drinks.ts")
    const generatedMealsHandler = join(root, ".vitehub/source/routes/meals.mjs")
    await mkdir(dirname(meals), { recursive: true })
    await mkdir(dirname(drinks), { recursive: true })
    await writeFile(meals, collectionModule("meals"))
    await writeFile(drinks, collectionModule("drinks"))
    const plugin = sourcePlugin()
    await config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["api"] })

    let releaseOldPreparation: (() => void) | undefined
    generatedHandlerReadGate.path = generatedMealsHandler
    generatedHandlerReadGate.blockAtRead = 1
    generatedHandlerReadGate.error = new Error("preparation failed")
    generatedHandlerReadGate.wait = new Promise<void>((resolve) => {
      releaseOldPreparation = resolve
    })
    const oldPreparationStarted = new Promise<void>((resolve) => {
      generatedHandlerReadGate.started = resolve
    })

    const failedPreparation = plugin.api.prepareSources({ projectRoot: root, serverDirs: ["api"] })
    await oldPreparationStarted
    const replacementPreparation = config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["backend"] })
    releaseOldPreparation?.()
    await expect(failedPreparation).rejects.toThrow("preparation failed")
    await expect(replacementPreparation).resolves.toBeDefined()

    await expect(readFile(join(root, ".vitehub/source/routes/drinks.mjs"), "utf8")).resolves.toContain(
      toRuntimeModuleSpecifier(drinks),
    )
  })

  it("keeps the replacement Source handler key when an old Vite restart finishes later", async () => {
    const { root } = await createNestedProject()
    const meals = join(root, "server/collections/meals.ts")
    const drinks = join(root, "server/collections/drinks.ts")
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(meals, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    let finishOldRestart: (() => void) | undefined
    const oldRestartFinished = new Promise<void>((resolve) => {
      finishOldRestart = resolve
    })
    const oldListeners = new Map<string, (file: string) => Promise<void> | void>()
    const oldRestart = vi.fn(() => oldRestartFinished)
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: oldRestart,
      watcher: { add: vi.fn(), on: (event, callback) => oldListeners.set(event, callback) },
    })

    await rm(meals)
    const oldRefresh = oldListeners.get("unlink")?.(meals)
    await vi.waitFor(() => expect(oldRestart).toHaveBeenCalledOnce())

    await writeFile(drinks, collectionModule("drinks"))
    await config(plugin)({ root })
    const replacementListeners = new Map<string, (file: string) => Promise<void> | void>()
    const replacementRestart = vi.fn(async () => {})
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: replacementRestart,
      watcher: { add: vi.fn(), on: (event, callback) => replacementListeners.set(event, callback) },
    })

    finishOldRestart?.()
    await oldRefresh
    await rm(drinks)
    await replacementListeners.get("unlink")?.(drinks)

    expect(replacementRestart).toHaveBeenCalledOnce()
  })

  it("keeps Source directories scoped to their Vite server lifecycle", async () => {
    const first = await createNestedProject()
    const second = await createNestedProject()
    const firstServerDir = join(first.root, "api")
    const secondServerDir = join(second.root, "backend")
    const firstCollection = join(firstServerDir, "collections/meals.ts")
    await mkdir(dirname(firstCollection), { recursive: true })
    await writeFile(firstCollection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root: first.viteRoot, [VITEHUB_SERVER_DIRS]: [firstServerDir] })
    const firstListeners = new Map<string, (file: string) => Promise<void> | void>()
    const firstRestart = vi.fn(async () => {})
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: firstRestart,
      watcher: { add: vi.fn(), on: (event, callback) => firstListeners.set(event, callback) },
    })

    await config(plugin)({ root: second.viteRoot, [VITEHUB_SERVER_DIRS]: [secondServerDir] })
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: vi.fn() },
    })

    await rm(firstCollection)
    await firstListeners.get("unlink")?.(firstCollection)

    expect(firstRestart).toHaveBeenCalledOnce()
    await expect(readFile(join(first.root, ".vitehub/types/source/collections.d.ts"), "utf8")).rejects.toThrow()
  })

  it("keeps generated-handler restart owners scoped to their project root", async () => {
    const first = await createNestedProject()
    const second = await createNestedProject()
    const plugin = sourcePlugin()
    await config(plugin)({ root: first.root })
    const firstRestartOwner = vi.fn(async () => {})
    plugin.api.onGeneratedHandlersChanged(firstRestartOwner, { handlesHostRestart: true })

    await config(plugin)({ root: second.root })
    const secondListeners = new Map<string, (file: string) => Promise<void> | void>()
    const secondRestart = vi.fn(async () => {})
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: secondRestart,
      watcher: { add: vi.fn(), on: (event, callback) => secondListeners.set(event, callback) },
    })

    const secondCollection = join(second.root, "server/collections/drinks.ts")
    await mkdir(dirname(secondCollection), { recursive: true })
    await writeFile(secondCollection, collectionModule("drinks"))
    await secondListeners.get("add")?.(secondCollection)

    expect(firstRestartOwner).not.toHaveBeenCalled()
    expect(secondRestart).toHaveBeenCalledOnce()
  })

  it("resumes the old Source lifecycle after replacement config validation fails", async () => {
    const { root } = await createNestedProject()
    const meals = join(root, "server/collections/meals.ts")
    const generatedMeals = join(root, ".vitehub/source/routes/meals.mjs")
    const generatedDrinks = join(root, ".vitehub/source/routes/drinks.mjs")
    const drinks = join(root, "server/collections/drinks.ts")
    const replacementDrinks = join(root, "api/collections/drinks.ts")
    await mkdir(dirname(meals), { recursive: true })
    await writeFile(meals, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    const oldListeners = new Map<string, (file: string) => Promise<void> | void>()
    const oldRestart = vi.fn(async () => {})
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: oldRestart,
      watcher: { add: vi.fn(), on: (event, callback) => oldListeners.set(event, callback) },
    })

    await mkdir(dirname(replacementDrinks), { recursive: true })
    await writeFile(replacementDrinks, collectionModule("drinks"))
    await expect(config(plugin)({
      nitro: { handlers: [{ handler: "api/drinks.ts", method: "get", route: "/api/drinks" }] },
      root,
      [VITEHUB_SERVER_DIRS]: ["api"],
    })).rejects.toThrow('Generated Collection route "/api/drinks" conflicts with an existing GET handler')
    expect(await readFile(generatedMeals, "utf8")).toContain("server/collections/meals.ts")
    await expect(readFile(generatedDrinks, "utf8")).rejects.toThrow()

    await writeFile(drinks, collectionModule("drinks"))
    await oldListeners.get("add")?.(drinks)

    expect(oldRestart).toHaveBeenCalledOnce()
  })

  it("restores the latest successful overlapping Source configuration", async () => {
    const { root } = await createNestedProject()
    const original = join(root, "server/collections/original.ts")
    const meals = join(root, "api/collections/meals.ts")
    const drinks = join(root, "backend/collections/drinks.ts")
    const generatedMeals = join(root, ".vitehub/source/routes/meals.mjs")
    const generatedDrinks = join(root, ".vitehub/source/routes/drinks.mjs")
    await mkdir(dirname(original), { recursive: true })
    await mkdir(dirname(meals), { recursive: true })
    await mkdir(dirname(drinks), { recursive: true })
    await writeFile(original, collectionModule("original"))
    await writeFile(meals, collectionModule("meals"))
    await writeFile(drinks, collectionModule("drinks"))
    const plugin = sourcePlugin()
    await config(plugin)({ root })
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: vi.fn(), on: vi.fn() },
    })

    let releaseFirstConfiguration: (() => void) | undefined
    generatedHandlerReadGate.path = generatedMeals
    generatedHandlerReadGate.blockAtRead = 1
    generatedHandlerReadGate.wait = new Promise<void>((resolve) => {
      releaseFirstConfiguration = resolve
    })
    const firstConfigurationStarted = new Promise<void>((resolve) => {
      generatedHandlerReadGate.started = resolve
    })
    const firstConfiguration = config(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["api"] })
    await firstConfigurationStarted
    const failedConfiguration = config(plugin)({
      nitro: { handlers: [{ handler: "backend/api/drinks.ts", method: "get", route: "/api/drinks" }] },
      root,
      [VITEHUB_SERVER_DIRS]: ["backend"],
    })
    releaseFirstConfiguration?.()

    await expect(firstConfiguration).resolves.toBeDefined()
    await expect(failedConfiguration).rejects.toThrow(
      'Generated Collection route "/api/drinks" conflicts with an existing GET handler',
    )
    expect(await readFile(generatedMeals, "utf8")).toContain("api/collections/meals.ts")
    await expect(readFile(generatedDrinks, "utf8")).rejects.toThrow()
  })

  it("keeps the latest overlapping resolved Source configuration", async () => {
    const { root } = await createNestedProject()
    const apiMeals = join(root, "api/collections/meals.ts")
    const backendMeals = join(root, "backend/collections/meals.ts")
    const generatedMeals = join(root, ".vitehub/source/routes/meals.mjs")
    await mkdir(dirname(apiMeals), { recursive: true })
    await mkdir(dirname(backendMeals), { recursive: true })
    await writeFile(apiMeals, collectionModule("meals"))
    await writeFile(backendMeals, collectionModule("meals"))
    const plugin = sourcePlugin()

    let releaseFirstResolution: (() => void) | undefined
    generatedHandlerReadGate.path = generatedMeals
    generatedHandlerReadGate.blockAtRead = 1
    generatedHandlerReadGate.wait = new Promise<void>((resolve) => {
      releaseFirstResolution = resolve
    })
    const firstResolutionStarted = new Promise<void>((resolve) => {
      generatedHandlerReadGate.started = resolve
    })
    const firstResolution = configResolved(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["api"] })
    await firstResolutionStarted
    const secondResolution = configResolved(plugin)({ root, [VITEHUB_SERVER_DIRS]: ["backend"] })
    releaseFirstResolution?.()
    await Promise.all([firstResolution, secondResolution])

    const watcherAdd = vi.fn()
    configureServer(plugin)({
      config: { logger: { error: vi.fn() } },
      restart: vi.fn(async () => {}),
      watcher: { add: watcherAdd, on: vi.fn() },
    })
    expect(watcherAdd).toHaveBeenCalledWith([join(root, "backend")])
    expect(await readFile(generatedMeals, "utf8")).toContain("backend/collections/meals.ts")
  })

  it("retries a Source refresh paused after preparation", async () => {
    vi.useFakeTimers()
    try {
      const { root } = await createNestedProject()
      const drinks = join(root, "server/collections/drinks.ts")
      const generatedDrinks = join(root, ".vitehub/source/routes/drinks.mjs")
      await mkdir(dirname(drinks), { recursive: true })
      const plugin = sourcePlugin()
      await config(plugin)({ root })
      const listeners = new Map<string, (file: string) => Promise<void> | void>()
      const restartOwner = vi.fn(async () => {})
      plugin.api.onGeneratedHandlersChanged(restartOwner, { handlesHostRestart: true })
      configureServer(plugin)({
        config: { logger: { error: vi.fn() } },
        restart: vi.fn(async () => {}),
        watcher: { add: vi.fn(), on: (event, callback) => listeners.set(event, callback) },
      })

      await writeFile(drinks, collectionModule("drinks"))
      let releaseRefresh: (() => void) | undefined
      generatedHandlerReadGate.path = generatedDrinks
      generatedHandlerReadGate.blockAtRead = 1
      generatedHandlerReadGate.wait = new Promise<void>((resolve) => {
        releaseRefresh = resolve
      })
      const refreshPrepared = new Promise<void>((resolve) => {
        generatedHandlerReadGate.started = resolve
      })
      const refresh = listeners.get("add")?.(drinks)
      await refreshPrepared
      const replacement = config(plugin)({
        nitro: { handlers: [{ handler: "server/api/drinks.ts", method: "get", route: "/api/drinks" }] },
        root,
      })
      releaseRefresh?.()

      await refresh
      await expect(replacement).rejects.toThrow(
        'Generated Collection route "/api/drinks" conflicts with an existing GET handler',
      )
      await vi.runAllTimersAsync()
      await vi.waitFor(() => expect(restartOwner).toHaveBeenCalledOnce())
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("reschedules a topology retry when a watcher event arrives during failed replacement config", async () => {
    vi.useFakeTimers()
    try {
      const { root } = await createNestedProject()
      const drinks = join(root, "server/collections/drinks.ts")
      const generatedHandler = join(root, ".vitehub/source/routes/drinks.mjs")
      await mkdir(dirname(drinks), { recursive: true })
      const plugin = sourcePlugin()
      await config(plugin)({ root })
      const oldListeners = new Map<string, (file: string) => Promise<void> | void>()
      const restartOwner = vi.fn()
        .mockRejectedValueOnce(new Error("host restart failed"))
        .mockResolvedValue(undefined)
      plugin.api.onGeneratedHandlersChanged(restartOwner, { handlesHostRestart: true })
      configureServer(plugin)({
        config: { logger: { error: vi.fn() } },
        restart: vi.fn(async () => {}),
        watcher: { add: vi.fn(), on: (event, callback) => oldListeners.set(event, callback) },
      })

      await writeFile(drinks, collectionModule("drinks"))
      await oldListeners.get("add")?.(drinks)
      expect(restartOwner).toHaveBeenCalledOnce()

      let releaseHandlerRead: (() => void) | undefined
      let handlerReadStarted: (() => void) | undefined
      const handlerRead = new Promise<void>((resolve) => {
        handlerReadStarted = resolve
      })
      generatedHandlerReadGate.path = generatedHandler
      generatedHandlerReadGate.wait = new Promise<void>((resolve) => {
        releaseHandlerRead = resolve
      })
      generatedHandlerReadGate.started = handlerReadStarted
      const replacement = config(plugin)({
        nitro: { handlers: [{ handler: "server/api/drinks.ts", method: "get", route: "/api/drinks" }] },
        root,
      })
      await handlerRead
      await oldListeners.get("change")?.(drinks)
      releaseHandlerRead?.()
      await expect(replacement).rejects.toThrow(
        'Generated Collection route "/api/drinks" conflicts with an existing GET handler',
      )
      await vi.runAllTimersAsync()
      await vi.waitFor(() => expect(restartOwner).toHaveBeenCalledTimes(2))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("watches custom Source directories and recovers after refresh errors", async () => {
    const { root, viteRoot } = await createNestedProject()
    const serverDir = join(root, "api")
    const collection = join(serverDir, "collections/meals.ts")
    await mkdir(join(serverDir, "collections"), { recursive: true })
    await writeFile(collection, collectionModule("meals"))
    const plugin = sourcePlugin()
    await config(plugin)({ root: viteRoot, [VITEHUB_SERVER_DIRS]: [serverDir] })
    const listeners = new Map<string, (file: string) => void>()
    const loggerError = vi.fn()
    const restart = vi.fn(async () => {})
    const watcherAdd = vi.fn()

    configureServer(plugin)({
      config: { logger: { error: loggerError } },
      restart,
      watcher: { add: watcherAdd, on: (event, callback) => listeners.set(event, callback) },
    })
    expect(watcherAdd).toHaveBeenCalledWith([serverDir])

    await writeFile(collection, "export const other = {}\n")
    listeners.get("change")?.(collection)
    await vi.waitFor(() => expect(loggerError).toHaveBeenCalledOnce())

    await rm(collection)
    listeners.get("unlink")?.(collection)
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce())
  })

  it("rejects a conflicting plain Vite Nitro handler", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals"))

    await expect(
      config(sourcePlugin())({
        nitro: { handlers: [{ handler: "server/api/meals.ts", route: "/api/meals" }] },
        root,
      }),
    ).rejects.toThrow('Generated Collection route "/api/meals" conflicts with an existing GET handler')
  })

  it.each(["export const publicMeals = {}\n", "export type meals = {}\nexport const publicMeals = {}\n"])(
    "rejects a Collection module without its filename-matching runtime export",
    async source => {
      const { root } = await createNestedProject()
      await mkdir(join(root, "server/collections"), { recursive: true })
      await writeFile(join(root, "server/collections/meals.ts"), source)

      const plugin = sourcePlugin()
      await expect(plugin.api.prepareSources({ projectRoot: root })).rejects.toThrow(
        'Collection file "server/collections/meals.ts" must export a Collection named "meals" to match its filename',
      )
      await expect(readFile(join(root, ".vitehub/types/source/collections.d.ts"), "utf8")).rejects.toThrow()
      await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).rejects.toThrow()
    },
  )

  it("discovers Collections from configured server directories", async () => {
    const { root } = await createNestedProject()
    const firstServerDir = join(root, "api")
    const secondServerDir = join(root, "admin")
    await Promise.all([
      mkdir(join(firstServerDir, "collections"), { recursive: true }),
      mkdir(join(secondServerDir, "collections"), { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(firstServerDir, "collections/meals.ts"), collectionModule("meals")),
      writeFile(join(secondServerDir, "collections/audit.ts"), collectionModule("audit")),
    ])

    const plugin = sourcePlugin()
    const handlers = await plugin.api.prepareSources({
      projectRoot: root,
      serverDirs: [firstServerDir, secondServerDir],
    })

    expect(handlers.map((handler: { route: string }) => handler.route)).toEqual(["/api/audit", "/api/meals"])
    await expect(readFile(join(root, ".vitehub/types/source/collections.d.ts"), "utf8")).resolves.toContain(
      JSON.stringify(join(firstServerDir, "collections/meals.ts")),
    )

    await writeFile(join(secondServerDir, "collections/meals.ts"), collectionModule("meals"))
    await expect(
      plugin.api.prepareSources({
        projectRoot: root,
        serverDirs: [firstServerDir, secondServerDir],
      }),
    ).rejects.toThrow('Collection name "meals" is defined in more than one server directory')
  })

  it("rejects case-only Collection route-module collisions across server directories", async () => {
    const { root } = await createNestedProject()
    const firstServerDir = join(root, "api")
    const secondServerDir = join(root, "admin")
    await Promise.all([
      mkdir(join(firstServerDir, "collections"), { recursive: true }),
      mkdir(join(secondServerDir, "collections"), { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(firstServerDir, "collections/Meals.ts"), collectionModule("Meals")),
      writeFile(join(secondServerDir, "collections/meals.ts"), collectionModule("meals")),
    ])

    await expect(
      sourcePlugin().api.prepareSources({
        projectRoot: root,
        serverDirs: [firstServerDir, secondServerDir],
      }),
    ).rejects.toThrow(
      'Collection names "Meals" and "meals" generate the same route module on case-insensitive filesystems',
    )
  })

  it("preserves an explicitly empty server directory selection", async () => {
    const { root } = await createNestedProject()
    await mkdir(join(root, "server/collections"), { recursive: true })
    await Promise.all([
      writeFile(join(root, "server/collections/meals.ts"), collectionModule("meals")),
      writeFile(join(root, "server/content.ts"), contentModule()),
    ])

    const plugin = sourcePlugin()
    await plugin.api.prepareSources({ projectRoot: root })
    const collectionTypes = join(root, ".vitehub/types/source/collections.d.ts")
    const collectionRoute = join(root, ".vitehub/source/routes/meals.mjs")
    const contentRoute = join(root, ".vitehub/content/route.mjs")
    const timestamps = await Promise.all([collectionTypes, collectionRoute, contentRoute].map(async file => (await stat(file)).mtimeMs))
    await plugin.api.prepareSources({ projectRoot: root })
    await expect(Promise.all([collectionTypes, collectionRoute, contentRoute].map(async file => (await stat(file)).mtimeMs))).resolves.toEqual(timestamps)

    const handlers = await plugin.api.prepareSources({
      projectRoot: root,
      serverDirs: [],
    })

    expect(handlers).toEqual([])
    await expect(readFile(collectionTypes, "utf8")).rejects.toThrow()
    await expect(readFile(collectionRoute, "utf8")).rejects.toThrow()
    await expect(readFile(contentRoute, "utf8")).rejects.toThrow()
  })

  it("preserves configured server directories across Vite lifecycle refreshes", async () => {
    const { root, viteRoot } = await createNestedProject()
    const serverDir = join(root, "api")
    await mkdir(join(serverDir, "collections"), { recursive: true })
    await writeFile(join(serverDir, "collections/meals.ts"), collectionModule("meals"))

    const plugin = sourcePlugin()
    await configResolved(plugin)({
      root: viteRoot,
      [VITEHUB_SERVER_DIRS]: [serverDir],
    })
    await buildStart(plugin).call({ environment: { config: { root: viteRoot } } })

    await expect(readFile(join(root, ".vitehub/source/routes/meals.mjs"), "utf8")).resolves.toContain(
      JSON.stringify(pathToFileURL(join(serverDir, "collections/meals.ts")).href),
    )
  })

  it("keeps build lifecycle refreshes scoped across interleaved project roots", async () => {
    const first = await createNestedProject()
    const second = await createNestedProject()
    const firstCollection = join(first.root, "server/collections/meals.ts")
    const secondCollection = join(second.root, "server/collections/drinks.ts")
    await Promise.all([
      mkdir(dirname(firstCollection), { recursive: true }),
      mkdir(dirname(secondCollection), { recursive: true }),
    ])
    await Promise.all([
      writeFile(firstCollection, collectionModule("meals")),
      writeFile(secondCollection, collectionModule("drinks")),
    ])
    const plugin = sourcePlugin()
    await configResolved(plugin)({ root: first.viteRoot })
    await configResolved(plugin)({ root: second.viteRoot })
    await rm(firstCollection)

    await buildStart(plugin).call({ environment: { config: { root: first.viteRoot } } })

    await expect(readFile(join(first.root, ".vitehub/types/source/collections.d.ts"), "utf8")).rejects.toThrow()
    await expect(readFile(join(second.root, ".vitehub/types/source/collections.d.ts"), "utf8")).resolves.toContain(
      JSON.stringify(secondCollection),
    )
  })

  it("prepares Source declarations before lifecycle aggregation without a global hook barrier", async () => {
    const { root, viteRoot } = await createNestedProject()
    const generatedDeclaration = join(root, ".vitehub/source/delayed.d.ts")
    const prepareSources = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
      await mkdir(join(root, ".vitehub/source"), { recursive: true })
      await writeFile(generatedDeclaration, "export {}\n")
    })
    const typesPlugin = viteHubTypesPlugin({ prepareSources })
    await configResolved(typesPlugin)({ root: viteRoot })

    expect(typesPlugin.buildEnd).toBeTypeOf("function")
    await buildEnd(typesPlugin)()

    expect(prepareSources).toHaveBeenCalledWith({ projectRoot: root, serverDirs: undefined })
    await expect(readFile(join(root, ".vitehub/types.d.ts"), "utf8")).resolves.toContain(
      "./source/delayed.d.ts",
    )
  })
})
