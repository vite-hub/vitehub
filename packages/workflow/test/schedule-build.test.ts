import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { tempRoot } from "./support/temp-root.ts"
import { hubWorkflow } from "../src/vite.ts"
import type { ResolvedConfig, UserConfig } from "vite"

const generated = vi.hoisted(() => vi.fn())
vi.mock("../src/internal/vite-build.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/internal/vite-build.ts")>()
  return {
    ...original,
    generateWorkflowProviderOutputs: async (...args: Parameters<typeof original.generateWorkflowProviderOutputs>) => {
      generated(args[0])
      return await original.generateWorkflowProviderOutputs(...args)
    },
  }
})

beforeEach(() => generated.mockClear())

describe("Workflow preparation for Schedule", () => {
  it.each([true, false])("retains each reused build's Workflow sources and aliases with resolved forwarded directories %j", async (retainForwardedDirs) => {
    const plugin = hubWorkflow({ driver: "vercel" })
    const prepareSources = vi.fn()
    const contributor = { name: "test-provider", vitehub: { providerOutput: { prepareSources } } }
    const roots: string[] = []
    onTestFinished(async () => {
      await Promise.all(roots.map(root => rm(root, { recursive: true, force: true })))
    })
    const configs: ResolvedConfig[] = []
    for (const name of ["first", "second"]) {
      const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-schedule-build-"))
      roots.push(root)
      const server = join(root, "backend")
      await mkdir(join(server, "workflows"), { recursive: true })
      await symlink(join(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
      await writeFile(join(root, "alias.ts"), `export const name = ${JSON.stringify(name)}\n`)
      await writeFile(join(server, "workflows", `${name}.ts`), 'import { defineWorkflow } from "@vite-hub/workflow"\nexport default defineWorkflow({ run: async () => "ok" })\n')
      const input: UserConfig & { [VITEHUB_SERVER_DIRS]?: string[] } = {
        root,
        build: { outDir: "dist" },
        plugins: [contributor],
        resolve: { alias: [{ find: "build-alias", replacement: join(root, "alias.ts") }] },
        [VITEHUB_SERVER_DIRS]: [server],
      }
      await (plugin.config as { handler: (config: UserConfig, env: { command: string }) => Promise<void> }).handler(input, { command: "build" })
      const config = { ...input, command: "build" } as unknown as ResolvedConfig
      if (!retainForwardedDirs) Reflect.deleteProperty(config, VITEHUB_SERVER_DIRS)
      configs.push(config)
    }
    for (const config of configs) await (plugin.configResolved as (config: ResolvedConfig) => void)(config)
    const artifacts = await Promise.all(configs.map(config =>
      plugin.vitehub?.workflow?.prepareScheduleRuntime?.(join(config.root, "artifact"), config),
    ))
    expect(prepareSources).toHaveBeenCalledTimes(configs.length)
    expect(prepareSources).toHaveBeenCalledWith(expect.objectContaining({ runnerOnly: true }))
    for (const [index, runtime] of artifacts.entries()) {
      expect(runtime).toBeDefined()
      const name = index === 0 ? "first" : "second"
      const other = index === 0 ? "second" : "first"
      const registry = await readFile(join(dirname(runtime!.registryFile), "registry-runtime.mjs"), "utf8")
      expect(registry).toContain(`${name}.ts`)
      expect(registry).not.toContain(`${other}.ts`)
      expect(await readFile(runtime!.bundleAlias["build-alias"]!, "utf8")).toContain(JSON.stringify(name))
    }
  })

  it.each([true, false])("uses each environment config and owning catalog when the clone retains private metadata %j", async (retainPrivateMetadata) => {
    const plugin = hubWorkflow({ driver: "vercel" })
    const prepareSources = vi.fn()
    const contributor = { name: "test-provider", vitehub: { providerOutput: { prepareSources } } }
    const roots: string[] = []
    onTestFinished(async () => {
      await Promise.all(roots.map(root => rm(root, { recursive: true, force: true })))
    })
    const configs: ResolvedConfig[] = []
    for (const name of ["first", "second"]) {
      const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-reused-build-"))
      roots.push(root)
      const server = join(root, "backend")
      await mkdir(join(server, "workflows"), { recursive: true })
      await symlink(join(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
      await writeFile(join(server, "workflows", `${name}.ts`), 'import { defineWorkflow } from "@vite-hub/workflow"\nexport default defineWorkflow({ run: async () => "ok" })\n')
      const input: UserConfig & { [VITEHUB_SERVER_DIRS]?: string[] } = {
        root,
        plugins: [contributor],
        [VITEHUB_SERVER_DIRS]: [server],
      }
      await (plugin.config as { handler: (config: UserConfig, env: { command: string }) => Promise<void> }).handler(input, { command: "build" })
      configs.push({
        ...input,
        build: { outDir: "dist" },
        command: "build",
        define: {
          __VITEHUB_PUBLIC_URL__: JSON.stringify(`https://${name}.example.com`),
          __VITEHUB_APP_BASE_URL__: JSON.stringify(`/${name}/`),
        },
        resolve: { alias: [] },
      } as unknown as ResolvedConfig)
    }
    for (const config of configs) await (plugin.configResolved as (config: ResolvedConfig) => void)(config)
    const contexts = configs.map(config => {
      const clone = { ...config }
      if (!retainPrivateMetadata) {
        for (const key of Object.getOwnPropertySymbols(clone)) Reflect.deleteProperty(clone, key)
        Reflect.deleteProperty(clone, VITEHUB_SERVER_DIRS)
        Reflect.deleteProperty(clone, "__vitehubWorkflowServerDirs")
      }
      return { environment: { config: clone } }
    })
    for (const context of contexts) {
      ;(plugin.buildStart as (this: typeof context) => void).call(context)
    }
    for (const [index, context] of contexts.entries()) {
      const config = configs[index]!
      await (plugin.buildEnd as (this: typeof context, error?: Error) => Promise<void>).call(context)
      const contributions = useProviderOutputCatalog(config).takeDeploymentContributions()
      expect(contributions).toHaveLength(1)
      await contributions[0]!.write({
        addVercelRuntimePackages: () => {},
        readCloudflareState: async () => ({ wranglerConfig: {} }),
        signal: new AbortController().signal,
        write: async () => undefined,
      })
      expect(generated).toHaveBeenLastCalledWith(expect.objectContaining({
        rootDir: config.root,
        bundleDefines: config.define,
      }))
    }
    expect(prepareSources).toHaveBeenCalledTimes(configs.length)
    expect(prepareSources).toHaveBeenCalledWith(expect.objectContaining({ runnerOnly: true }))
    for (const [index, root] of roots.entries()) {
      const name = index === 0 ? "first" : "second"
      const registry = await readFile(join(root, ".vitehub/workflow/registry-runtime.mjs"), "utf8")
      expect(registry).toContain(`${name}.ts`)
      expect(registry).not.toContain(index === 0 ? "second.ts" : "first.ts")
    }
  })
  it.each([true, false])("rejects an unassociated Workflow clone with shared URL %j before contributing output", async (sharedUrl) => {
    const plugin = hubWorkflow({ driver: "vercel" })
    const root = await tempRoot("vitehub-workflow-ambiguous-build-", tmpdir())
    const configs = ["first", "second"].map(name => ({
      root, command: "build", plugins: [], build: { outDir: "dist" },
      resolve: { alias: [{ find: "build-alias", replacement: join(root, name) }] },
      define: { __VITEHUB_PUBLIC_URL__: JSON.stringify(`https://${sharedUrl ? "shared" : name}.example.com`) },
    } as unknown as ResolvedConfig))
    for (const config of configs) await (plugin.configResolved as (config: ResolvedConfig) => Promise<void>)(config)
    for (const config of configs) useProviderOutputCatalog(config).replaceDeploymentContribution({ owner: "workflow", rootDir: root, write: async () => undefined })
    const clone = { ...Object.fromEntries(Object.entries(configs[1]!)), build: Object.fromEntries(Object.entries(configs[1]!.build)), define: configs[0]!.define }
    const context = { environment: { config: clone } }
    await expect((plugin.buildStart as (this: typeof context) => Promise<void>).call(context)).rejects.toThrow("Cannot identify the owning Workflow build")
    await (plugin.buildEnd as (this: typeof context, error?: Error) => Promise<void>).call(context, new Error("Ambiguous build"))
    await (plugin.renderError as (this: typeof context, error: Error) => Promise<void>).call(context, new Error("Ambiguous render"))
    await (plugin.closeBundle as { handler(this: typeof context): Promise<void> }).handler.call(context)
    for (const config of configs) expect(useProviderOutputCatalog(config).takeDeploymentContributions()).toHaveLength(1)
  })

  it("resolves a cloned Workflow environment by its build association and public definition", async () => {
    const plugin = hubWorkflow({ driver: "vercel" })
    const root = await tempRoot("vitehub-workflow-associated-build-", tmpdir())
    const configs = ["first", "second"].map(name => ({
      root, command: "build", plugins: [], build: { outDir: "dist" },
      resolve: { alias: [{ find: "build-alias", replacement: join(root, name) }] },
      define: { __VITEHUB_PUBLIC_URL__: JSON.stringify(`https://${name}.example.com`) },
    } as unknown as ResolvedConfig))
    for (const config of configs) await (plugin.configResolved as (config: ResolvedConfig) => Promise<void>)(config)
    for (const config of configs) useProviderOutputCatalog(config).replaceDeploymentContribution({ owner: "workflow", rootDir: root, write: async () => undefined })
    const clone = { ...Object.fromEntries(Object.entries(configs[1]!)), build: { ...configs[1]!.build }, define: configs[1]!.define }
    const context = { environment: { config: clone } }
    expect(() => (plugin.buildStart as (this: typeof context) => void).call(context)).not.toThrow()
  })

})
