import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { collectViteHubDefinitionInspectors, collectViteHubResourceSummaries } from "@vite-hub/internal/inspect"

import { build as esbuild } from "esbuild"
import { afterEach, describe, expect, it, vi } from "vitest"
import { VITEHUB_FEATURES, VITEHUB_PREPARE } from "@vite-hub/internal/build/vite"
import { build as viteBuild, resolveConfig, type AliasOptions } from "vite"

import type { SandboxTaskRegistryEntry } from "../../src/task/runtime/state.ts"

const tempDirs: string[] = []

function idHook(hook: unknown): (id: string) => string | undefined | Promise<string | undefined> {
  const handler: unknown = typeof hook === "function" ? hook : Reflect.get(Object(hook), "handler")
  if (typeof handler !== "function") throw new TypeError("Expected a Vite hook.")
  // SAFETY: The Sandbox Task state hooks take an id and return a resolved id or module source.
  return handler as (id: string) => string | undefined | Promise<string | undefined>
}
const realpathMock = vi.hoisted(() => ({ windowsSeparators: false }))
const runtimePreparationMock = vi.hoisted(() => ({
  // SAFETY: The test hook assigns this callback only after the hoisted mock has been initialized.
  afterPrepare: undefined as (() => Promise<void>) | undefined,
  // SAFETY: The test hook assigns this callback only after the hoisted mock has been initialized.
  beforePrepare: undefined as (() => Promise<void>) | undefined,
}))

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...original,
    async realpath(...args: Parameters<typeof original.realpath>) {
      const path = await original.realpath(...args)
      if (realpathMock.windowsSeparators && typeof path === "string" && basename(path) === ".runtime-generations")
        return path.replaceAll("/", "\\")
      return path
    },
  }
})

vi.mock("../../src/task/internal/runtime-preparation.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/task/internal/runtime-preparation.ts")>()
  return {
    ...original,
    async prepareSandboxTaskRuntime(...args: Parameters<typeof original.prepareSandboxTaskRuntime>) {
      await runtimePreparationMock.beforePrepare?.()
      const prepared = await original.prepareSandboxTaskRuntime(...args)
      await runtimePreparationMock.afterPrepare?.()
      return prepared
    },
  }
})

function createDeferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function readAlias(alias: AliasOptions | undefined, id: string) {
  if (Array.isArray(alias)) {
    return alias.find((entry) => {
      if (typeof entry.find === "string") return entry.find === id
      return entry.find.test(id)
    })?.replacement
  }

  return (alias as Record<string, string> | undefined)?.[id]
}

type SandboxTaskNitroPlugin = Pick<import("../../src/task/vite.ts").SandboxTaskVitePlugin, "nitro">

function createSandboxTaskNitroLifecycle(
  plugin: SandboxTaskNitroPlugin,
  initial: Array<string | RegExp> = [],
) {
  const options: Parameters<SandboxTaskNitroPlugin["nitro"]["setup"]>[0]["options"] = { noExternals: initial }
  let buildBefore: (() => void) | undefined
  plugin.nitro.setup({
    hooks: {
      hook(name: string, callback: (...args: never[]) => void) {
        expect(name).toBe("build:before")
        buildBefore = callback
      },
    },
    options,
  })
  return () => {
    expect(buildBefore).toBeTypeOf("function")
    buildBefore!()
    return options
  }
}

function readSandboxTaskNitroNoExternals(
  plugin: SandboxTaskNitroPlugin,
  initial: Array<string | RegExp> = [],
) {
  return createSandboxTaskNitroLifecycle(plugin, initial)().noExternals as Array<string | RegExp>
}

async function createViteRoot(parentDir = tmpdir()) {
  const rootDir = await mkdtemp(join(parentDir, "vitehub-sandbox-task-vite-"))
  tempDirs.push(rootDir)
  await writeFile(join(rootDir, "package.json"), JSON.stringify({
    name: "vitehub-sandbox-task-vite-fixture",
    private: true,
    type: "module",
  }, null, 2))
  await symlink(
    resolve(import.meta.dirname, "../../../../node_modules"),
    join(rootDir, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  )
  await mkdir(join(rootDir, "src/tools"), { recursive: true })
  await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
    `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
    ``,
    `export default defineSandboxTask({ handler: async () => ({ ok: true }) })`,
    ``,
  ].join("\n"))
  return rootDir
}

afterEach(async () => {
  realpathMock.windowsSeparators = false
  runtimePreparationMock.afterPrepare = undefined
  runtimePreparationMock.beforePrepare = undefined
  await Promise.all(tempDirs.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe("hubSandboxTask", () => {
  it("omits Sandbox Task Definitions when the plugin is disabled", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask(false)
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => Promise<unknown>
    await configHook({ root: rootDir }, { command: "build", mode: "production" })

    const inspectors = await collectViteHubDefinitionInspectors([plugin])
    expect(inspectors).toEqual([])
  })

  it("lists the Cloudflare Durable Object and Container as host resources", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare", name: "image-optimizer" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => Promise<unknown>
    await configHook({ root: rootDir, plugins: [{ name: "nitro:main" }], nitro: { preset: "cloudflare-module" } }, { command: "build", mode: "production" })

    await expect(collectViteHubResourceSummaries([plugin])).resolves.toEqual([
      expect.objectContaining({ binding: "SANDBOX", host: "cloudflare", kind: "cloudflare-durable-object", name: "Sandbox", owner: "sandbox" }),
      expect.objectContaining({ host: "cloudflare", kind: "cloudflare-container", name: "image-optimizer", owner: "sandbox" }),
    ])
  })

  it("rejects the former provider key instead of picking the host driver", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    // SAFETY: An app config without types still passes the former key.
    const plugin = hubSandboxTask({ provider: "vercel" } as never)
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => Promise<unknown>

    await expect(configHook({ root: rootDir, plugins: [{ name: "nitro:main" }], nitro: { preset: "cloudflare-module" } }, { command: "build", mode: "production" })).rejects.toMatchObject({
      code: "SANDBOX_TASK_RENAMED_PROVIDER_KEY",
      fix: expect.stringContaining('`sandboxTask: { driver: "vercel" }`'),
    })
  })

  it("lists no host resources for the Vercel provider", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => Promise<unknown>
    await configHook({ root: rootDir }, { command: "build", mode: "production" })

    await expect(collectViteHubResourceSummaries([plugin])).resolves.toEqual([])
  })

  it("reports the chosen size in the Container resource", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare", cpu: 1, memory: 8192, maxInstances: 30 })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => Promise<unknown>
    const userConfig = { root: rootDir, plugins: [{ name: "nitro:main" }], nitro: { preset: "cloudflare-module" } as Record<string, any> }
    await configHook(userConfig, { command: "build", mode: "production" })

    expect(userConfig.nitro.cloudflare.wrangler.containers[0]).toMatchObject({ instance_type: "standard-3", max_instances: 30 })
    await expect(collectViteHubResourceSummaries([plugin])).resolves.toContainEqual(expect.objectContaining({
      kind: "cloudflare-container",
      note: expect.stringContaining("Instance type standard-3 (2 vCPU, 8192 MiB memory), at most 30 instances."),
    }))
  })

  it("exposes Vite Sandbox state", async () => {
    const rootDir = await createViteRoot(process.cwd())
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const providerImportAliases: Record<string, string> = {}
    const plugin = hubSandboxTask({
      driver: "vercel",
      providerImportAliases,
      providerImportSpecifier: "vite-hub/sandbox/task",
    } as never)
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    const resolveId = idHook(plugin.resolveId)
    const load = idHook(plugin.load)

    const configResult = await configHook({
      root: rootDir,
      [VITEHUB_FEATURES]: { sandboxTask: {
        driver: "vercel",
      } },
    }, {
      command: "serve",
      mode: "development",
    })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const resolvedId = await resolveId("#vitehub/sandbox-task")
    const code = await load(resolvedId as string)

    expect(code).toContain('"driver": "vercel"')
    const idFilter = (hook: unknown) => Reflect.get(Object(Reflect.get(Object(hook), "filter")), "id") as RegExp
    const ids = ["#vitehub/sandbox-task", resolvedId as string, "#vitehub/sandbox-task-registry", "#vitehub/sandbox-task/state", "@vite-hub/sandbox/task", "/app/server/api/run.ts"]
    expect(ids.filter(id => idFilter(plugin.resolveId).test(id))).toEqual(["#vitehub/sandbox-task", "\0vitehub:sandbox-task:state"])
    expect(ids.filter(id => idFilter(plugin.load).test(id))).toEqual(["#vitehub/sandbox-task", "\0vitehub:sandbox-task:state"])
    const alias = (configResult as { resolve: { alias: AliasOptions } }).resolve.alias
    const registryAlias = readAlias(alias, "#vitehub-sandbox-task-registry")!
    const providerLoaderAlias = readAlias(alias, "vitehub-sandbox-task-provider-loader")!
    const configEnvironment = plugin.configEnvironment as (name: string, environment: { consumer: "client" | "server" }) => unknown
    const serverConfig = configEnvironment("ssr", { consumer: "server" }) as { resolve: { alias: AliasOptions } }
    const sandboxTaskAlias = readAlias(serverConfig.resolve.alias, "@vite-hub/sandbox/task")!

    expect(readAlias(alias, "@vite-hub/sandbox/task")).toBeUndefined()
    expect(sandboxTaskAlias).toContain(".vitehub/sandbox-task/runtime/sandbox-task.mjs")
    expect(providerImportAliases).not.toHaveProperty("@vite-hub/sandbox/task")
    expect(providerImportAliases["vite-hub/sandbox/task"]).toBe(sandboxTaskAlias)
    expect(providerImportAliases["vitehub-sandbox-task-provider-loader"]).toBe(providerLoaderAlias)

    await configHook({ root: rootDir, [VITEHUB_FEATURES]: { sandboxTask: false } }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })
    expect(providerImportAliases).not.toHaveProperty("@vite-hub/sandbox/task")
    expect(providerImportAliases).not.toHaveProperty("vite-hub/sandbox/task")
    expect(providerImportAliases).not.toHaveProperty("vitehub-sandbox-task-provider-loader")
    expect(registryAlias).toContain(".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs")
    expect(providerLoaderAlias).toContain(".vitehub/sandbox-task/sandbox-task-provider-loader.mjs")
    expect(readAlias(alias, "@vite-hub/sandbox/task/runtime/state")).toBeUndefined()
    expect(readAlias(alias, "@vite-hub/sandbox/task/runtime/provider-loader")).toContain(".vitehub/sandbox-task/sandbox-task-provider-loader.mjs")

    const [facade, registry, providerLoader] = await Promise.all([
      readFile(sandboxTaskAlias, "utf8"),
      readFile(registryAlias, "utf8"),
      readFile(providerLoaderAlias, "utf8"),
    ])
    expect(facade).toContain("setSandboxTaskRuntimeConfig")
    expect(facade).toContain("setSandboxTaskRuntimeRegistry(sandboxTaskRegistry)")
    expect(facade).toContain('import("@vite-hub/sandbox/internal/task/runtime/providers/local")')
    expect(facade).toContain("export * from")
    expect(facade).not.toContain("providerImportAliases")
    expect(facade).not.toContain("@vite-hub/kv/runtime/upstash-driver")
    const facadePackageImports = [
      facade.match(/import \{ setSandboxTaskRuntimeConfig, setSandboxTaskRuntimeLocalProvider, setSandboxTaskRuntimeRegistry \} from "([^"]+)"/)?.[1],
      facade.match(/export \* from "([^"]+)"/)?.[1],
    ].filter((specifier): specifier is string => Boolean(specifier))
    expect(facadePackageImports).toEqual([
      "@vite-hub/sandbox/task/runtime/state",
      "@vite-hub/sandbox/internal/task/runtime",
    ])
    expect(facade).toContain('from "./sandbox-task-registry.mjs"')
    expect(facade).toContain(`from ${JSON.stringify(providerLoaderAlias)}`)
    expect(registry).toContain('"tools/release-notes"')
    expect(providerLoader).toContain("resolveTaskSandbox")
    const providerRuntimeSpecifier = providerLoader.match(/from "([^"]+)"/)?.[1]
    if (!providerRuntimeSpecifier)
      throw new Error("Expected the generated provider loader to import its runtime.")
    expect(providerRuntimeSpecifier).toBe("@vite-hub/sandbox/internal/task/runtime/providers/vercel")
    expect(providerLoader).not.toContain("import('./providers/vercel.js')")
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task.d.ts"), "utf8")).resolves.toContain('"tools/release-notes"')
  })

  it("loads a discovered __proto__ Definition from the generated registry", async () => {
    const rootDir = await createViteRoot()
    await writeFile(join(rootDir, "src/__proto__.sandbox-task.ts"), [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `export default defineSandboxTask({ timeout: 5000, handler: async () => ({ message: "prototype sandbox" }) })`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "build", mode: "production" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const registryFile = await realpath(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs"))
    const { default: registry }: { default: Record<string, () => Promise<{ default: SandboxTaskRegistryEntry }>> } = await import(pathToFileURL(registryFile).href)

    expect(Object.keys(registry)).toEqual(["__proto__", "tools/release-notes"])
    expect(Object.hasOwn(registry, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(registry)).toBe(Object.prototype)
    const { default: definition } = await registry["__proto__"]!()
    expect(definition.options).toEqual({ timeout: 5000 })
    expect(definition.bundle.modules[definition.bundle.entry]).toContain("prototype sandbox")
  })

  it("loads only the selected generated Definition payload", async () => {
    const rootDir = await createViteRoot()
    await writeFile(join(rootDir, "src/tools/unrelated.sandbox-task.ts"), [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `export default defineSandboxTask({ handler: async () => ({ unrelated: true }) })`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const registryFile = await realpath(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs"))
    const unrelatedFile = await realpath(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__unrelated.mjs"))
    const unrelatedContents = await readFile(unrelatedFile, "utf8")
    const loadedMarker = "__vitehubSandboxTaskUnrelatedDefinitionLoaded"
    Reflect.deleteProperty(globalThis, loadedMarker)
    await writeFile(unrelatedFile, [
      `globalThis.${loadedMarker} = true`,
      unrelatedContents,
    ].join("\n"))

    const registryModule: { default: Record<string, () => Promise<unknown>> } = await import(pathToFileURL(registryFile).href)
    expect(Reflect.get(globalThis, loadedMarker)).toBeUndefined()
    await expect(registryModule.default["tools/release-notes"]?.()).resolves.toBeDefined()
    expect(Reflect.get(globalThis, loadedMarker)).toBeUndefined()
    await expect(registryModule.default["tools/unrelated"]?.()).resolves.toBeDefined()
    expect(Reflect.get(globalThis, loadedMarker)).toBe(true)
    Reflect.deleteProperty(globalThis, loadedMarker)
  })

  it("accepts direct integration options", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const resolveId = idHook(plugin.resolveId)
    const load = idHook(plugin.load)

    await configHook({
      root: rootDir,
    }, {
      command: "serve",
      mode: "development",
    })

    const resolvedId = await resolveId("#vitehub/sandbox-task")
    const code = await load(resolvedId as string)

    expect(code).toContain('"driver": "vercel"')
  })

  it("keeps project definitions when Nuxt owns a custom nested Vite root", async () => {
    const rootDir = await createViteRoot()
    const appDir = join(rootDir, "src/client")
    await mkdir(appDir, { recursive: true })
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>

    await configHook({ root: rootDir, __vitehubProjectRoot: rootDir }, { command: "build", mode: "production" })
    await configResolved({ root: appDir, resolve: { alias: [] } })

    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs"), "utf8"))
      .resolves.toContain('"tools/release-notes"')
  })

  it("does not discover conflicting Definitions when Sandbox is disabled", async () => {
    const rootDir = await createViteRoot()
    await mkdir(join(rootDir, "server/sandbox-tasks/tools/release-notes"), { recursive: true })
    await writeFile(join(rootDir, "server/sandbox-tasks/tools/release-notes/index.ts"), [
      `export default async function run() { return { ok: true } }`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask(false)
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>

    await expect(configHook({ root: rootDir }, { command: "build", mode: "production" })).resolves.toBeDefined()
  })

  it("keeps default Sandbox inert when the Vite root has no package manifest", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-sandbox-task-vite-"))
    tempDirs.push(rootDir)
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask()
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>

    await expect(configHook({ root: rootDir }, { command: "build", mode: "production" })).resolves.toBeDefined()
  })

  it("exposes hosting inference and normalized runtime config through sandbox state", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask()
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const resolveId = idHook(plugin.resolveId)
    const load = idHook(plugin.load)

    await configHook({ root: rootDir, nitro: { preset: "vercel" } }, { command: "serve", mode: "development" })

    const resolvedId = await resolveId("#vitehub/sandbox-task")
    const code = await load(resolvedId as string)

    expect(code).toContain('"hosting": "vercel"')
    expect(code).toContain('"driver": "vercel"')
    expect(code).toContain('"token": ""')
    expect(code).toContain('"teamId": ""')
    expect(code).toContain('"projectId": ""')
  })

  it("bundles generated definitions with auto-imports and Vite aliases", async () => {
    const rootDir = await createViteRoot()
    await mkdir(join(rootDir, "src/lib"), { recursive: true })
    await writeFile(join(rootDir, "src/lib/message.ts"), `export const message = "from alias"\n`)
    await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
      `import { message } from "@/lib/message"`,
      ``,
      `export default defineSandboxTask({ handler: async () => ({ message }) })`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: AliasOptions } }) => unknown | Promise<unknown>

    await configHook({
      root: rootDir,
      resolve: {
        alias: {
          "@": join(rootDir, "src"),
        },
      },
    }, {
      command: "serve",
      mode: "development",
    })
    await configResolved({
      root: rootDir,
      resolve: {
        alias: [
          {
            find: "@",
            replacement: join(rootDir, "src"),
          },
        ],
      },
    })

    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs"), "utf8")).resolves.toContain("from alias")
  })

  it.each(["cloudflare", "vercel"] as const)("omits self-contained Definition projects for the %s provider", async (provider) => {
    const rootDir = await createViteRoot()
    await mkdir(join(rootDir, "src/lib"), { recursive: true })
    await writeFile(join(rootDir, "src/lib/message.ts"), `export const message = "self-contained"\n`)
    await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
      `import { basename } from "node:path"`,
      `import { message } from "../lib/message.ts"`,
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `export default defineSandboxTask({ handler: async () => ({ message, name: basename("/tmp/value") }) })`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: provider })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>

    await configHook({ root: rootDir }, { command: "build", mode: "production" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const generated = await readFile(
      join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs"),
      "utf8",
    )
    const artifact = JSON.parse(generated.slice("export default ".length))
    expect(artifact.bundle).not.toHaveProperty("project")
    expect(artifact.bundle.entry).toBe("definition.js")
    expect(artifact.bundle.modules[artifact.bundle.entry]).toContain('from "node:path"')
    expect(artifact.bundle.modules[artifact.bundle.entry]).toContain("self-contained")
  })

  it.each(["cloudflare", "vercel"] as const)("honors explicit Definition project policy for the %s provider", async (provider) => {
    const rootDir = await createViteRoot()
    await mkdir(join(rootDir, "node_modules/kleur"), { recursive: true })
    await writeFile(join(rootDir, "node_modules/kleur/package.json"), JSON.stringify({
      exports: "./index.js",
      name: "kleur",
      type: "module",
    }))
    await writeFile(join(rootDir, "node_modules/kleur/index.js"), `export default { green: value => \`green:\${value}\` }\n`)
    await writeFile(join(rootDir, "package.json"), JSON.stringify({
      dependencies: { kleur: "^4.1.5" },
      name: "vitehub-sandbox-task-vite-fixture",
      private: true,
      type: "module",
    }))
    await writeFile(join(rootDir, "src/tools/self-contained.sandbox-task.ts"), [
      `import { readFile } from "node:fs/promises"`,
      `import kleur from "kleur"`,
      `export default defineSandboxTask({`,
      `  project: false,`,
      `  async handler(path: string) {`,
      `    await readFile(path)`,
      `    return kleur.green("ready")`,
      `  },`,
      `})`,
    ].join("\n"))
    await writeFile(join(rootDir, "src/tools/forced-project.sandbox-task.ts"), [
      `const definition = defineSandboxTask({`,
      `  project: true,`,
      `  handler: async () => "project",`,
      `})`,
      `export default definition`,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: provider })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>

    await configHook({ root: rootDir }, { command: "build", mode: "production" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const selfContainedSource = await readFile(
      join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__self-contained.mjs"),
      "utf8",
    )
    const selfContained = JSON.parse(selfContainedSource.slice("export default ".length))
    expect(selfContained).not.toHaveProperty("options.project")
    expect(selfContained.bundle).not.toHaveProperty("project")
    expect(selfContained.bundle.entry).toBe("definition.js")
    expect(selfContained.bundle.modules[selfContained.bundle.entry]).toContain("green:")
    expect(selfContained.bundle.modules[selfContained.bundle.entry]).not.toContain('from "kleur"')

    const forcedProjectSource = await readFile(
      join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__forced-project.mjs"),
      "utf8",
    )
    const forcedProject = JSON.parse(forcedProjectSource.slice("export default ".length))
    expect(forcedProject).not.toHaveProperty("options.project")
    expect(forcedProject.bundle.project.packagePath).toBe(".")
    expect(forcedProject.bundle.entry).toBe(".vitehub-sandbox-task/definition.js")
  })

  it("preserves the nearest package project for a Definition", async () => {
    const rootDir = await createViteRoot()
    await mkdir(join(rootDir, "node_modules/kleur"), { recursive: true })
    await writeFile(join(rootDir, "node_modules/kleur/package.json"), JSON.stringify({
      exports: "./index.js",
      name: "kleur",
      type: "module",
    }))
    await writeFile(join(rootDir, "node_modules/kleur/index.js"), `export default { green: value => \`green:\${value}\` }\n`)
    await writeFile(join(rootDir, "package.json"), JSON.stringify({
      dependencies: { kleur: "^4.1.5" },
      packageManager: "pnpm@10.33.0",
      private: true,
      type: "module",
    }, null, 2))
    await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
      `import kleur from "kleur"`,
      `export default defineSandboxTask({ handler: async () => ({ message: kleur.green("ready") }) })`,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: AliasOptions } }) => unknown | Promise<unknown>

    await configHook({ root: rootDir }, { command: "build", mode: "production" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const generated = await readFile(
      join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs"),
      "utf8",
    )
    const artifact = JSON.parse(generated.slice("export default ".length))
    expect(artifact.bundle.modules[artifact.bundle.entry]).toContain("ready")
    expect(artifact.bundle.modules[artifact.bundle.entry]).toContain('from "kleur"')
    expect(artifact.bundle.project.packagePath).toBe(".")
    expect(artifact.bundle.project.install.command).toBe("pnpm")
  })

  it("keeps Node built-ins out of definition bundle aliases", async () => {
    const rootDir = await createViteRoot()
    await mkdir(join(rootDir, "src/lib"), { recursive: true })
    await writeFile(join(rootDir, "src/lib/version.ts"), `export const version = "from slash alias"\n`)
    await writeFile(join(rootDir, "src/lib/process.ts"), `export const processAlias = "from process slash alias"\n`)
    await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
      `import { execFileSync } from "node:child_process"`,
      `import { version } from "@/lib/version"`,
      `import { processAlias } from "process/"`,
      ``,
      `export default defineSandboxTask({ handler: async () => ({ processAlias, version, node: execFileSync(process.execPath, ["--version"]).toString() }) })`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: AliasOptions } }) => unknown | Promise<unknown>

    await configHook({ root: rootDir }, { command: "build", mode: "production" })
    await configResolved({
      root: rootDir,
      resolve: {
        alias: [
          { find: "process/", replacement: join(rootDir, "src/lib/process.ts") },
          { find: "node:child_process", replacement: "/virtual/child-process" },
          { find: "#root/", replacement: "/" },
          { find: "@/", replacement: `${join(rootDir, "src")}/` },
        ],
      },
    })

    const definition = await readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs"), "utf8")
    expect(definition).toContain("node:child_process")
    expect(definition).not.toContain("/virtual/child-process")
    expect(definition).toContain("from slash alias")
    expect(definition).not.toContain("from process slash alias")
  })

  it("builds an executable package entry for a Cloudflare Nitro host", async () => {
    const rootDir = await createViteRoot()
    await rm(join(rootDir, "src/tools/release-notes.sandbox-task.ts"))
    const packageRoot = join(rootDir, "server/sandbox-tasks/example")
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(rootDir, "src/server.ts"), `export const ready = true\n`)
    await writeFile(join(packageRoot, "package.json"), JSON.stringify({
      private: true,
      type: "module",
      vitehub: { sandboxTask: { timeout: 30_000 } },
    }))
    await writeFile(join(packageRoot, "helper.ts"), `export const ok = true\n`)
    await writeFile(join(packageRoot, "index.ts"), [
      `import { ok } from "./helper.ts"`,
      `export default async function run(payload: { value: string }) {`,
      `  await Promise.resolve()`,
      `  return { ok, value: payload.value }`,
      `}`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    let resolvedNitro: any

    await viteBuild({
      appType: "custom",
      build: {
        rolldownOptions: { input: join(rootDir, "src/server.ts") },
        write: false,
      },
      nitro: { preset: "cloudflare-module" } as Record<string, any>,
      plugins: [
        hubSandboxTask(),
        {
          name: "nitro:main",
          configResolved(config: { nitro?: unknown }) {
            resolvedNitro = config.nitro
          },
        },
      ],
      root: rootDir,
    } as never)

    expect(resolvedNitro.cloudflare.wrangler.containers).toMatchObject([{ class_name: "Sandbox" }])
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs"), "utf8")).resolves.toContain('"example"')
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/sandbox-task-provider-loader.mjs"), "utf8")).resolves.toContain("resolveTaskSandbox")
    const generatedDefinition = await readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/example.mjs"), "utf8")
    expect(JSON.parse(generatedDefinition.slice("export default ".length))).toMatchObject({
      bundle: {
        execution: "module",
        project: {
          files: { "package.json": expect.any(Object) },
          install: { command: "npm" },
        },
      },
      options: { timeout: 30_000 },
    })
    const generatedTypes = await readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task.d.ts"), "utf8")
    expect(generatedTypes).toContain("TArgs extends [] ? unknown : TArgs[0]")
  })

  it("keeps Cloudflare output inert without Sandbox Task Definitions", async () => {
    const rootDir = await createViteRoot()
    await rm(join(rootDir, "src/tools/release-notes.sandbox-task.ts"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask()
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: Record<string, any>) => unknown | Promise<unknown>
    const resolveId = idHook(plugin.resolveId)
    const load = idHook(plugin.load)
    const userConfig = {
      root: rootDir,
      nitro: { preset: "cloudflare-module" } as Record<string, any>,
      plugins: [{ name: "nitro:main" }],
    }

    await configHook(userConfig, { command: "build", mode: "production" })
    await configResolved({ ...userConfig, resolve: { alias: [] } })

    expect(userConfig.nitro).toMatchObject({ preset: "cloudflare-module" })
    const stateId = await resolveId("#vitehub/sandbox-task")
    expect(await load(stateId as string)).toContain('"sandboxTask": false')
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/Dockerfile"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" })
  })

  it("keeps unsupported hosting inert without Sandbox Task Definitions", async () => {
    const rootDir = await createViteRoot()
    await rm(join(rootDir, "src/tools/release-notes.sandbox-task.ts"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask()
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>

    await expect(configHook({
      root: rootDir,
      nitro: { preset: "netlify" },
    }, { command: "build", mode: "production" })).resolves.toBeDefined()
  })

  it("infers Cloudflare from the Nitro preset environment", async () => {
    const rootDir = await createViteRoot()
    const previousPreset = process.env.NITRO_PRESET
    process.env.NITRO_PRESET = "cloudflare-module"
    try {
      const { hubSandboxTask } = await import("../../src/task/vite.ts")
      const plugin = hubSandboxTask()
      const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
      const userConfig = { root: rootDir, plugins: [{ name: "nitro:main" }], nitro: {} as Record<string, any> }

      await configHook(userConfig, { command: "build", mode: "production" })

      expect(userConfig.nitro.cloudflare.wrangler.containers).toMatchObject([{ class_name: "Sandbox" }])
    }
    finally {
      if (typeof previousPreset === "undefined") delete process.env.NITRO_PRESET
      else process.env.NITRO_PRESET = previousPreset
    }
  })

  it("composes Cloudflare Sandbox into Nitro output", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({
      driver: "cloudflare",
      name: "image-optimizer",
    })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: Record<string, any>) => unknown | Promise<unknown>
    const existingPlugin = { name: "application-plugin" }
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: {
        preset: "cloudflare-module",
        cloudflare: {
          wrangler: {
            compatibility_flags: ["custom"],
            migrations: [{ tag: "existing", new_sqlite_classes: ["Existing"] }],
            routes: ["example.com/*"],
          },
        },
        output: {
          serverDir: ".nitro/server/output",
        },
        rollupConfig: { external: "application-runtime", plugins: existingPlugin },
      },
    }

    await configHook(userConfig, { command: "build", mode: "production" })
    expect((userConfig.nitro.cloudflare.wrangler as any).containers[0].image).toBe("../../../.vitehub/sandbox-task/Dockerfile")
    userConfig.nitro.output.serverDir = ".nitro/server/final/output"
    await configResolved({ ...userConfig, resolve: { alias: [] } })

    expect(userConfig.nitro.cloudflare.wrangler).toMatchObject({
      compatibility_flags: ["custom", "nodejs_compat"],
      containers: [{
        class_name: "Sandbox",
        image: "../../../../.vitehub/sandbox-task/Dockerfile",
        image_build_context: "../../../..",
        instance_type: "standard-1",
        max_instances: 12,
        name: "image-optimizer",
      }],
      durable_objects: {
        bindings: [{ name: "SANDBOX", class_name: "Sandbox" }],
      },
      migrations: [
        { tag: "existing", new_sqlite_classes: ["Existing"] },
        { tag: "v1", new_sqlite_classes: ["Sandbox"] },
      ],
      routes: ["example.com/*"],
    })
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/Dockerfile"), "utf8"))
      .resolves.toMatch(/^FROM docker\.io\/cloudflare\/sandbox:1\.\d+\.\d+ AS sandbox-tools\n[\s\S]*FROM docker\.io\/library\/node:[\s\S]* --no-install-recommends ca-certificates git procps tini && [\s\S]*COPY --from=sandbox-tools \/usr\/local\/bin\/sandbox-shim \/usr\/local\/bin\/sandbox-shim[\s\S]*corepack@0\.34\.5[\s\S]*corepack enable pnpm yarn[\s\S]*ENTRYPOINT \["\/usr\/bin\/tini", "--"\]\nCMD \["sleep", "infinity"\]/)

    const configuredNitro = userConfig.nitro as typeof userConfig.nitro & {
      rollupConfig: {
        external: unknown
        plugins: Array<{
          load: { filter: { id: RegExp }, handler: (id: string) => string }
          name: string
          resolveId: { filter: { id: RegExp } }
          renderChunk: (code: string, chunk: { exports: string[], fileName: string, isEntry: boolean }) => { code: string }
        }>
      }
    }
    expect(configuredNitro.rollupConfig.plugins[0]).toBe(existingPlugin)
    expect(configuredNitro.rollupConfig.external).toEqual(["application-runtime", "cloudflare:workers"])
    const rollupPlugin = configuredNitro.rollupConfig.plugins[1]
    expect(rollupPlugin.name).toBe("vitehub-sandbox-task-cloudflare-exports:Sandbox")
    const exportsModule = rollupPlugin.load.handler("\0virtual:vitehub-sandbox-task-cloudflare-exports")
    const ids = ["virtual:vitehub-sandbox-task-cloudflare-exports", "\0virtual:vitehub-sandbox-task-cloudflare-exports", "@cloudflare/sandbox", "@vite-hub/sandbox/internal/cloudflare", "@cloudflare/sandbox/openai", "@vite-hub/sandbox", "/app/server/api/run.ts"]
    expect(ids.filter(id => rollupPlugin.resolveId.filter.id.test(id))).toEqual(["virtual:vitehub-sandbox-task-cloudflare-exports", "@cloudflare/sandbox", "@vite-hub/sandbox/internal/cloudflare"])
    expect(ids.filter(id => rollupPlugin.load.filter.id.test(id))).toEqual(["\0virtual:vitehub-sandbox-task-cloudflare-exports"])
    expect(exportsModule).toContain("import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'")
    expect(exportsModule).toContain("import { Files, SandboxFileError } from '@cloudflare/sandbox'")
    expect(exportsModule)
      .toContain("export class SandboxOutbound extends createCloudflareSandboxOutbound({ WorkerEntrypoint }) {}")
    expect(exportsModule)
      .toContain("export class Sandbox extends createCloudflareSandboxDurableObject({ DurableObject, Files, outboundEntrypoint: 'SandboxOutbound', SandboxFileError })")
    expect(rollupPlugin.renderChunk("export default {}", { exports: ["default"], isEntry: true, fileName: "server.js" }).code)
      .toContain(`export { Sandbox, SandboxOutbound } from "./sandbox-task-cloudflare-exports.mjs"`)
    expect(rollupPlugin.renderChunk("export default {}", { exports: ["default"], isEntry: true, fileName: "entries/server.js" }).code)
      .toContain(`export { Sandbox, SandboxOutbound } from "../sandbox-task-cloudflare-exports.mjs"`)
  })

  it("preserves an application-owned Cloudflare Sandbox container", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare", name: "generated-name" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: Record<string, any>) => unknown | Promise<unknown>
    const container = {
      class_name: "Sandbox",
      image: "./custom.Dockerfile",
      instance_type: "standard-1",
      max_instances: 2,
      name: "application-owned",
    }
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: {
        preset: "cloudflare-module",
        cloudflare: { wrangler: { containers: [container] } },
      },
    }

    await configHook(userConfig, { command: "build", mode: "production" })
    await configResolved({ ...userConfig, resolve: { alias: [] } })

    await expect(collectViteHubResourceSummaries([plugin])).resolves.toContainEqual(
      expect.objectContaining({ kind: "cloudflare-container", name: "application-owned" }),
    )

    expect(userConfig.nitro.cloudflare.wrangler.containers[0]).toBe(container)
    expect(userConfig.nitro.cloudflare.wrangler.containers).toEqual([{
      class_name: "Sandbox",
      image: "./custom.Dockerfile",
      instance_type: "standard-1",
      max_instances: 2,
      name: "application-owned",
    }])
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/Dockerfile"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" })
    const [rollupPlugin] = (userConfig.nitro as typeof userConfig.nitro & {
      rollupConfig: { plugins: Array<{ renderChunk: (code: string, chunk: { exports: string[], fileName: string, isEntry: boolean }) => unknown }> }
    }).rollupConfig.plugins
    expect(rollupPlugin.renderChunk("export class Sandbox {}", { exports: ["Sandbox"], isEntry: true, fileName: "index.mjs" })).toBeNull()
    expect(rollupPlugin.renderChunk("class Worker {}; export { Worker as Sandbox }", { exports: ["Sandbox"], isEntry: true, fileName: "index.mjs" })).toBeNull()
    expect(rollupPlugin.renderChunk("class Sandbox {}; export { Sandbox as Worker }", { exports: ["Worker"], isEntry: true, fileName: "index.mjs" }))
      .toMatchObject({ code: expect.stringContaining(`export { Sandbox, SandboxOutbound } from "./sandbox-task-cloudflare-exports.mjs"`) })
    expect(rollupPlugin.renderChunk("export * from './sandbox-task.mjs'", { exports: ["Other"], isEntry: true, fileName: "index.mjs" }))
      .toMatchObject({ code: expect.stringContaining(`export { Sandbox, SandboxOutbound }`) })
    expect(rollupPlugin.renderChunk("export * from './sandbox-task.mjs'", { exports: ["Sandbox"], isEntry: true, fileName: "index.mjs" })).toBeNull()
    expect(rollupPlugin.renderChunk("export default {}", { exports: ["default"], isEntry: false, fileName: "chunk.mjs" })).toBeNull()
  })

  it("rejects conflicting Cloudflare container build contexts", async () => {
    const { finalizeCloudflareWranglerConfig } = await import("../../src/task/internal/shared/cloudflare-wrangler.ts")
    const target = {
      cloudflare: {
        wrangler: {
          containers: [
            { class_name: "Sandbox", image: "./Dockerfile", image_build_context: "../app" },
            { class_name: "Sandbox", image: "./Dockerfile", image_build_context: "../sandbox" },
          ],
        },
      },
    }

    expect(() => finalizeCloudflareWranglerConfig(target))
      .toThrow('Conflicting Cloudflare container "Sandbox"')
  })

  it("completes only the required image fields on a partial Cloudflare Sandbox container", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare", name: "generated-name" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: Record<string, any>) => unknown | Promise<unknown>
    const container = {
      class_name: "Sandbox",
      instance_type: "standard-1",
      max_instances: 2,
      name: "application-owned",
    }
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: {
        preset: "cloudflare-module",
        cloudflare: { wrangler: { containers: [container] } },
        output: { serverDir: ".output/server" },
      },
    }

    await configHook(userConfig, { command: "build", mode: "production" })
    await configResolved({ ...userConfig, resolve: { alias: [] } })

    expect(userConfig.nitro.cloudflare.wrangler.containers[0]).toBe(container)
    expect(userConfig.nitro.cloudflare.wrangler.containers).toEqual([{
      class_name: "Sandbox",
      image: "../../.vitehub/sandbox-task/Dockerfile",
      image_build_context: "../..",
      instance_type: "standard-1",
      max_instances: 2,
      name: "application-owned",
    }])
  })

  it("completes partial containers configured without Nitro", async () => {
    const { configureCloudflareSandbox } = await import("../../src/task/cloudflare.ts")
    const container = { class_name: "Sandbox", instance_type: "standard-1" }
    const target = { cloudflare: { wrangler: { containers: [container] } } }

    configureCloudflareSandbox(target)

    expect(container).toEqual({
      class_name: "Sandbox",
      image: "./Dockerfile",
      instance_type: "standard-1",
      max_instances: 12,
    })
  })

  it("rejects an existing Cloudflare migration tag without changing it", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const migrations = [{ tag: "v1", new_sqlite_classes: ["Existing"] }]
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: {
        preset: "cloudflare-module",
        cloudflare: { wrangler: { migrations } },
      },
    }

    await expect(configHook(userConfig, { command: "build", mode: "production" }))
      .rejects.toThrow('Cloudflare migration tag "v1" is already in use')
    expect(userConfig.nitro.cloudflare.wrangler).toEqual({
      migrations: [{ tag: "v1", new_sqlite_classes: ["Existing"] }],
    })
  })

  it("preserves existing Cloudflare migration fields and order", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: {
        preset: "cloudflare-module",
        cloudflare: {
          wrangler: {
            migrations: [{ tag: "z-initial", new_classes: ["AnalysisState"] }],
          },
        },
      },
    }

    await configHook(userConfig, { command: "build", mode: "production" })

    expect(userConfig.nitro.cloudflare.wrangler.migrations).toEqual([
      { tag: "z-initial", new_classes: ["AnalysisState"] },
      { tag: "v1", new_sqlite_classes: ["Sandbox"] },
    ])
  })

  it("defers migration validation until Vite config composition completes", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: Record<string, any>) => unknown | Promise<unknown>
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: {
        preset: "cloudflare-module",
        cloudflare: { wrangler: {
          durable_objects: { bindings: [
            { name: "APPLICATION", class_name: "ApplicationState" },
          ] },
          migrations: [] as Array<{ tag: string, new_sqlite_classes: string[] }>,
        } },
      },
    }

    await expect(configHook(userConfig, { command: "build", mode: "production" }))
      .resolves.toBeDefined()
    userConfig.nitro.cloudflare.wrangler.migrations.unshift({
      tag: "application-v1",
      new_sqlite_classes: ["ApplicationState"],
    })

    await expect(configResolved({ ...userConfig, resolve: { alias: [] } }))
      .resolves.toBeUndefined()
    expect(userConfig.nitro.cloudflare.wrangler.migrations).toEqual([
      { tag: "application-v1", new_sqlite_classes: ["ApplicationState"] },
      { tag: "v1", new_sqlite_classes: ["Sandbox"] },
    ])
  })

  it("merges every operation from duplicate Cloudflare migration tags", async () => {
    const { finalizeCloudflareWranglerConfig } = await import("../../src/task/internal/shared/cloudflare-wrangler.ts")
    const target = { cloudflare: { wrangler: { migrations: [
      { tag: "v1", new_classes: ["Legacy"], new_sqlite_classes: ["Existing"] },
      {
        tag: "v1",
        deleted_classes: ["Removed"],
        new_sqlite_classes: ["Sandbox"],
        renamed_classes: [{ from: "Old", to: "Renamed" }],
        transferred_classes: [{ from: "Remote", from_script: "source-worker", to: "Local" }],
      },
      { tag: "v1", deleted_classes: ["Removed"], new_classes: ["Legacy"] },
    ] } } }

    finalizeCloudflareWranglerConfig(target)

    expect(target.cloudflare.wrangler.migrations).toEqual([{
      tag: "v1",
      deleted_classes: ["Removed"],
      new_classes: ["Legacy"],
      new_sqlite_classes: ["Existing", "Sandbox"],
      renamed_classes: [{ from: "Old", to: "Renamed" }],
      transferred_classes: [{ from: "Remote", from_script: "source-worker", to: "Local" }],
    }])
  })

  it("validates Durable Object bindings against replayed migration state", async () => {
    const { finalizeCloudflareWranglerConfig } = await import("../../src/task/internal/shared/cloudflare-wrangler.ts")
    const migrations = [
      { tag: "v1", new_sqlite_classes: ["Legacy", "Removed"] },
      {
        tag: "v2",
        deleted_classes: ["Removed"],
        renamed_classes: [{ from: "Legacy", to: "Current" }],
      },
    ]
    const target = (classNames: string[]) => ({ cloudflare: { wrangler: {
      durable_objects: { bindings: classNames.map(class_name => ({ class_name, name: class_name.toUpperCase() })) },
      migrations,
    } } })

    expect(() => finalizeCloudflareWranglerConfig(target(["Current"]))).not.toThrow()
    expect(() => finalizeCloudflareWranglerConfig(target(["Legacy", "Removed"])))
      .toThrow("Missing Cloudflare durable object migration entries for: Legacy, Removed.")
  })

  it("does not require local migrations for external Durable Object bindings", async () => {
    const { finalizeCloudflareWranglerConfig } = await import("../../src/task/internal/shared/cloudflare-wrangler.ts")
    const target = { cloudflare: { wrangler: { durable_objects: { bindings: [
      { name: "REMOTE", class_name: "RemoteObject", script_name: "other-worker" },
    ] } } } }

    expect(() => finalizeCloudflareWranglerConfig(target)).not.toThrow()
  })

  it("rejects Wrangler exports before adding legacy migrations", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const wrangler = { exports: { Existing: "Existing" } }
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: { preset: "cloudflare-module", cloudflare: { wrangler } },
    }

    await expect(configHook(userConfig, { command: "build", mode: "production" }))
      .rejects.toThrow("cannot compose legacy migrations")
    expect(userConfig.nitro.cloudflare.wrangler).toBe(wrangler)
  })

  it("rejects a colliding Cloudflare Durable Object binding before mutation", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const wrangler = {
      durable_objects: { bindings: [{ name: "SANDBOX", class_name: "Existing" }] },
    }
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: { preset: "cloudflare-module", cloudflare: { wrangler } },
    }

    await expect(configHook(userConfig, { command: "build", mode: "production" }))
      .rejects.toThrow('Cloudflare Durable Object binding "SANDBOX" is already in use')
    expect(userConfig.nitro.cloudflare.wrangler).toBe(wrangler)
    expect(wrangler).toEqual({
      durable_objects: { bindings: [{ name: "SANDBOX", class_name: "Existing" }] },
    })
  })

  it("does not compose Cloudflare output for a non-Cloudflare Nitro host", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: { preset: "vercel" } as Record<string, any>,
    }

    await configHook(userConfig, { command: "build", mode: "production" })

    expect(userConfig.nitro).toEqual({ preset: "vercel" })
    const patterns = readSandboxTaskNitroNoExternals(plugin)
    expect(patterns).toHaveLength(2)
    expect(patterns).toContain("@vite-hub/sandbox")
  })

  it("keeps a late-resolved non-Cloudflare Nitro preset authoritative", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: Record<string, any>) => unknown | Promise<unknown>
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: {},
    }

    await configHook(userConfig, { command: "build", mode: "production" })
    expect(userConfig.nitro).toEqual({})

    const resolvedConfig = { ...userConfig, nitro: { preset: "vercel" }, resolve: { alias: [] } }
    await configResolved(resolvedConfig)

    expect(resolvedConfig.nitro).toEqual({ preset: "vercel" })
    expect(readSandboxTaskNitroNoExternals(plugin)).toContain("@cloudflare/sandbox")
  })

  it.each([
    ["cloudflare-module", "cloudflare", "@cloudflare", "vercel"],
    ["vercel", "vercel", "@vercel", "cloudflare"],
  ])("bundles only the %s Sandbox provider into Nitro", async (preset, provider, sdkScope, otherProvider) => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: provider as "cloudflare" | "vercel" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: { preset },
    }
    await configHook(userConfig, { command: "build", mode: "production" })
    const runNitroBuildBefore = createSandboxTaskNitroLifecycle(plugin, [/existing/])

    const nitroOptions = runNitroBuildBefore()
    const patterns = nitroOptions.noExternals as Array<string | RegExp>
    const aliases = nitroOptions.alias as Record<string, string>
    expect(patterns).toHaveLength(3)
    expect(patterns).toContain("@vite-hub/sandbox")
    expect(patterns).toContain(`${sdkScope}/sandbox`)
    expect(patterns).not.toContain(`@${otherProvider}/sandbox`)
    expect(aliases["vitehub-sandbox-task-provider-loader"]).toContain("sandbox-task-provider-loader.mjs")
    expect(Object.keys(aliases)).toEqual(expect.arrayContaining([
      "#vitehub-sandbox-task-provider-loader",
      "@vite-hub/sandbox/task/runtime/provider-loader",
      "virtual:vitehub-sandbox-task-provider-loader",
      "vitehub-sandbox-task-provider-loader",
    ]))
  })

  it("points the framework import at the stable Sandbox entry in Nitro, which bundles without Vite in Nuxt 4.7", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel", providerImportAliases: {}, providerImportSpecifier: "vite-hub/sandbox/task" } as never)
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    await configHook({ root: rootDir, plugins: [{ name: "nitro:main" }], nitro: {} }, { command: "build", mode: "production" })

    const aliases = createSandboxTaskNitroLifecycle(plugin)().alias as Record<string, string>
    expect(aliases["vite-hub/sandbox/task"]).toBe(join(rootDir, ".vitehub/sandbox-task/sandbox-task-entry.mjs"))
    expect(aliases).not.toHaveProperty("@vite-hub/sandbox/task")
  })

  it.skipIf(process.platform === "win32")("rebuilds a Nitro dev route after the initial Sandbox generation is pruned", async () => {
    const rootDir = await createViteRoot()
    const { build, createNitro } = await import("nitro/builder")
    const { rolldown } = await import("vite/rolldown")
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const options = { driver: "vercel" as const, unsafeHostProcess: true, providerImportAliases: {}, providerImportSpecifier: "vite-hub/sandbox/task" }
    const plugin = hubSandboxTask(options)
    const refresh = () => resolveConfig({ root: rootDir, plugins: [plugin] }, "serve")
    await refresh()

    const facade = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task.mjs")
    const initialFacade = await realpath(facade)
    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    const route = join(rootDir, "server/api/release-notes.ts")
    const writeRoute = (label: string) => writeFile(route, [
      'import { runSandboxTask } from "vite-hub/sandbox/task"',
      `export default async () => ({ route: ${JSON.stringify(label)}, result: await runSandboxTask("tools/release-notes", {}) })`,
    ].join("\n"))
    await mkdir(dirname(route), { recursive: true })
    await writeRoute("initial")
    const nitro = await createNitro({ rootDir, dev: true, builder: "rolldown", deps: { install: false }, modules: [plugin.nitro] })
    const stopAfterConfig = new Error("Nitro dev resolver captured")
    let resolveOptions: Parameters<typeof rolldown>[0]["resolve"]
    try {
      nitro.hooks.hook("build:config", (_nitro, config) => {
        resolveOptions = config.rolldown?.resolve
        throw stopAfterConfig
      })
      await expect(build(nitro)).rejects.toBe(stopAfterConfig)
    }
    finally {
      await nitro.close()
    }
    const runRoute = async (label: string) => {
      const bundle = await rolldown({ cwd: rootDir, input: route, resolve: resolveOptions, platform: "node", external: [/^@vite-hub\/sandbox\//] })
      const output = join(rootDir, `${label}.mjs`)
      try {
        await bundle.write({ file: output, codeSplitting: false })
      }
      finally {
        await bundle.close()
      }
      const handler = await import(pathToFileURL(output).href)
      return await handler.default()
    }
    await expect(runRoute("initial")).resolves.toEqual({ route: "initial", result: [undefined, { ok: true }] })
    for (const version of [1, 2]) {
      await writeFile(definition, [
        'import { defineSandboxTask } from "@vite-hub/sandbox/task"',
        `export default defineSandboxTask({ handler: async () => ({ version: ${version} }) })`,
      ].join("\n"))
      await refresh()
    }
    await expect(lstat(initialFacade)).rejects.toMatchObject({ code: "ENOENT" })
    await writeRoute("updated")
    await expect(runRoute("updated")).resolves.toEqual({ route: "updated", result: [undefined, { version: 2 }] })
  })

  it("does not contribute Nitro Sandbox externals when Sandbox is disabled", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask(false)
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const userConfig = { root: rootDir, nitro: {} }
    await configHook(userConfig, { command: "build", mode: "production" })
    const runNitroBuildBefore = createSandboxTaskNitroLifecycle(plugin, [/existing/])

    const nitroOptions = runNitroBuildBefore()
    expect(nitroOptions.noExternals).toEqual([/existing/])
    expect(nitroOptions).not.toHaveProperty("alias")
  })

  it("removes early environment-selected Cloudflare output when Nitro resolves away", async () => {
    const rootDir = await createViteRoot()
    const previousPreset = process.env.NITRO_PRESET
    process.env.NITRO_PRESET = "cloudflare-module"
    try {
      const { hubSandboxTask } = await import("../../src/task/vite.ts")
      const plugin = hubSandboxTask({ driver: "cloudflare" })
      const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
      const configResolved = plugin.configResolved as unknown as (config: Record<string, any>) => unknown | Promise<unknown>
      const nitro: Record<string, any> = {}
      const userConfig = { root: rootDir, plugins: [{ name: "nitro:main" }], nitro }

      await configHook(userConfig, { command: "build", mode: "production" })
      expect(nitro.cloudflare.wrangler.containers).toHaveLength(1)

      const resolvedConfig = { ...userConfig, nitro: { preset: "vercel" } as Record<string, any>, resolve: { alias: [] } }
      await configResolved(resolvedConfig)

      expect(nitro).toEqual({})
      expect(resolvedConfig.nitro).toEqual({ preset: "vercel" })
      expect(readSandboxTaskNitroNoExternals(plugin)).toContain("@cloudflare/sandbox")
    }
    finally {
      if (typeof previousPreset === "undefined") delete process.env.NITRO_PRESET
      else process.env.NITRO_PRESET = previousPreset
    }
  })

  it("does not reuse an application Dockerfile for the generated Sandbox image", async () => {
    const rootDir = await createViteRoot()
    await writeFile(join(rootDir, "Dockerfile"), "FROM node:24\n")
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, any>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const userConfig = {
      root: rootDir,
      plugins: [{ name: "nitro:main" }],
      nitro: { preset: "cloudflare-module" },
    }

    await configHook(userConfig, { command: "build", mode: "production" })

    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/Dockerfile"), "utf8"))
      .resolves.toMatch(/^FROM docker\.io\/cloudflare\/sandbox:/)
    await expect(readFile(join(rootDir, "Dockerfile"), "utf8")).resolves.toBe("FROM node:24\n")
  })

  it("defers generated definition bundling until Vite aliases are resolved", async () => {
    const rootDir = await createViteRoot()
    await mkdir(join(rootDir, "src/lib"), { recursive: true })
    await writeFile(join(rootDir, "src/lib/message.ts"), `export const message = "from late alias"\n`)
    await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
      `import { message } from "#late/message"`,
      ``,
      `export default defineSandboxTask({ handler: async () => ({ message }) })`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: AliasOptions } }) => unknown | Promise<unknown>

    await configHook({
      root: rootDir,
    }, {
      command: "serve",
      mode: "development",
    })
    await configResolved({
      root: rootDir,
      resolve: {
        alias: [
          {
            find: "#late",
            replacement: join(rootDir, "src/lib"),
          },
        ],
      },
    })

    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs"), "utf8")).resolves.toContain("from late alias")
  })

  it("lets Vite config override direct integration options", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "cloudflare" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const resolveId = idHook(plugin.resolveId)
    const load = idHook(plugin.load)

    await configHook({
      root: rootDir,
      [VITEHUB_FEATURES]: { sandboxTask: {
        driver: "vercel",
      } },
    }, {
      command: "serve",
      mode: "development",
    })

    const resolvedId = await resolveId("#vitehub/sandbox-task")
    const code = await load(resolvedId as string)

    expect(code).toContain('"driver": "vercel"')
  })

  it("preserves explicit disabled sandbox config in feature state", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask(false)
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const resolveId = idHook(plugin.resolveId)
    const load = idHook(plugin.load)

    await configHook({
      root: rootDir,
    }, {
      command: "serve",
      mode: "development",
    })

    const resolvedId = await resolveId("#vitehub/sandbox-task")
    const code = await load(resolvedId as string)

    expect(code).toContain('"config": false')
    expect(code).toContain('"sandboxTask": false')
  })

  it("adds server-environment markers through the Environment API", async () => {
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask()
    const configEnvironment = plugin.configEnvironment as (name: string, environment: { consumer: "client" | "server" }) => unknown

    expect(configEnvironment("rsc", { consumer: "server" })).toEqual({
      define: {
        __VITEHUB_ENVIRONMENT_SANDBOX__: "\"rsc\"",
      },
      resolve: {
        alias: expect.arrayContaining([
          expect.objectContaining({
            find: "vitehub-sandbox-task-provider-loader",
            replacement: expect.stringContaining("runtime/provider-loader"),
          }),
        ]),
        noExternal: ["@vite-hub/sandbox"],
      },
    })
    expect(configEnvironment("client", { consumer: "client" })).toBeUndefined()
  })

  it.each(["deno-deploy", "netlify"])("rejects implicit Sandbox providers for %s hosting", async (hosting) => {
    const { resolveSandboxTaskFeatureConfig } = await import("../../src/task/feature.ts")
    expect(() => resolveSandboxTaskFeatureConfig({}, hosting)).toThrow("does not support " + (hosting === "deno-deploy" ? "deno" : "netlify"))
  })

  it("selects the container driver for node-server hosting", async () => {
    const { resolveSandboxTaskFeatureConfig } = await import("../../src/task/feature.ts")
    expect(resolveSandboxTaskFeatureConfig({}, "node-server")).toMatchObject({ driver: "container" })
  })

  it("keeps the runtime provider loader available when provider is inferred later", async () => {
    const { createSandboxTaskFeaturePlan } = await import("../../src/task/feature.ts")
    const plan = await createSandboxTaskFeaturePlan({}, [], {
      aliasPath: "/tmp/vitehub-sandbox-task/index.js",
    }, {})

    expect(plan.aliases).toContainEqual(expect.objectContaining({
      key: "vitehub-sandbox-task-provider-loader",
      value: expect.stringContaining("runtime/provider-loader"),
    }))
  })

  it("emits a vercel-only provider loader when only the vercel sdk is installed", async () => {
    const { createSandboxTaskFeaturePlan } = await import("../../src/task/feature.ts")
    const plan = await createSandboxTaskFeaturePlan({}, [], {
      aliasPath: "/tmp/vitehub-sandbox-task/index.js",
    }, {
      "@vercel/sandbox": "1.0.0",
    })

    expect(plan.aliases).toContainEqual(expect.objectContaining({
      key: "vitehub-sandbox-task-provider-loader",
      artifactKey: "sandbox-task-provider-loader",
    }))
    expect(plan.artifacts).toContainEqual(expect.objectContaining({
      key: "sandbox-task-provider-loader",
    }))
  })

  it("emits a cloudflare-only provider loader when only the cloudflare sdk is installed", async () => {
    const { createSandboxTaskFeaturePlan } = await import("../../src/task/feature.ts")
    const plan = await createSandboxTaskFeaturePlan({}, [], {
      aliasPath: "/tmp/vitehub-sandbox-task/index.js",
    }, {
      "@cloudflare/sandbox": "1.0.0",
    })

    expect(plan.aliases).toContainEqual(expect.objectContaining({
      key: "vitehub-sandbox-task-provider-loader",
      artifactKey: "sandbox-task-provider-loader",
    }))
    expect(plan.artifacts).toContainEqual(expect.objectContaining({
      key: "sandbox-task-provider-loader",
    }))
  })

  it("rejects generated sandbox artifact path collisions", async () => {
    const { createSandboxTaskFeaturePlan } = await import("../../src/task/feature.ts")

    await expect(createSandboxTaskFeaturePlan({}, [
      { handler: "/tmp/tools/release-notes.ts", kind: "definition", name: "tools/release-notes", source: "vite-suffix", _meta: { filename: "tools/release-notes", sourcePath: "/tmp/tools/release-notes.ts" } },
      { handler: "/tmp/tools__release-notes.ts", kind: "definition", name: "tools__release-notes", source: "vite-suffix", _meta: { filename: "tools__release-notes", sourcePath: "/tmp/tools__release-notes.ts" } },
    ], {
      aliasPath: "/tmp/vitehub-sandbox-task/index.js",
    }, {})).rejects.toThrow("generate the same artifact path")
  })

  it("emits explicit Cloudflare targets without definitions", async () => {
    const { createSandboxTaskFeaturePlan } = await import("../../src/task/feature.ts")
    const plan = await createSandboxTaskFeaturePlan({ driver: "cloudflare", name: "custom-sandbox" }, [], {
      aliasPath: "/tmp/vitehub-sandbox-task/index.js",
    }, {})

    expect(plan.cloudflare).toEqual({
      binding: "SANDBOX",
      className: "Sandbox",
      migrationTag: "v1",
      name: "custom-sandbox",
    })
  })

  it("keeps the active runtime intact across independent concurrent writers", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugins = Array.from({ length: 4 }, () => hubSandboxTask({ driver: "vercel" }))
    const resolvedConfig = { root: rootDir, resolve: { alias: [] as [] } }

    await Promise.all(plugins.map(async (plugin) => {
      const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
      await configHook({ root: rootDir }, { command: "build", mode: "production" })
    }))
    await Promise.all(plugins.map(async (plugin) => {
      const configResolved = plugin.configResolved as unknown as (config: typeof resolvedConfig) => unknown | Promise<unknown>
      await configResolved(resolvedConfig)
    }))

    const runtimeDir = join(rootDir, ".vitehub/sandbox-task/runtime")
    const activeGeneration = await realpath(runtimeDir)
    const generations = await readdir(join(rootDir, ".vitehub/sandbox-task/.runtime-generations"))
    expect(generations).toHaveLength(2)
    expect(generations).toContain(basename(activeGeneration))
    await expect(readFile(join(runtimeDir, "sandbox-task.mjs"), "utf8")).resolves.toContain("setSandboxTaskRuntimeRegistry(sandboxTaskRegistry)")
  })

  it("refreshes generated artifacts during sandbox definition hot updates", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({
      root: rootDir,
    }, {
      command: "serve",
      mode: "development",
    })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const configEnvironment = plugin.configEnvironment as (name: string, environment: { consumer: "client" | "server" }) => unknown
    const sandboxTaskAlias = readAlias((configEnvironment("ssr", { consumer: "server" }) as { resolve: { alias: AliasOptions } }).resolve.alias, "@vite-hub/sandbox/task")!
    const registryAlias = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs")
    const definitionArtifact = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    const previousResolvedSandbox = await realpath(sandboxTaskAlias)
    const previousResolvedRegistry = await realpath(registryAlias)
    const previousResolvedDefinition = await realpath(definitionArtifact)
    const previousFacadeModule: { default: Record<string, () => Promise<unknown>> } = await import(pathToFileURL(previousResolvedSandbox).href)
    const loadPreviousDefinition = previousFacadeModule.default["tools/release-notes"]
    if (!loadPreviousDefinition)
      throw new Error("Expected the previous sandbox registry to contain tools/release-notes.")
    const definitionImport = "./sandbox-task-definitions/tools__release-notes.mjs"
    await expect(readFile(previousResolvedRegistry, "utf8")).resolves.toContain(JSON.stringify(definitionImport))
    expect(resolve(dirname(previousResolvedRegistry), definitionImport)).toBe(previousResolvedDefinition)
    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    const invalidated: string[] = []
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: {
        moduleGraph: {
          getModuleById: (id: string) => { id: string } | undefined
          invalidateModule: (module: { id: string }) => void
        }
      }
    }) => Promise<void>

    await writeFile(definition, [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      ``,
      `export default defineSandboxTask({ handler: async () => ({ message: "updated" }) })`,
      ``,
    ].join("\n"))
    await handleHotUpdate({
      file: definition,
      server: {
        moduleGraph: {
          getModuleById(id) {
            if ([sandboxTaskAlias, registryAlias, definitionArtifact].includes(id) || id.includes("/.runtime-generations/"))
              return { id }
          },
          invalidateModule(module) {
            invalidated.push(module.id)
          },
        },
      },
    })

    const currentResolvedDefinition = await realpath(definitionArtifact)
    expect(invalidated).toEqual(expect.arrayContaining([
      sandboxTaskAlias,
      registryAlias,
      definitionArtifact,
      previousResolvedSandbox,
      previousResolvedRegistry,
      previousResolvedDefinition,
      await realpath(sandboxTaskAlias),
      await realpath(registryAlias),
      currentResolvedDefinition,
    ]))
    const currentResolvedRegistry = await realpath(registryAlias)
    await expect(readFile(previousResolvedRegistry, "utf8")).resolves.toContain(JSON.stringify(definitionImport))
    await expect(readFile(currentResolvedRegistry, "utf8")).resolves.toContain(JSON.stringify(definitionImport))
    expect(resolve(dirname(currentResolvedRegistry), definitionImport)).toBe(currentResolvedDefinition)
    await expect(readFile(definitionArtifact, "utf8")).resolves.toContain("updated")

    await writeFile(definition, "export default { handler: async () => ({ message: 'latest' }) }\n")
    await handleHotUpdate({
      file: definition,
      server: {
        moduleGraph: {
          getModuleById: () => undefined,
          invalidateModule: () => {},
        },
      },
    })
    const generations = await readdir(join(rootDir, ".vitehub/sandbox-task/.runtime-generations"))
    expect(generations).toHaveLength(2)
    await expect(readFile(previousResolvedDefinition, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await expect(loadPreviousDefinition()).resolves.toBeDefined()
  })

  it("invalidates each generated runtime before starting the next hot refresh", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const configEnvironment = plugin.configEnvironment as (name: string, environment: { consumer: "client" | "server" }) => unknown
    const sandboxTaskAlias = readAlias((configEnvironment("ssr", { consumer: "server" }) as { resolve: { alias: AliasOptions } }).resolve.alias, "@vite-hub/sandbox/task")!
    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    const invalidated: string[] = []
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: {
        moduleGraph: {
          getModuleById: (id: string) => { id: string }
          invalidateModule: (module: { id: string }) => void
        }
      }
    }) => Promise<void>
    const context = {
      file: definition,
      server: {
        moduleGraph: {
          getModuleById: (id: string) => ({ id }),
          invalidateModule: (module: { id: string }) => invalidated.push(module.id),
        },
      },
    }

    const firstPrepared = createDeferred()
    const releaseFirst = createDeferred()
    const secondStarted = createDeferred()
    let preparation = 0
    runtimePreparationMock.beforePrepare = async () => {
      preparation += 1
      if (preparation === 2)
        secondStarted.resolve()
    }
    runtimePreparationMock.afterPrepare = async () => {
      if (preparation === 1) {
        firstPrepared.resolve()
        await releaseFirst.promise
      }
    }

    await writeFile(definition, "export default { handler: async () => ({ message: 'first' }) }\n")
    const firstUpdate = handleHotUpdate(context)
    await firstPrepared.promise
    const firstGenerationSandbox = await realpath(sandboxTaskAlias)

    await writeFile(definition, "export default { handler: async () => ({ message: 'second' }) }\n")
    const secondUpdate = handleHotUpdate(context)
    releaseFirst.resolve()
    await secondStarted.promise

    expect(invalidated).toContain(firstGenerationSandbox)
    await Promise.all([firstUpdate, secondUpdate])
    await expect(readFile(sandboxTaskAlias, "utf8")).resolves.toContain("setSandboxTaskRuntimeConfig")
  })

  it.each(["native", "Windows"])("reloads server environments that still import a previous runtime generation with %s realpath separators", async (separators) => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const configEnvironment = plugin.configEnvironment as (name: string, environment: { consumer: "client" | "server" }) => unknown
    const sandboxTaskAlias = readAlias((configEnvironment("nitro", { consumer: "server" }) as { resolve: { alias: AliasOptions } }).resolve.alias, "@vite-hub/sandbox/task")!
    const staleFacade = await realpath(sandboxTaskAlias)
    type TestModule = { id: string, importers: Set<TestModule> }
    const importer: TestModule = { id: join(rootDir, "server/api/image.post.ts"), importers: new Set() }
    const facadeModule: TestModule = { id: staleFacade, importers: new Set([importer]) }
    const createEnvironment = (consumer: "client" | "server") => {
      const invalidated: unknown[][] = []
      const sent: unknown[] = []
      return {
        invalidated,
        sent,
        environment: {
          config: { consumer },
          hot: { send: (payload: unknown) => sent.push(payload) },
          moduleGraph: {
            idToModuleMap: new Map([[importer.id, importer], [facadeModule.id, facadeModule]]),
            invalidateModule: (module: TestModule, ...args: unknown[]) => invalidated.push([module.id, ...args]),
          },
        },
      }
    }
    const nitro = createEnvironment("server")
    const client = createEnvironment("client")
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: {
        environments: Record<string, ReturnType<typeof createEnvironment>["environment"]>
        moduleGraph: { getModuleById: () => undefined, invalidateModule: () => void }
      }
    }) => Promise<void>

    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    await writeFile(definition, "export default { handler: async () => ({ message: 'updated' }) }\n")
    realpathMock.windowsSeparators = separators === "Windows"
    await handleHotUpdate({
      file: definition,
      server: {
        environments: { client: client.environment, nitro: nitro.environment },
        moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} },
      },
    })

    expect(await realpath(sandboxTaskAlias)).not.toBe(staleFacade)
    expect(nitro.invalidated).toEqual([[staleFacade], [importer.id]])
    expect(nitro.sent).toEqual([{ type: "full-reload", triggeredBy: staleFacade }])
    expect(client.invalidated).toEqual([])
    expect(client.sent).toEqual([])
  })

  it.each(["cloudflare", "vercel"] as const)("bundles the generated %s runtime through stable paths with provider aliases", async (provider) => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const providerImportAliases: Record<string, string> = {}
    const plugin = hubSandboxTask({
      driver: provider,
      providerImportAliases,
      providerImportSpecifier: "vite-hub/sandbox/task",
    } as never)
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "build", mode: "production" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const stableFacade = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task.mjs")
    await viteBuild({
      build: {
        rolldownOptions: { external: provider === "cloudflare" ? ["cloudflare:workers"] : [] },
        ssr: stableFacade,
        write: false,
      },
      configFile: false,
      resolve: { alias: providerImportAliases, preserveSymlinks: provider === "cloudflare" },
      root: rootDir,
    })

    if (provider === "vercel") {
      const realFacade = await realpath(stableFacade)
      const [stableModule, realModule] = await Promise.all([
        import(`${pathToFileURL(stableFacade).href}?path=stable`),
        import(`${pathToFileURL(realFacade).href}?path=real`),
      ])
      expect(stableModule.default).toHaveProperty("tools/release-notes")
      expect(realModule.default).toHaveProperty("tools/release-notes")
    }

    await rm(join(rootDir, "node_modules"))
    const result = await esbuild({
      bundle: true,
      entryPoints: [stableFacade],
      format: "esm",
      platform: "node",
      external: provider === "cloudflare" ? ["cloudflare:*"] : [],
      alias: providerImportAliases,
      write: false,
    })

    expect(result.outputFiles[0]?.text).toContain("release-notes")
    expect(result.outputFiles[0]?.text).toContain(provider === "cloudflare" ? "resolveCloudflareTaskSandbox" : "resolveVercelTaskSandbox")
  })

  it("removes generated bundles for definitions that no longer exist", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const previousDefinition = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    await expect(readFile(previousDefinition, "utf8")).resolves.toContain("release-notes")

    await rm(join(rootDir, "src/tools/release-notes.sandbox-task.ts"))
    await writeFile(join(rootDir, "src/tools/next.sandbox-task.ts"), [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `export default defineSandboxTask({ handler: async () => ({ next: true }) })`,
      ``,
    ].join("\n"))
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    await expect(readFile(previousDefinition, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__next.mjs"), "utf8")).resolves.toContain("next")
  })

  it("writes declarations before Nuxt writes the referenced tsconfig files", async () => {
    const rootDir = await createViteRoot()
    await writeFile(join(rootDir, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: "./.nuxt/tsconfig.app.json" }, { path: "./.nuxt/tsconfig.server.json" }] }))
    await writeFile(join(rootDir, "src/tools/notes.ts"), "export const notes: string = 'from helper'\n")
    await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `import { notes } from "./notes"`,
      `export default defineSandboxTask({ handler: async () => ({ notes }) })`,
      ``,
    ].join("\n"))
    const { prepareSandboxTaskRuntime } = await import("../../src/task/internal/runtime-preparation.ts")
    const env = { command: "serve" as const, mode: "development" }

    await expect(prepareSandboxTaskRuntime({ env, userConfig: { root: rootDir } })).rejects.toThrow(/TSCONFIG_ERROR/)
    await prepareSandboxTaskRuntime({ env, userConfig: { root: rootDir, [VITEHUB_PREPARE]: true } })
    await expect(readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task.d.ts"), "utf8")).resolves.toContain('"tools/release-notes"')
    await expect(readdir(join(rootDir, ".vitehub/sandbox-task/runtime"))).resolves.toEqual(["sandbox-task.d.ts"])
  })

  it("leaves TypeScript path resolution to the runtime build and preserves the active runtime on prepare", async () => {
    const rootDir = await createViteRoot()
    await writeFile(join(rootDir, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths: { "@helpers/*": ["./src/tools/*"] } } }))
    await writeFile(join(rootDir, "src/tools/notes.ts"), "export const notes = 'from aliased helper'\n")
    await writeFile(join(rootDir, "src/tools/release-notes.sandbox-task.ts"), [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `import { notes } from "@helpers/notes"`,
      `export default defineSandboxTask({ project: false, handler: async () => ({ notes }) })`,
      ``,
    ].join("\n"))
    const { prepareSandboxTaskRuntime } = await import("../../src/task/internal/runtime-preparation.ts")
    const env = { command: "build" as const, mode: "production" }
    const prepare = { env, userConfig: { root: rootDir, [VITEHUB_PREPARE]: true } }
    const runtimeDir = join(rootDir, ".vitehub/sandbox-task/runtime")
    const bundle = join(runtimeDir, "sandbox-task-definitions/tools__release-notes.mjs")

    await prepareSandboxTaskRuntime(prepare)
    await expect(readFile(join(runtimeDir, "sandbox-task.d.ts"), "utf8")).resolves.toContain('"tools/release-notes"')
    await expect(lstat(bundle)).rejects.toMatchObject({ code: "ENOENT" })
    await prepareSandboxTaskRuntime({ env, userConfig: { root: rootDir } })
    await expect(readFile(bundle, "utf8")).resolves.toContain("from aliased helper")

    const facade = join(runtimeDir, "sandbox-task.mjs")
    const activeRuntime = await readFile(facade, "utf8")
    await writeFile(join(rootDir, "src/tools/next.sandbox-task.ts"), `export { default } from "./release-notes.sandbox-task"\n`)
    await prepareSandboxTaskRuntime(prepare)
    await expect(readFile(facade, "utf8")).resolves.toBe(activeRuntime)
    await expect(readFile(join(runtimeDir, "sandbox-task.d.ts"), "utf8")).resolves.toContain('"tools/next"')
  })

  it("keeps Windows definition fallbacks in the active runtime", async () => {
    const rootDir = await createViteRoot()
    const { prepareSandboxTaskRuntime } = await import("../../src/task/internal/runtime-preparation.ts")
    const options = {
      env: { command: "serve" as const, mode: "development" },
      platform: "win32" as const,
      userConfig: { root: rootDir },
    }

    await prepareSandboxTaskRuntime(options)
    const stableDefinition = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    const generationsDir = join(rootDir, ".vitehub/sandbox-task/.runtime-generations")
    const [previousGeneration] = (await readdir(generationsDir)).filter(entry => entry.startsWith("runtime-"))
    if (!previousGeneration)
      throw new Error("Expected the initial Windows runtime generation to exist.")
    const previousDefinition = join(generationsDir, previousGeneration, "sandbox-task-definitions/tools__release-notes.mjs")
    const previousFacadeModule: { default: Record<string, () => Promise<unknown>> } = await import(
      pathToFileURL(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task.mjs")).href,
    )
    const loadPreviousDefinition = previousFacadeModule.default["tools/release-notes"]
    if (!loadPreviousDefinition)
      throw new Error("Expected the previous Windows registry to contain tools/release-notes.")
    await expect(readFile(stableDefinition, "utf8")).resolves.toContain("release-notes")

    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    await writeFile(definition, "export default { handler: async () => ({ message: 'updated' }) }\n")
    await prepareSandboxTaskRuntime(options)
    await writeFile(definition, "export default { handler: async () => ({ message: 'latest' }) }\n")
    await prepareSandboxTaskRuntime(options)

    await expect(readFile(previousDefinition, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await expect(readFile(stableDefinition, "utf8")).resolves.toContain("latest")
    const activeFacade = await readFile(join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task.mjs"), "utf8")
    const activeGeneration = activeFacade.match(/^\/\/ vitehub-sandbox-task-generation: (runtime-[^\n]+)/)?.[1]
    if (!activeGeneration)
      throw new Error("Expected the active Windows runtime facade to identify its generation.")
    const activeRegistry = await readFile(join(generationsDir, activeGeneration, "sandbox-task-registry.mjs"), "utf8")
    expect(activeRegistry).toMatch(/^import .* from "@vite-hub\/sandbox\/task\/runtime\/state"/m)
    expect(activeRegistry).toMatch(/load: async \(\) => import\("\./)
    expect(activeRegistry).toMatch(/stablePath: "file:/)
    await rm(stableDefinition)
    await expect(loadPreviousDefinition()).resolves.toBeDefined()
  })

  it("keeps the provider loader that Nitro resolved at startup after a dev restart and later edits", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const startDevServer = async () => {
      const plugin = hubSandboxTask({ driver: "vercel" })
      const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
      const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
      await configHook({ root: rootDir, plugins: [{ name: "nitro:main" }], nitro: {} }, { command: "serve", mode: "development" })
      const nitroAliases = createSandboxTaskNitroLifecycle(plugin)().alias as Record<string, string>
      const providerLoaderAlias = nitroAliases["#vitehub-sandbox-task-provider-loader"]!
      const nitroProviderLoader = await realpath(providerLoaderAlias).catch(() => providerLoaderAlias)
      await configResolved({ root: rootDir, resolve: { alias: [] } })
      return { configResolved, nitroProviderLoader }
    }

    await startDevServer()
    const restarted = await startDevServer()
    await restarted.configResolved({ root: rootDir, resolve: { alias: [] } })
    await restarted.configResolved({ root: rootDir, resolve: { alias: [] } })

    await expect(readFile(restarted.nitroProviderLoader, "utf8")).resolves.toContain("resolveTaskSandbox")
  })

  it("keeps the last valid generated bundles when regeneration fails", async () => {
    const rootDir = await createViteRoot()
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    const generated = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    const previous = await readFile(generated, "utf8")
    expect((await lstat(join(rootDir, ".vitehub/sandbox-task/runtime"))).isSymbolicLink()).toBe(true)
    await writeFile(definition, "export default { handler: async () => {\n")

    await expect(configResolved({ root: rootDir, resolve: { alias: [] } })).rejects.toThrow()
    await expect(readFile(generated, "utf8")).resolves.toBe(previous)
  })

  it("refreshes generated options when a Sandbox project manifest changes", async () => {
    const rootDir = await createViteRoot()
    const projectDir = join(rootDir, "server/sandbox-tasks/example")
    const manifest = join(projectDir, "package.json")
    const definition = join(projectDir, "index.ts")
    await rm(join(rootDir, "src/tools/release-notes.sandbox-task.ts"))
    await mkdir(projectDir, { recursive: true })
    await writeFile(manifest, JSON.stringify({
      private: true,
      type: "module",
      vitehub: { sandboxTask: { timeout: 30_000 } },
    }))
    await writeFile(definition, "export default async function run() { return { ok: true } }\n")
    await writeFile(join(projectDir, "prompt.md"), "initial prompt")

    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({
      root: rootDir,
    }, {
      command: "serve",
      mode: "development",
    })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const configEnvironment = plugin.configEnvironment as (name: string, environment: { consumer: "client" | "server" }) => unknown
    const sandboxTaskAlias = readAlias((configEnvironment("ssr", { consumer: "server" }) as { resolve: { alias: AliasOptions } }).resolve.alias, "@vite-hub/sandbox/task")!
    const registryAlias = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs")
    const definitionArtifact = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/example.mjs")
    const invalidated: string[] = []
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: {
        moduleGraph: {
          getModuleById: (id: string) => { id: string } | undefined
          invalidateModule: (module: { id: string }) => void
        }
      }
    }) => Promise<void>
    const readTimeout = async () => {
      const generated = await readFile(definitionArtifact, "utf8")
      return JSON.parse(generated.slice("export default ".length)).options?.timeout
    }
    const readPrompt = async () => {
      const generated = await readFile(definitionArtifact, "utf8")
      const prompt = JSON.parse(generated.slice("export default ".length)).bundle.project.files["prompt.md"]
      return Buffer.from(prompt.contents, prompt.encoding).toString()
    }

    await expect(readTimeout()).resolves.toBe(30_000)
    await writeFile(manifest, JSON.stringify({
      private: true,
      type: "module",
      vitehub: { sandboxTask: { timeout: 60_000 } },
    }))
    await handleHotUpdate({
      file: manifest,
      server: {
        moduleGraph: {
          getModuleById(id) {
            if ([sandboxTaskAlias, registryAlias, definitionArtifact].includes(id))
              return { id }
          },
          invalidateModule(module) {
            invalidated.push(module.id)
          },
        },
      },
    })

    expect(invalidated).toEqual(expect.arrayContaining([sandboxTaskAlias, registryAlias, definitionArtifact]))
    await expect(readTimeout()).resolves.toBe(60_000)

    const prompt = join(projectDir, "prompt.md")
    await writeFile(prompt, "updated prompt")
    await handleHotUpdate({
      file: prompt,
      server: {
        moduleGraph: {
          getModuleById: () => undefined,
          invalidateModule: () => {},
        },
      },
    })
    await expect(readPrompt()).resolves.toBe("updated prompt")
  })

  it("refreshes generated projects when a pnpm patch input changes", async () => {
    const rootDir = await createViteRoot()
    const patch = join(rootDir, "patches/example.patch")
    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    await mkdir(dirname(patch), { recursive: true })
    await writeFile(patch, "initial patch")
    await writeFile(join(rootDir, "package.json"), JSON.stringify({
      name: "vitehub-sandbox-task-vite-fixture",
      packageManager: "pnpm@10.0.0",
      pnpm: { patchedDependencies: { example: "patches/example.patch" } },
      private: true,
      type: "module",
    }))
    await writeFile(definition, [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `export default defineSandboxTask({ project: true, handler: async () => ({ ok: true }) })`,
      ``,
    ].join("\n"))

    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const artifact = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    const initial = await readFile(artifact, "utf8")
    await writeFile(patch, "updated patch")
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => void } }
    }) => Promise<void>
    await handleHotUpdate({
      file: patch,
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} } },
    })

    const updated = await readFile(artifact, "utf8")
    expect(updated).not.toBe(initial)
    expect(updated).toContain(Buffer.from("updated patch").toString("base64"))
  })

  it("discovers a Sandbox when its package manifest is added during development", async () => {
    const rootDir = await createViteRoot()
    const projectDir = join(rootDir, "server/sandbox-tasks/example")
    const manifest = join(projectDir, "package.json")
    await rm(join(rootDir, "src/tools/release-notes.sandbox-task.ts"))
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, "index.ts"), "export default async function run() { return { ok: true } }\n")

    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const registry = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs")
    await expect(readFile(registry, "utf8")).resolves.not.toContain('"example"')
    await writeFile(manifest, JSON.stringify({ private: true, type: "module" }))

    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => void } }
    }) => Promise<void>
    await handleHotUpdate({
      file: manifest,
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} } },
    })

    await expect(readFile(registry, "utf8")).resolves.toContain('"example"')
  })

  it("refreshes generated artifacts when imported local modules change", async () => {
    const rootDir = await createViteRoot()
    const helper = join(rootDir, "src/tools/message.ts")
    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    await writeFile(helper, `export const message = "initial"\n`)
    await writeFile(definition, [
      `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
      `import { message } from "./message"`,
      ``,
      `export default defineSandboxTask({ handler: async () => ({ message }) })`,
      ``,
    ].join("\n"))
    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({
      root: rootDir,
    }, {
      command: "serve",
      mode: "development",
    })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const configEnvironment = plugin.configEnvironment as (name: string, environment: { consumer: "client" | "server" }) => unknown
    const sandboxTaskAlias = readAlias((configEnvironment("ssr", { consumer: "server" }) as { resolve: { alias: AliasOptions } }).resolve.alias, "@vite-hub/sandbox/task")!
    const registryAlias = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-registry.mjs")
    const definitionArtifact = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    const invalidated: string[] = []
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: {
        moduleGraph: {
          getModuleById: (id: string) => { id: string } | undefined
          invalidateModule: (module: { id: string }) => void
        }
      }
    }) => Promise<void>

    await expect(readFile(definitionArtifact, "utf8")).resolves.toContain("initial")
    await writeFile(helper, `export const message = "updated helper"\n`)
    await handleHotUpdate({
      file: helper,
      server: {
        moduleGraph: {
          getModuleById(id) {
            if ([sandboxTaskAlias, registryAlias, definitionArtifact].includes(id))
              return { id }
          },
          invalidateModule(module) {
            invalidated.push(module.id)
          },
        },
      },
    })

    expect(invalidated).toEqual(expect.arrayContaining([sandboxTaskAlias, registryAlias, definitionArtifact]))
    await expect(readFile(definitionArtifact, "utf8")).resolves.toContain("updated helper")
  })

  it("watches Sandbox project files from the owned project root", async () => {
    const projectRoot = await createViteRoot()
    const viteRoot = join(projectRoot, "app")
    const helper = join(projectRoot, "src/tools/message.ts")
    const definition = join(projectRoot, "src/tools/release-notes.sandbox-task.ts")
    await mkdir(viteRoot)
    await writeFile(helper, `export const message = "initial"\n`)
    await writeFile(definition, [
      `import { message } from "./message"`,
      `export default { handler: async () => ({ message }) }`,
      ``,
    ].join("\n"))

    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve" | "build", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: viteRoot, __vitehubProjectRoot: projectRoot }, { command: "serve", mode: "development" })
    await configResolved({ root: viteRoot, resolve: { alias: [] } })

    const artifact = join(projectRoot, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    await expect(readFile(artifact, "utf8")).resolves.toContain("initial")
    await writeFile(helper, `export const message = "updated"\n`)

    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => void } }
    }) => Promise<void>
    await handleHotUpdate({
      file: helper,
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} } },
    })

    await expect(readFile(artifact, "utf8")).resolves.toContain("updated")
  })

  it("refreshes a Sandbox when a project asset is added", async () => {
    const rootDir = await createViteRoot()
    const definition = join(rootDir, "src/tools/release-notes.sandbox-task.ts")
    await writeFile(definition, [
      `import { readdir } from "node:fs/promises"`,
      `export default { handler: async () => readdir("./prompts") }`,
      ``,
    ].join("\n"))

    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const artifact = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/tools__release-notes.mjs")
    const projectAsset = join(rootDir, "prompts/new.md")
    await mkdir(dirname(projectAsset), { recursive: true })
    await writeFile(projectAsset, "new prompt")
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => void } }
    }) => Promise<void>
    await handleHotUpdate({
      file: projectAsset,
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} } },
    })

    const generated = await readFile(artifact, "utf8")
    expect(generated).toContain(Buffer.from("new prompt").toString("base64"))
  })

  it("refreshes a package-entry Sandbox when a workspace dependency asset is added", async () => {
    const rootDir = await createViteRoot()
    const sandboxTaskRoot = join(rootDir, "server/sandbox-tasks/example")
    const dependencyRoot = join(rootDir, "packages/prompts")
    await rm(join(rootDir, "src/tools/release-notes.sandbox-task.ts"))
    await mkdir(sandboxTaskRoot, { recursive: true })
    await mkdir(dependencyRoot, { recursive: true })
    await writeFile(join(rootDir, "pnpm-workspace.yaml"), [
      `packages:`,
      `  - "server/sandbox-tasks/*"`,
      `  - "packages/*"`,
      ``,
    ].join("\n"))
    await writeFile(join(sandboxTaskRoot, "package.json"), JSON.stringify({
      dependencies: { "@fixture/prompts": "workspace:*" },
      name: "@fixture/example-sandbox",
      private: true,
      type: "module",
    }))
    await writeFile(join(sandboxTaskRoot, "index.ts"), [
      `import "@fixture/prompts"`,
      `export default async function run() { return { ok: true } }`,
      ``,
    ].join("\n"))
    await writeFile(join(dependencyRoot, "package.json"), JSON.stringify({
      exports: "./index.js",
      name: "@fixture/prompts",
      private: true,
      type: "module",
    }))
    await writeFile(join(dependencyRoot, "index.js"), `export const ready = true\n`)

    const { hubSandboxTask } = await import("../../src/task/vite.ts")
    const plugin = hubSandboxTask({ driver: "vercel" })
    const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "serve", mode: string }) => unknown | Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => unknown | Promise<unknown>
    await configHook({ root: rootDir }, { command: "serve", mode: "development" })
    await configResolved({ root: rootDir, resolve: { alias: [] } })

    const artifact = join(rootDir, ".vitehub/sandbox-task/runtime/sandbox-task-definitions/example.mjs")
    const projectAsset = join(dependencyRoot, "prompts/new.md")
    await mkdir(dirname(projectAsset), { recursive: true })
    await writeFile(projectAsset, "new workspace prompt")
    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => void } }
    }) => Promise<void>
    await handleHotUpdate({
      file: projectAsset,
      server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} } },
    })

    const generated = await readFile(artifact, "utf8")
    expect(generated).toContain(Buffer.from("new workspace prompt").toString("base64"))
  })
})
