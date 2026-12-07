import { existsSync } from "node:fs"
import * as fs from "node:fs"
import * as fsPromises from "node:fs/promises"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { afterAll, describe, expect, it, vi } from "vitest"
import { createDefaultCloudflareOutputRoot, createDefaultNetlifyOutputRoot, withProviderDeploymentOutputLock } from "@vite-hub/internal/build/deployment-output"
import * as rolldown from "@vite-hub/internal/build/rolldown"
import * as providerSources from "@vite-hub/internal/build/provider-output-sources"
import { createVercelConfigJson } from "@vite-hub/internal/build/vercel-config"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"

import { createNetlifyScheduleFunctionOutputs, generateProviderOutputs, generateProviderOutputsWithinLock, resolveSchedulePublicEntry, validateProviderCron, writeVercelScheduleFunctions } from "../src/internal/provider-output.ts"
import { discoverScheduleDefinitions } from "../src/discovery.ts"

const hostedConsoleLink = (project: string, path: string): string => `https://console.vitehub.dev/open?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`

vi.mock("node:fs", async importOriginal => ({ ...await importOriginal<typeof import("node:fs")>() }))
vi.mock("node:fs/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:fs/promises")>() }))

const tempDirs: string[] = []
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)))

async function createTempProject(prefix: string) {
  const rootDir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(rootDir)
  await mkdir(join(rootDir, "src"), { recursive: true })
  await mkdir(join(rootDir, "dist", "client"), { recursive: true })
  await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
    "import { defineSchedule } from '@vite-hub/schedule'",
    "",
    "export default defineSchedule({ cron: '0 0 * * *', handler: () => 'ok' })",
    "",
  ].join("\n"), "utf8")
  return rootDir
}

afterAll(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

describe("schedule provider output", () => {
  it("inlines each build's public URL and mounted base in Netlify functions", async ({ onTestFinished }) => {
    vi.stubEnv("VERCEL_ENV", undefined)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const projects = await Promise.all([
      { origin: "https://first.example", base: "/first/" },
      { origin: "https://second.example", base: "/second/" },
      { origin: undefined, base: "/" },
    ].map(async ({ origin, base }) => {
      const rootDir = await createTempProject("vitehub-schedule-netlify-url-")
      await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
        "import { defineSchedule } from '@vite-hub/schedule'",
        "import { resolvePublicUrl } from '@vite-hub/runtime'",
        "import { consoleInvocationUrl } from '@vite-hub/runtime/internal/console'",
        "export default defineSchedule({ cron: '0 0 * * *', handler: () => {",
        "  const origin = resolvePublicUrl({ agentName: 'worker' })",
        "  globalThis.scheduleUrl = origin ? consoleInvocationUrl(origin, 'worker', 'invocation') : undefined",
        "} })",
      ].join("\n"), "utf8")
      await generateProviderOutputs({
        clientOutDir: "dist/client",
        rootDir,
        bundleAlias: {
          "@vite-hub/runtime/internal/console": fileURLToPath(import.meta.resolve("@vite-hub/runtime/internal/console")),
          "@vite-hub/runtime": fileURLToPath(import.meta.resolve("@vite-hub/runtime")),
        },
        bundleDefines: {
          __VITEHUB_PUBLIC_URL__: JSON.stringify(origin ? { url: origin } : undefined) ?? "undefined",
          __VITEHUB_APP_BASE_URL__: JSON.stringify(base),
        },
      })
      return { rootDir, origin, base }
    }))
    for (const { rootDir, origin, base } of projects) {
      const file = join(createDefaultNetlifyOutputRoot(rootDir), "functions/vitehub-schedule-cleanup.mjs")
      const handler = await import(pathToFileURL(file).href)
      const result = await handler.default(new Request("https://request.example"))
      expect(result.status).toBe(204)
      expect(Reflect.get(globalThis, "scheduleUrl")).toBe(origin ? hostedConsoleLink(`${origin}${base.replace(/\/$/, "")}`, "/agents/worker/invocations/invocation") : undefined)
    }
    Reflect.deleteProperty(globalThis, "scheduleUrl")
  })

  it.each(["source publication", "source abort", "function swap", "backup cleanup", "rollback restore", "persistent rollback restore", "rollback removal"] as const)("preserves consistent Netlify output after %s failure", async (failure) => {
    const rootDir = await createTempProject("vitehub-schedule-netlify-publication-")
    const retainedSourcesDir = join(rootDir, ".vitehub", "retained", "sources")
    const retainedHandler = join(retainedSourcesDir, "cleanup.schedule.ts")
    await mkdir(retainedSourcesDir, { recursive: true })
    const publishedHandler = join(rootDir, ".vitehub", "schedule", "sources", "cleanup.schedule.ts")
    const source = (value: string) => `import { defineSchedule } from '@vite-hub/schedule'; export default defineSchedule({ cron: '0 0 * * *', handler: () => ['${value}', ${JSON.stringify(publishedHandler)}] })`
    await writeFile(retainedHandler, source("previous"))
    const options = {
      clientOutDir: "dist/client",
      definitions: [{ handler: retainedHandler, name: "cleanup" }],
      retainedSourcesDir,
      rootDir,
      sourceRootDir: retainedSourcesDir,
    }
    await generateProviderOutputs(options)
    const outputRoot = createDefaultNetlifyOutputRoot(rootDir)
    const functionRoot = join(outputRoot, "functions")
    const functionFile = join(functionRoot, "vitehub-schedule-cleanup.mjs")
    const sourcesDir = join(outputRoot, "schedule", "sources")
    const sourceFile = join(sourcesDir, "cleanup.schedule.ts")
    const otherFunctionFile = join(functionRoot, "other-function.mjs")
    const otherConfigFile = join(outputRoot, "config.json")
    await writeFile(otherFunctionFile, "export default () => 'other'")
    await writeFile(otherConfigFile, '{"other":true}')
    const previousFunction = await readFile(functionFile, "utf8")
    const previousSource = await readFile(sourceFile, "utf8")
    await writeFile(retainedHandler, source("replacement"))
    let injected = false
    const controller = new AbortController()
    const nextOptions = { ...options, signal: controller.signal }
    const originalPublish = providerSources.publishProviderSourcesToDeploymentOutputs
    const originalRename = fs.renameSync
    const originalAsyncRename = fsPromises.rename
    const originalRmSync = fs.rmSync
    const originalRm = fsPromises.rm
    const publication = vi.spyOn(providerSources, "publishProviderSourcesToDeploymentOutputs").mockImplementation(async (publicationOptions) => {
      await originalPublish(publicationOptions)
      if (publicationOptions.destinations.some(destination => destination.sourcesDir === join(`${outputRoot}.pending`, "schedule", "sources"))) {
        if (failure === "source publication") {
          injected = true
          throw new Error("source publication failed")
        }
        if (failure === "source abort") {
          injected = true
          controller.abort(new Error("source abort failed"))
        }
      }
    })
    const swap = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (["function swap", "rollback restore", "persistent rollback restore", "rollback removal"].includes(failure) && from === `${outputRoot}.pending`) {
        injected = true
        throw new Error("function swap failed")
      }
      if (["rollback restore", "persistent rollback restore"].includes(failure) && from === `${outputRoot}.previous`) {
        throw new Error("rollback restore failed")
      }
      return originalRename(from, to)
    })
    const restore = vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (failure === "persistent rollback restore" && from === `${outputRoot}.previous`) throw new Error("rollback restore failed")
      return await originalAsyncRename(from, to)
    })
    const removal = vi.spyOn(fs, "rmSync").mockImplementation((path, rmOptions) => {
      if (failure === "rollback removal" && [functionRoot, sourcesDir].includes(String(path))) {
        throw new Error("rollback removal failed")
      }
      return originalRmSync(path, rmOptions)
    })
    const cleanup = vi.spyOn(fsPromises, "rm").mockImplementation(async (path, rmOptions) => {
      if (failure === "backup cleanup" && path === `${outputRoot}.previous`) {
        injected = true
        throw new Error("backup cleanup failed")
      }
      return await originalRm(path, rmOptions)
    })
    try {
      if (failure === "backup cleanup") {
        await generateProviderOutputsWithinLock(nextOptions)
        expect(await readFile(functionFile, "utf8")).not.toBe(previousFunction)
        expect(await readFile(sourceFile, "utf8")).toBe(source("replacement"))
      }
      else if (failure === "persistent rollback restore") {
        await expect(generateProviderOutputsWithinLock(nextOptions)).rejects.toThrow(`previous output retained at ${outputRoot}.previous`)
        expect(await readFile(join(`${outputRoot}.previous`, "functions", "vitehub-schedule-cleanup.mjs"), "utf8")).toBe(previousFunction)
        expect(await readFile(join(`${outputRoot}.previous`, "schedule", "sources", "cleanup.schedule.ts"), "utf8")).toBe(previousSource)
        expect(existsSync(`${outputRoot}.pending`)).toBe(true)
      }
      else {
        await expect(generateProviderOutputsWithinLock(nextOptions)).rejects.toThrow(["rollback restore", "rollback removal"].includes(failure) ? "function swap failed" : `${failure} failed`)
        expect(await readFile(functionFile, "utf8")).toBe(previousFunction)
        expect(await readFile(sourceFile, "utf8")).toBe(previousSource)
      }
      expect(injected).toBe(true)
      if (failure !== "persistent rollback restore") expect(existsSync(`${outputRoot}.pending`)).toBe(false)
    }
    finally {
      publication.mockRestore()
      swap.mockRestore()
      restore.mockRestore()
      removal.mockRestore()
      cleanup.mockRestore()
    }
    if (failure === "persistent rollback restore") {
      const originalBundle = rolldown.bundleEsmEntry
      const bundle = vi.spyOn(rolldown, "bundleEsmEntry").mockImplementation(async (entry, output, bundleOptions) => {
        if (output.endsWith("deno-cron.mjs.vitehub-tmp")) throw new Error("Deno retry failed")
        return await originalBundle(entry, output, bundleOptions)
      })
      try {
        await expect(generateProviderOutputs(options)).rejects.toThrow("Deno retry failed")
        expect(await readFile(functionFile, "utf8")).toBe(previousFunction)
        expect(await readFile(sourceFile, "utf8")).toBe(previousSource)
        expect(await readFile(otherFunctionFile, "utf8")).toBe("export default () => 'other'")
        expect(existsSync(`${outputRoot}.previous`)).toBe(false)
      }
      finally {
        bundle.mockRestore()
      }
    }
    await generateProviderOutputs(options)
    expect(await readFile(sourceFile, "utf8")).toBe(source("replacement"))
    expect(await readFile(otherFunctionFile, "utf8")).toBe("export default () => 'other'")
    expect(await readFile(otherConfigFile, "utf8")).toBe('{"other":true}')
    expect(existsSync(`${outputRoot}.previous`)).toBe(false)
    expect(existsSync(`${outputRoot}.pending`)).toBe(false)
  })

  it("waits for sibling Netlify bundles before releasing the lock after failure", async () => {
    const rootDir = await createTempProject("vitehub-schedule-netlify-failure-")
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    const functionRoot = join(createDefaultNetlifyOutputRoot(rootDir), "functions")
    const previousFunction = join(functionRoot, "vitehub-schedule-cleanup.mjs")
    const previousOutput = await readFile(previousFunction, "utf8")
    await writeFile(join(rootDir, "src", "sibling.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => 'sibling' })",
    ].join("\n"))

    let markSiblingStarted!: () => void
    let releaseSibling!: () => void
    let markFailureStarted!: () => void
    let markSiblingFinished!: () => void
    const siblingStarted = new Promise<void>(resolve => { markSiblingStarted = resolve })
    const siblingGate = new Promise<void>(resolve => { releaseSibling = resolve })
    const failureStarted = new Promise<void>(resolve => { markFailureStarted = resolve })
    const siblingFinished = new Promise<void>(resolve => { markSiblingFinished = resolve })
    const originalBundle = rolldown.bundleEsmEntry
    const bundle = vi.spyOn(rolldown, "bundleEsmEntry").mockImplementation(async (entry, output, options) => {
      if (!output.startsWith(`${createDefaultNetlifyOutputRoot(rootDir)}.pending/functions/`)) return await originalBundle(entry, output, options)
      if (output.endsWith("vitehub-schedule-cleanup.mjs")) {
        await siblingStarted
        markFailureStarted()
        throw new Error("Netlify bundle failed")
      }
      markSiblingStarted()
      await siblingGate
      try {
        await originalBundle(entry, output, options)
      }
      finally {
        markSiblingFinished()
      }
    })
    let settled = false
    let lockReleased = false
    const generation = generateProviderOutputs({ clientOutDir: "dist/client", rootDir }).then(
      () => { settled = true; return undefined },
      (error: unknown) => { settled = true; return error },
    )
    let nextWriter: Promise<void> | undefined
    try {
      await failureStarted
      nextWriter = withProviderDeploymentOutputLock(rootDir, async () => { lockReleased = true })
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(settled).toBe(false)
      expect(lockReleased).toBe(false)
      expect(existsSync(`${createDefaultNetlifyOutputRoot(rootDir)}.pending/functions`)).toBe(true)
      await expect(readFile(previousFunction, "utf8")).resolves.toBe(previousOutput)

      releaseSibling()
      expect(await generation).toEqual(new Error("Netlify bundle failed"))
      await nextWriter
      expect(lockReleased).toBe(true)
      expect(existsSync(`${functionRoot}.pending`)).toBe(false)
      await expect(readFile(previousFunction, "utf8")).resolves.toBe(previousOutput)
      expect(existsSync(join(functionRoot, "vitehub-schedule-sibling.mjs"))).toBe(false)
    }
    finally {
      releaseSibling()
      await generation
      await siblingFinished
      await nextWriter
      bundle.mockRestore()
    }
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    expect(existsSync(join(functionRoot, "vitehub-schedule-sibling.mjs"))).toBe(true)
  })

  it("does not publish Schedule output after finalization is canceled", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-canceled-")
    const controller = new AbortController()
    controller.abort(new Error("build canceled"))

    await expect(generateProviderOutputsWithinLock({
      clientOutDir: "dist/client",
      rootDir,
      signal: controller.signal,
    })).rejects.toThrow("build canceled")
    expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(false)
    expect(existsSync(join(rootDir, ".netlify", "functions-internal"))).toBe(false)
    expect(existsSync(join(rootDir, ".cloudflare", "workers"))).toBe(false)
  })

  it("restores Cloudflare output when standalone Schedule generation fails later", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-rollback-")
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    const netlifyRoot = createDefaultNetlifyOutputRoot(rootDir)
    const vercelRoot = join(rootDir, ".vercel", "output")
    const cloudflareWorker = join(cloudflareRoot, "index.js")
    const cloudflareConfig = join(cloudflareRoot, "wrangler.json")
    await Promise.all([
      mkdir(cloudflareRoot, { recursive: true }),
      mkdir(join(netlifyRoot, "functions"), { recursive: true }),
      mkdir(join(vercelRoot, "config.json"), { recursive: true }),
    ])
    await Promise.all([
      writeFile(cloudflareWorker, "old worker\n"),
      writeFile(cloudflareConfig, '{"main":"index.js"}\n'),
      writeFile(join(netlifyRoot, "functions", "existing.mjs"), "old netlify\n"),
      writeFile(join(vercelRoot, "existing.txt"), "old vercel\n"),
    ])

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })).rejects.toThrow()

    await expect(readFile(cloudflareWorker, "utf8")).resolves.toBe("old worker\n")
    await expect(readFile(cloudflareConfig, "utf8").then(JSON.parse)).resolves.toEqual({ main: "index.js" })
    await expect(readFile(join(netlifyRoot, "functions", "existing.mjs"), "utf8")).resolves.toBe("old netlify\n")
    await expect(readFile(join(vercelRoot, "existing.txt"), "utf8")).resolves.toBe("old vercel\n")
  })

  it("serializes Schedule output with other provider output writers", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-lock-")
    const configFile = join(rootDir, ".vercel", "output", "config.json")
    let release!: () => void
    let markStarted!: () => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const owner = withProviderDeploymentOutputLock(rootDir, async () => {
      markStarted()
      await gate
    })
    await started

    const generation = generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(existsSync(configFile)).toBe(false)

    release()
    await Promise.all([owner, generation])
    expect(JSON.parse(await readFile(configFile, "utf8")).crons).toEqual([{
      path: "/api/vitehub/schedules/vercel/cleanup",
      schedule: "0 0 * * *",
    }])
  })

  it("loads no esbuild in built provider output code", async () => {
    const distDir = join(packageRoot, "dist")
    const outputFiles = (await readdir(distDir)).filter(file => file.endsWith(".js"))
    const output = (await Promise.all(outputFiles.map(file => readFile(join(distDir, file), "utf8")))).join("\n")

    expect(output).not.toMatch(/["']esbuild["']/)
  })

  it("keeps the definition entry out of public package exports", async () => {
    const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as { exports: Record<string, unknown> }

    expect(packageJson.exports).not.toHaveProperty("./definition")
    expect(packageJson.exports).toHaveProperty(["./runtime/process", "import"], "./dist/runtime/process.js")
    expect(packageJson.exports).not.toHaveProperty("./runtime/driver")
  })

  it("emits Cloudflare, Vercel, and Netlify schedule provider wake output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    const cloudflareWorker = join(cloudflareRoot, "index.js")
    const cloudflareConfig = join(cloudflareRoot, "wrangler.json")
    const vercelConfig = join(rootDir, ".vercel", "output", "config.json")
    const vercelFunction = join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs")
    const netlifyFunction = join(createDefaultNetlifyOutputRoot(rootDir), "functions", "vitehub-schedule-cleanup.mjs")

    expect(existsSync(cloudflareWorker)).toBe(true)
    await expect(readFile(cloudflareWorker, "utf8")).resolves.toContain("waitUntil: (promise) => ctx.waitUntil(promise)")
    await expect(readFile(cloudflareWorker, "utf8")).resolves.toContain("unwrapScheduleDefinition")
    await expect(readFile(cloudflareWorker, "utf8")).resolves.toContain("cronWithWeekdayNames(cron) !== trigger")
    const { default: cloudflareHandler } = await import(pathToFileURL(cloudflareWorker).href)
    for (const cron of [42, true, {}, ["0 0 * * *"], "   "]) {
      await expect(cloudflareHandler.scheduled({ cron, scheduledTime: Date.now() }, {}, { waitUntil: vi.fn() }))
        .resolves.toBeUndefined()
    }
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 0 * * *"])
    expect(JSON.parse(await readFile(vercelConfig, "utf8")).crons).toEqual([{
      path: "/api/vitehub/schedules/vercel/cleanup",
      schedule: "0 0 * * *",
    }])
    expect(await readFile(vercelFunction, "utf8")).toContain("executeStaticSchedule")
    expect(await readFile(vercelFunction, "utf8")).toContain("unwrapScheduleDefinition")
    expect(await readFile(vercelFunction, "utf8")).not.toContain("setWorkflowRuntimeRegistry")
    const netlifyModule = await import(pathToFileURL(netlifyFunction).href)
    expect(netlifyModule.config.schedule).toBe("0 0 * * *")
    expect((await netlifyModule.default(new Request("https://schedule.example"))).status).toBe(204)
    await expect(readFile(netlifyFunction, "utf8")).resolves.toContain("schedule: \"0 0 * * *\"")
    await expect(readFile(netlifyFunction, "utf8")).resolves.toContain("executeStaticSchedule")
    await expect(readFile(netlifyFunction, "utf8")).resolves.toContain("unwrapScheduleDefinition")
  })

  it("emits schedule.failed from the generated Cloudflare cron entry when a listener is installed", async () => {
    const rootDir = await createTempProject("vitehub-schedule-failure-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => { throw new Error('Cleanup failed') } })",
    ].join("\n"))
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    const entry = join(createDefaultCloudflareOutputRoot(rootDir), "index.js")
    const { default: worker } = await import(pathToFileURL(entry).href)
    const listener = vi.fn()
    const stop = onRunFailed(listener)
    try {
      await expect(worker.scheduled({ cron: "0 0 * * *", scheduledTime: Date.parse("2026-11-18T00:00:00Z") }, {}, { waitUntil: vi.fn() }))
        .rejects.toThrow("Cleanup failed")
      expect(listener).toHaveBeenCalledExactlyOnceWith({
        event: "schedule.failed",
        schedule: "cleanup",
        runId: "run_cleanup_2026-11-18T00:00:00.000Z",
        error: { message: "Cleanup failed" },
        failedAt: expect.any(String),
      })
    }
    finally {
      stop()
    }
  })

  it("preserves Node built-ins for the Cloudflare runtime", async () => {
    const rootDir = await createTempProject("vitehub-schedule-cloudflare-node-builtins-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "import { AsyncLocalStorage } from 'node:async_hooks'",
      "import { defineSchedule } from '@vite-hub/schedule'",
      "",
      "const storage = new AsyncLocalStorage()",
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => storage.getStore() })",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })

    await expect(readFile(join(createDefaultCloudflareOutputRoot(rootDir), "index.js"), "utf8"))
      .resolves.toContain('from "node:async_hooks"')
  })

  it("installs a composed Workflow runtime in Vercel schedule functions", async () => {
    const rootDir = await createTempProject("vitehub-schedule-workflow-output-")
    const workflowDir = join(rootDir, ".vitehub", "workflow")
    await mkdir(workflowDir, { recursive: true })
    const workflowRegistry = join(workflowDir, "registry.mjs")
    const state = join(workflowDir, "state.mjs")
    const vercelRuntime = join(workflowDir, "vercel-runtime.mjs")
    const workflowApi = join(workflowDir, "workflow-api.mjs")
    const workflowRuntime = join(workflowDir, "workflow-runtime.mjs")
    await writeFile(workflowRegistry, "export default { recap: async () => ({}) }\n")
    await writeFile(state, "export function setWorkflowRuntimeConfig(value) { globalThis.__workflowConfig = value }\nexport function setWorkflowRuntimeRegistry(value) { globalThis.__workflowRegistry = value }\n")
    await writeFile(vercelRuntime, "export function setVercelWorkflowRuntimeModules() { globalThis.__workflowModules = true }\nexport async function runWithVercelWorkflowRuntimeEvent(req, res, run) { globalThis.__workflowEvent = { req, res }; return await run() }\n")
    await writeFile(workflowApi, "export const api = true\n")
    await writeFile(workflowRuntime, "export const runtime = true\n")
    let workflowTransformWorkingDir: string | undefined

    await generateProviderOutputs({
      bundleAlias: {
        "test-workflow/runtime/state": state,
        "test-workflow/runtime/vercel-vite": vercelRuntime,
        "workflow/api": workflowApi,
        "workflow/runtime": workflowRuntime,
      },
      clientOutDir: "dist/client",
      rootDir,
      workflow: {
        bundleAlias: {},
        bundlePlugins: [{
          name: "test-workflow-transform",
          buildStart(options) {
            workflowTransformWorkingDir = options.cwd
          },
        }],
        runtimeModules: { state, vercelVite: vercelRuntime },
        native: true,
        registryFile: workflowRegistry,
      },
    })

    const vercelFunction = join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs")
    const output = await readFile(vercelFunction, "utf8")
    expect(output).toContain("__workflowModules")
    expect(output).toContain("__workflowConfig")
    expect(output).toContain("__workflowRegistry")
    expect(output).toContain("__workflowEvent")
    expect(workflowTransformWorkingDir).toBe(rootDir)
  })

  it("installs inline Workflow definitions without Workflow DevKit", async () => {
    const rootDir = await createTempProject("vitehub-schedule-inline-workflow-output-")
    const workflowDir = join(rootDir, ".vitehub", "workflow")
    await mkdir(workflowDir, { recursive: true })
    const workflowRegistry = join(workflowDir, "registry.mjs")
    const state = join(workflowDir, "state.mjs")
    await writeFile(workflowRegistry, "export default { recap: async () => ({}) }\n")
    const vercelRuntime = join(workflowDir, "vercel-runtime.mjs")
    await writeFile(state, "export function setWorkflowRuntimeConfig(value) { globalThis.__workflowConfig = value }\nexport function setWorkflowRuntimeRegistry(value) { globalThis.__workflowRegistry = value }\n")
    await writeFile(vercelRuntime, "export async function runWithVercelWorkflowRuntimeEvent(req, res, run) { globalThis.__workflowEvent = { req, res }; return await run() }\n")

    await generateProviderOutputs({
      bundleAlias: { "test-workflow/runtime/state": state, "test-workflow/runtime/vercel-vite": vercelRuntime },
      clientOutDir: "dist/client",
      rootDir,
      workflow: {
        bundleAlias: {},
        runtimeModules: { state, vercelVite: vercelRuntime },
        native: false,
        registryFile: workflowRegistry,
      },
    })

    const output = await readFile(join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs"), "utf8")
    expect(output).toContain("__workflowConfig")
    expect(output).toContain("__workflowRegistry")
    expect(output).toContain("__workflowEvent")
    expect(output).not.toContain("workflow/api")
    expect(output).not.toContain("workflow/runtime")
    expect(output).not.toContain("setVercelWorkflowRuntimeModules")
  })

  it("creates Netlify scheduled function output contributions", async () => {
    const rootDir = await createTempProject("vitehub-schedule-netlify-output-")
    await writeFile(join(rootDir, "src", "AdminReport.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "",
      "export default defineSchedule({ cron: '0 1 * * *', handler: () => 'ok' })",
      "",
    ].join("\n"), "utf8")
    const definitions = discoverScheduleDefinitions({ rootDir })
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    const outputs = await createNetlifyScheduleFunctionOutputs({
      definitions,
      functionRoot: join(rootDir, "netlify", "functions"),
      registryFile,
    })

    expect(outputs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        cron: "0 0 * * *",
        file: join(rootDir, "netlify", "functions", "vitehub-schedule-cleanup.mjs"),
        name: "cleanup",
      }),
      expect.objectContaining({
        cron: "0 1 * * *",
        file: join(rootDir, "netlify", "functions", "vitehub-schedule-adminreport.mjs"),
        name: "AdminReport",
      }),
    ]))
    const cleanup = outputs.find(output => output.name === "cleanup")
    expect(cleanup?.source).toContain("export const config = {")
    expect(cleanup?.source).toContain("schedule: \"0 0 * * *\"")
    expect(cleanup?.source).not.toContain("next_run")
    expect(cleanup?.source).toContain("const scheduledAt = scheduledWakeTime(\"0 0 * * *\")")
    expect(cleanup?.source).toContain("executeStaticSchedule")
  })

  it("emits Deno cron provider wake output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-deno-output-")
    const nestedScheduleDir = join(rootDir, "src", "foo")
    const longScheduleName = "a".repeat(80)
    await mkdir(nestedScheduleDir, { recursive: true })
    for (const file of [
      join(nestedScheduleDir, "bar.schedule.ts"),
      join(rootDir, "src", "foo_2f_bar.schedule.ts"),
      join(rootDir, "src", `${longScheduleName}.schedule.ts`),
    ]) {
      await writeFile(file, [
        "import { defineSchedule } from '@vite-hub/schedule'",
        "export default defineSchedule({ cron: '0 0 * * *', handler: () => 'ok' })",
        "",
      ].join("\n"), "utf8")
    }

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const denoCron = join(rootDir, ".vitehub", "schedule", "deno-cron.mjs")
    const source = await readFile(denoCron, "utf8")

    expect(source).toContain("Deno.cron(cronName, denoCron")
    const cronNames = [...source.matchAll(/"?cronName"?:\s*"([^"]+)"/g)].map(match => match[1])
    expect(cronNames).toHaveLength(4)
    expect(new Set(cronNames).size).toBe(cronNames.length)
    expect(cronNames.every(name => name.length <= 64 && /^[a-z0-9 _-]+$/i.test(name))).toBe(true)
    expect(source).toContain('from "@vite-hub/schedule/runtime/static"')
    expect(source).toContain("unwrapScheduleDefinition")
    expect(source).not.toContain("./registry.mjs")
    expect(source).toContain("handler: () => \"ok\"")
  })

  it("keeps Deno cron names on every build locale and never moves one to another Schedule", async () => {
    const rootDir = await createTempProject("vitehub-schedule-deno-locale-")
    const writeSchedule = async (name: string) => {
      const file = join(rootDir, "src", `${name}.schedule.ts`)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineSchedule } from '@vite-hub/schedule'",
        "export default defineSchedule({ cron: '0 0 * * *', handler: () => 'ok' })",
        "",
      ].join("\n"), "utf8")
    }
    const readCronNames = async () => {
      const source = await readFile(join(rootDir, ".vitehub", "schedule", "deno-cron.mjs"), "utf8")
      return new Map([...source.matchAll(/"cronName":\s*"([^"]+)",[^}]*?"name":\s*"([^"]+)"/g)].map(match => [match[2]!, match[1]!]))
    }
    const generateWithHostLocale = async (locale: string) => {
      const collator = new Intl.Collator(locale)
      const localeCompare = vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (this: string, that: string) {
        return collator.compare(this, that)
      })
      try {
        await generateProviderOutputs({ clientOutDir: "dist/client", host: "deno", rootDir })
      }
      finally {
        localeCompare.mockRestore()
      }
      return readCronNames()
    }
    for (const name of ["hourly", "chores", "tidy", "zip", "Zeta", "foo/bar", "foo_bar"]) await writeSchedule(name)

    const english = await generateWithHostLocale("en-US")
    expect(Object.fromEntries(english)).toEqual({
      "chores": "vitehub-0-chores",
      "cleanup": "vitehub-1-cleanup",
      "foo/bar": expect.stringMatching(/^vitehub_[0-9a-f]{12}-foo_bar$/),
      "foo_bar": "vitehub-2-foo_bar",
      "hourly": "vitehub-4-hourly",
      "tidy": "vitehub-5-tidy",
      "Zeta": "vitehub-6-Zeta",
      "zip": "vitehub-7-zip",
    })
    for (const locale of ["cs", "et", "lt"]) {
      expect(await generateWithHostLocale(locale)).toEqual(english)
    }

    await writeSchedule("aaa")
    const later = await generateWithHostLocale("en-US")
    const handlerByCronName = new Map([...english].map(([name, cronName]) => [cronName, name]))
    for (const [name, cronName] of later) {
      expect(handlerByCronName.get(cronName) ?? name).toBe(name)
    }
    expect(later.get("foo/bar")).toBe(english.get("foo/bar"))
  })

  it("bundles Schedules that import vite-hub/schedule into the Deno cron output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-deno-facade-")
    await writeFile(join(rootDir, "src", "heartbeat.schedule.ts"), [
      "import { defineSchedule } from 'vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => 'ok' })",
    ].join("\n"), "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", host: "deno", rootDir })

    const source = await readFile(join(rootDir, ".vitehub", "schedule", "deno-cron.mjs"), "utf8")
    expect(source).toContain("handler: () => \"ok\"")
    expect(source).not.toContain("\"vite-hub/schedule\"")
  })

  it.each(["vite-hub/schedule", "@vite-hub/schedule"])("preserves runtime helpers imported from %s in Deno output", async (specifier) => {
    const rootDir = await createTempProject("vitehub-schedule-deno-runtime-")
    await writeFile(join(rootDir, "src", "heartbeat.schedule.ts"), [
      `import { defineSchedule, useSchedule } from '${specifier}'`,
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => useSchedule('reminder').start({ at: '2026-12-01T00:00:00Z', payload: {} }) })",
    ].join("\n"), "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", host: "deno", rootDir })

    const source = await readFile(join(rootDir, ".vitehub", "schedule", "deno-cron.mjs"), "utf8")
    expect(source).toContain('useSchedule("reminder").start(')
    expect(source).not.toContain('"vite-hub/schedule"')
  })

  it("registers shifted and declared weekdays with Deno weekday names", async () => {
    const rootDir = await createTempProject("vitehub-schedule-deno-weekdays-")
    for (const [name, cron, timeZone] of [
      ["sydney", "0 9 * * 1-5", "Australia/Sydney"],
      ["sunday", "0 9 * * 0,7", "UTC"],
      ["weekdays", "0 9 * * 1-5", "UTC"],
      ["steps", "0 9 * * 0-6/2", "UTC"],
    ]) {
      await writeFile(join(rootDir, "src", `${name}.schedule.ts`), [
        "import { defineSchedule } from '@vite-hub/schedule'",
        `export default defineSchedule({ cron: '${cron}', timeZone: '${timeZone}', handler: () => 'ok' })`,
      ].join("\n"))
    }
    await generateProviderOutputs({ clientOutDir: "dist/client", host: "deno", rootDir })
    const denoCron = join(rootDir, ".vitehub", "schedule", "deno-cron.mjs")
    const packagesDir = join(rootDir, "node_modules", "@vite-hub")
    await mkdir(packagesDir, { recursive: true })
    await symlink(packageRoot, join(packagesDir, "schedule"), "junction")
    await symlink(join(packageRoot, "..", "runtime"), join(packagesDir, "runtime"), "junction")
    const registrations: Record<string, string> = {}
    vi.stubGlobal("Deno", { cron: (name: string, cron: string) => { registrations[name] = cron } })
    try {
      await import(pathToFileURL(denoCron).href)
      const registered = (name: string) => Object.entries(registrations).find(([id]) => id.endsWith(`-${name}`))?.[1]
      expect(registered("sydney")).toBe("0 22,23 * * SUN,MON,TUE,WED,THU")
      expect(registered("sunday")).toBe("0 9 * * SUN")
      expect(registered("weekdays")).toBe("0 9 * * MON,TUE,WED,THU,FRI")
      expect(registered("steps")).toBe("0 9 * * SUN,TUE,THU,SAT")
      expect(registered("cleanup")).toBe("0 0 * * *")
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("preserves published Deno cron output when closure bundling fails", async () => {
    const rootDir = await createTempProject("vitehub-schedule-deno-output-failure-")
    const denoCron = join(rootDir, ".vitehub", "schedule", "deno-cron.mjs")

    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    const publishedSource = await readFile(denoCron, "utf8")

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
      runtimeImport: "./missing-runtime.mjs",
    })).rejects.toThrow()

    expect(await readFile(denoCron, "utf8")).toBe(publishedSource)
    expect(existsSync(`${denoCron}.vitehub-input-tmp.mjs`)).toBe(false)
    expect(existsSync(`${denoCron}.vitehub-tmp`)).toBe(false)
  })

  it("restores published Schedule sources when provider output generation fails", async () => {
    const rootDir = await createTempProject("vitehub-schedule-sources-rollback-")
    const generatedDir = join(rootDir, ".vitehub", "schedule")
    const retainedSourcesDir = join(rootDir, ".vitehub", "schedule-generations", "test", "sources")
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    const publishedRegistry = await readFile(join(generatedDir, "registry.mjs"), "utf8")

    await rm(join(rootDir, "src", "cleanup.schedule.ts"))
    await Promise.all([
      mkdir(retainedSourcesDir, { recursive: true }),
      writeFile(join(rootDir, "src", "replacement.schedule.ts"), [
        "import { defineSchedule } from '@vite-hub/schedule'",
        "export default defineSchedule({ cron: '0 1 * * *', handler: () => 'replacement' })",
        "",
      ].join("\n"), "utf8"),
    ])

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      retainedSourcesDir,
      rootDir,
      runtimeImport: "./missing-runtime.mjs",
    })).rejects.toThrow()

    await expect(readFile(join(generatedDir, "registry.mjs"), "utf8")).resolves.toBe(publishedRegistry)
    expect(existsSync(join(generatedDir, "sources"))).toBe(false)
  })

  it("publishes retained Schedule sources to every provider output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-deployed-sources-")
    const retainedSourcesDir = join(rootDir, ".vitehub", "schedule-generations", "test", "sources")
    const retainedHandler = join(retainedSourcesDir, "src", "cleanup.schedule.ts")
    await mkdir(dirname(retainedHandler), { recursive: true })
    const workspaceDir = join(retainedSourcesDir, "src", "workspace")
    await mkdir(workspaceDir, { recursive: true })
    await Promise.all([
      writeFile(retainedHandler, [
        "import { defineSchedule } from '@vite-hub/schedule'",
        `const workspace = ${JSON.stringify(join(rootDir, ".vitehub", "schedule", "sources", "src", "workspace"))}`,
        "export default defineSchedule({ cron: '0 1 * * *', handler: () => workspace })",
        "",
      ].join("\n"), "utf8"),
      writeFile(join(workspaceDir, "notes.md"), "deployed\n"),
      writeFile(join(workspaceDir, ".env"), "WORKSPACE_SECRET=fake-test-value\n"),
      writeFile(join(retainedSourcesDir, ".env.local"), "APP_SECRET=fake-test-value\n"),
      writeFile(join(retainedSourcesDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n"),
    ])

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      definitions: [{ handler: retainedHandler, name: "cleanup" }],
      retainedSourcesDir,
      rootDir,
      sourceRootDir: retainedSourcesDir,
    })

    const vercelFunctionDir = join(rootDir, ".vercel/output/functions/api/vitehub/schedules/vercel/cleanup.func")
    const netlifyRoot = createDefaultNetlifyOutputRoot(rootDir)
    const netlifyFunction = join(netlifyRoot, "functions/vitehub-schedule-cleanup.mjs")
    const deployedSourcesDirs = [
      join(createDefaultCloudflareOutputRoot(rootDir), ".vitehub", "schedule", "sources"),
      join(vercelFunctionDir, ".vitehub", "schedule", "sources"),
      join(netlifyRoot, "schedule", "sources"),
    ]
    for (const sourcesDir of deployedSourcesDirs) {
      const deployed = (await readdir(sourcesDir, { recursive: true })).map(path => path.split(sep).join("/")).sort()
      expect(deployed, sourcesDir).toContain("src/workspace/notes.md")
      expect(deployed.filter(path => path.includes(".env") || path.endsWith("pnpm-lock.yaml")), sourcesDir).toEqual([])
    }
    await expect(readFile(netlifyFunction, "utf8")).resolves.toContain('includedFiles: ["../schedule/sources/**"]')
  })

  it("reconciles prior Cloudflare state while publishing retained Schedule sources", async () => {
    const rootDir = await createTempProject("vitehub-schedule-retained-state-")
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    const retainedSourcesDir = join(rootDir, ".vitehub", "schedule-generations", "test", "sources")
    const retainedHandler = join(retainedSourcesDir, "src", "cleanup.schedule.ts")
    await mkdir(dirname(retainedHandler), { recursive: true })
    await writeFile(retainedHandler, "export default defineSchedule({ cron: '0 1 * * *', handler: () => 'next' })\n", "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      definitions: [{ handler: retainedHandler, name: "cleanup" }],
      retainedSourcesDir,
      rootDir,
      sourceRootDir: retainedSourcesDir,
    })

    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    const cloudflareConfig = join(cloudflareRoot, "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 1 * * *"])

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      definitions: [],
      retainedSourcesDir,
      rootDir,
      sourceRootDir: retainedSourcesDir,
    })

    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual([])
    expect(existsSync(join(cloudflareRoot, "index.js"))).toBe(false)
  })

  it("can route Deno cron provider wake output through a preset facade", async () => {
    const rootDir = await createTempProject("vitehub-schedule-deno-facade-output-")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
      runtimeImport: "#app/schedule/runtime",
    })

    const denoCron = join(rootDir, ".vitehub", "schedule", "deno-cron.mjs")
    const source = await readFile(denoCron, "utf8")

    expect(source).toContain('from "#app/schedule/runtime"')
    expect(source).toContain('"cronName": "vitehub-0-cleanup"')
    expect(source).toContain("executeStaticSchedule")
  })

  it("preserves existing provider output files when adding schedule output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-preserve-")
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    const vercelRoot = join(rootDir, ".vercel", "output")
    const netlifyRoot = createDefaultNetlifyOutputRoot(rootDir)
    await mkdir(cloudflareRoot, { recursive: true })
    await mkdir(vercelRoot, { recursive: true })
    await mkdir(join(netlifyRoot, "functions"), { recursive: true })
    await writeFile(join(cloudflareRoot, "existing.txt"), "keep\n", "utf8")
    await writeFile(join(vercelRoot, "existing.txt"), "keep\n", "utf8")
    await writeFile(join(netlifyRoot, "functions", "other.mjs"), "keep\n", "utf8")
    await writeFile(join(netlifyRoot, "functions", "vitehub-schedule-stale.mjs"), "stale\n", "utf8")
    await writeFile(join(cloudflareRoot, "wrangler.json"), JSON.stringify({
      main: "index.js",
      triggers: { crons: ["0 1 * * *"] },
    }), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    await expect(readFile(join(cloudflareRoot, "existing.txt"), "utf8")).resolves.toBe("keep\n")
    await expect(readFile(join(vercelRoot, "existing.txt"), "utf8")).resolves.toBe("keep\n")
    await expect(readFile(join(netlifyRoot, "functions", "other.mjs"), "utf8")).resolves.toBe("keep\n")
    await expect(readFile(join(netlifyRoot, "functions", "vitehub-schedule-stale.mjs"), "utf8")).rejects.toThrow()
    await expect(readFile(join(netlifyRoot, "functions", "vitehub-schedule-cleanup.mjs"), "utf8")).resolves.toContain("schedule: \"0 0 * * *\"")
    expect(JSON.parse(await readFile(join(cloudflareRoot, "wrangler.json"), "utf8")).triggers.crons).toEqual(["0 1 * * *", "0 0 * * *"])
  })

  it("filters malformed provider cron entries before publishing output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-cron-shapes-")
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    const vercelRoot = join(rootDir, ".vercel", "output")
    await mkdir(cloudflareRoot, { recursive: true })
    await mkdir(vercelRoot, { recursive: true })
    await writeFile(join(cloudflareRoot, "wrangler.json"), JSON.stringify({
      main: "index.js",
      triggers: { crons: ["0 1 * * *", null, 42] },
    }), "utf8")
    await writeFile(join(vercelRoot, "config.json"), JSON.stringify({
      crons: [
        { path: "/api/user-cron", schedule: "0 1 * * *" },
        { path: "/api/vitehub/schedules/vercel/stale", schedule: "0 2 * * *" },
        { path: "/api/invalid" },
        "invalid",
        null,
      ],
      version: 3,
    }), "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })

    expect(JSON.parse(await readFile(join(cloudflareRoot, "wrangler.json"), "utf8")).triggers.crons).toEqual(["0 1 * * *", "0 0 * * *"])
    expect(JSON.parse(await readFile(join(vercelRoot, "config.json"), "utf8")).crons).toEqual([
      { path: "/api/user-cron", schedule: "0 1 * * *" },
      { path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" },
    ])

    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(JSON.parse(await readFile(join(cloudflareRoot, "wrangler.json"), "utf8")).triggers.crons).toEqual(["0 1 * * *"])
    expect(JSON.parse(await readFile(join(vercelRoot, "config.json"), "utf8")).crons).toEqual([
      { path: "/api/user-cron", schedule: "0 1 * * *" },
    ])
  })

  it("avoids empty Netlify output and cleans stale files without static schedules", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-empty-netlify-")
    const outputRoot = createDefaultNetlifyOutputRoot(rootDir)
    const functionRoot = join(outputRoot, "functions")

    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(outputRoot)).toBe(false)

    await mkdir(functionRoot, { recursive: true })
    await writeFile(join(functionRoot, "other.mjs"), "keep\n", "utf8")
    await writeFile(join(functionRoot, "vitehub-schedule-stale.mjs"), "stale\n", "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    await expect(readFile(join(functionRoot, "other.mjs"), "utf8")).resolves.toBe("keep\n")
    await expect(readFile(join(functionRoot, "vitehub-schedule-stale.mjs"), "utf8")).rejects.toThrow()

    await rm(join(functionRoot, "other.mjs"))
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(join(rootDir, ".netlify"))).toBe(false)
  })

  it("avoids empty Vercel output and cleans stale files without static schedules", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-empty-vercel-")
    const outputRoot = join(rootDir, ".vercel", "output")
    const functionRoot = join(outputRoot, "functions", "api", "vitehub", "schedules", "vercel")

    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(join(rootDir, ".vercel"))).toBe(false)

    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    expect(existsSync(join(outputRoot, "config.json"))).toBe(true)
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(join(rootDir, ".vercel"))).toBe(false)

    await mkdir(outputRoot, { recursive: true })
    await writeFile(join(outputRoot, "config.json"), JSON.stringify({ ...createVercelConfigJson(), crons: [] }), "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(join(rootDir, ".vercel"))).toBe(false)

    await mkdir(outputRoot, { recursive: true })
    await writeFile(join(outputRoot, "config.json"), JSON.stringify(createVercelConfigJson()), "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(join(rootDir, ".vercel"))).toBe(false)

    await mkdir(join(functionRoot, "stale.func"), { recursive: true })
    await writeFile(join(functionRoot, "stale.func", "index.mjs"), "stale\n", "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(join(rootDir, ".vercel"))).toBe(false)

    await mkdir(outputRoot, { recursive: true })
    const siblingFunction = join(outputRoot, "functions", "__server.func", "index.mjs")
    await mkdir(dirname(siblingFunction), { recursive: true })
    await writeFile(siblingFunction, "keep\n", "utf8")
    await writeFile(join(outputRoot, "config.json"), JSON.stringify(createVercelConfigJson()), "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    await expect(readFile(siblingFunction, "utf8")).resolves.toBe("keep\n")
    await expect(readFile(join(outputRoot, "config.json"), "utf8").then(JSON.parse)).resolves.toEqual(createVercelConfigJson())

    await mkdir(join(functionRoot, "stale.func"), { recursive: true })
    await writeFile(join(functionRoot, "stale.func", "index.mjs"), "stale\n", "utf8")
    const userFunction = join(outputRoot, "functions", "api", "user.func", "index.mjs")
    await mkdir(dirname(userFunction), { recursive: true })
    await writeFile(userFunction, "keep\n", "utf8")
    await writeFile(join(outputRoot, "existing.txt"), "keep\n", "utf8")
    await writeFile(join(outputRoot, "config.json"), JSON.stringify({
      crons: [
        { path: "/api/user-cron", schedule: "0 1 * * *" },
        { path: "/api/vitehub/schedules/vercel/stale", schedule: "0 2 * * *" },
      ],
      routes: [{ handle: "filesystem" }],
      version: 3,
    }), "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(functionRoot)).toBe(false)
    await expect(readFile(userFunction, "utf8")).resolves.toBe("keep\n")
    await expect(readFile(join(outputRoot, "existing.txt"), "utf8")).resolves.toBe("keep\n")
    await expect(readFile(join(outputRoot, "config.json"), "utf8").then(JSON.parse)).resolves.toEqual({
      crons: [{ path: "/api/user-cron", schedule: "0 1 * * *" }],
      routes: [{ handle: "filesystem" }],
      version: 3,
    })

    const unrelatedConfig = "{\n  \"version\": 3,\n  \"custom\": \"keep exact bytes\"\n}\n"
    await writeFile(join(outputRoot, "config.json"), unrelatedConfig, "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    await expect(readFile(join(outputRoot, "config.json"), "utf8")).resolves.toBe(unrelatedConfig)
  })

  describe.each([false, true])("Vercel config cleanup with stale Schedule crons %s", (hasStaleCron) => {
    it.each([
      ["reordered default keys", '{"version":3,"routes":[{"handle":"filesystem"},{"dest":"/__server","src":"/(.*)"}]}', true],
      ["equivalent numeric version", '{"routes":[{"handle":"filesystem"},{"src":"/(.*)","dest":"/__server"}],"version":3.0}', true],
      ["reordered routes", '{"routes":[{"src":"/(.*)","dest":"/__server"},{"handle":"filesystem"}],"version":3}', false],
      ["extra nested property", '{"routes":[{"handle":"filesystem","custom":null},{"src":"/(.*)","dest":"/__server"}],"version":3}', false],
      ["own __proto__ property", '{"routes":[{"handle":"filesystem"},{"src":"/(.*)","dest":"/__server"}],"version":3,"__proto__":{}}', false],
      ["nested constructor property", '{"routes":[{"handle":"filesystem","constructor":{}},{"src":"/(.*)","dest":"/__server"}],"version":3}', false],
      ["nested toString property", '{"routes":[{"handle":"filesystem"},{"src":"/(.*)","dest":"/__server","toString":"custom"}],"version":3}', false],
      ["string version", '{"routes":[{"handle":"filesystem"},{"src":"/(.*)","dest":"/__server"}],"version":"3"}', false],
      ["negative zero version", '{"routes":[{"handle":"filesystem"},{"src":"/(.*)","dest":"/__server"}],"version":-0}', false],
    ])("removes only the default config for %s", async (_name, source, removable) => {
      const rootDir = await createTempProject("vitehub-schedule-vercel-config-equality-")
      const outputRoot = join(rootDir, ".vercel", "output")
      const configFile = join(outputRoot, "config.json")
      const configSource = hasStaleCron
        ? `${source.slice(0, -1)},"crons":[{"path":"/api/vitehub/schedules/vercel/stale","schedule":"0 0 * * *"}]}`
        : source
      await mkdir(outputRoot, { recursive: true })
      await writeFile(configFile, configSource, "utf8")

      await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

      if (removable) {
        expect(existsSync(join(rootDir, ".vercel"))).toBe(false)
      }
      else {
        const expected = hasStaleCron ? `${JSON.stringify(JSON.parse(source), null, 2)}\n` : source
        await expect(readFile(configFile, "utf8")).resolves.toBe(expected)
      }
    })
  })

  it("removes stale Deno and Cloudflare output when no static schedules remain", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-empty-cleanup-")
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    const configFile = join(cloudflareRoot, "wrangler.json")
    const config = JSON.parse(await readFile(configFile, "utf8"))
    await writeFile(configFile, JSON.stringify({
      ...config,
      custom: "keep",
      triggers: { ...config.triggers, crons: ["0 1 * * *", ...config.triggers.crons] },
    }), "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(existsSync(join(rootDir, ".vitehub", "schedule", "deno-cron.mjs"))).toBe(false)
    expect(existsSync(join(rootDir, ".vitehub", "schedule", "cloudflare-worker.mjs"))).toBe(false)
    expect(existsSync(join(rootDir, ".vitehub", "schedule", "registry.mjs"))).toBe(false)
    expect(existsSync(join(rootDir, ".vitehub", "schedule", "vercel-server.mjs"))).toBe(false)
    expect(existsSync(join(cloudflareRoot, "index.js"))).toBe(false)
    await expect(readFile(configFile, "utf8")).resolves.toContain('"custom": "keep"')
    expect(JSON.parse(await readFile(configFile, "utf8")).triggers.crons).toEqual(["0 1 * * *"])
  })

  it.each(["cloudflare", "deno", "netlify", "vercel"] as const)("bundles only the %s host output and removes the Schedule output of other hosts", async (host) => {
    const rootDir = await createTempProject(`vitehub-schedule-output-${host}-host-`)
    const outputs = {
      cloudflare: join(createDefaultCloudflareOutputRoot(rootDir), "index.js"),
      deno: join(rootDir, ".vitehub", "schedule", "deno-cron.mjs"),
      netlify: join(createDefaultNetlifyOutputRoot(rootDir), "functions", "vitehub-schedule-cleanup.mjs"),
      vercel: join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs"),
    }
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    for (const file of Object.values(outputs)) expect(existsSync(file)).toBe(true)
    const bundle = vi.spyOn(rolldown, "bundleEsmEntry")

    try {
      await generateProviderOutputs({ clientOutDir: "dist/client", host, rootDir })
      expect(bundle).toHaveBeenCalledOnce()
    }
    finally {
      bundle.mockRestore()
    }

    for (const [outputHost, file] of Object.entries(outputs)) expect(existsSync(file), outputHost).toBe(outputHost === host)
    expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(host === "vercel")
  })

  it("writes no Schedule wake output for a Node build", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-node-host-")
    const bundle = vi.spyOn(rolldown, "bundleEsmEntry")

    try {
      await generateProviderOutputs({ clientOutDir: "dist/client", host: "node", rootDir })
      expect(bundle).not.toHaveBeenCalled()
    }
    finally {
      bundle.mockRestore()
    }

    expect(existsSync(createDefaultCloudflareOutputRoot(rootDir))).toBe(false)
    expect(existsSync(createDefaultNetlifyOutputRoot(rootDir))).toBe(false)
    expect(existsSync(join(rootDir, ".vercel"))).toBe(false)
    expect(existsSync(join(rootDir, ".vitehub", "schedule", "deno-cron.mjs"))).toBe(false)
  })

  it("preserves a peer Cloudflare worker when removing stale Schedule output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-peer-worker-")
    const cloudflareWorker = join(createDefaultCloudflareOutputRoot(rootDir), "index.js")
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    await writeFile(cloudflareWorker, "peer worker\n", "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    await expect(readFile(cloudflareWorker, "utf8")).resolves.toBe("peer worker\n")
  })

  it("preserves an existing Cloudflare trigger that matches a generated cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-cron-ownership-")
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareRoot, { recursive: true })
    const configFile = join(cloudflareRoot, "wrangler.json")
    await writeFile(configFile, JSON.stringify({
      main: "index.js",
      triggers: { crons: ["0 0 * * *"] },
    }), "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })
    await generateProviderOutputs({ clientOutDir: "dist/client", definitions: [], rootDir })

    expect(JSON.parse(await readFile(configFile, "utf8")).triggers.crons).toEqual(["0 0 * * *"])
  })

  it("reports provider cron syntax limitations before output generation", () => {
    expect(() => validateProviderCron("0 0 1 1 * 2026", "cleanup")).toThrow(/provider wake output only supports five-field UTC cron syntax/)
    expect(() => validateProviderCron("0 0 * JAN *", "cleanup")).toThrow(/provider wake output only supports five-field UTC cron syntax/)
    expect(() => validateProviderCron("0 0 1 * 1", "cleanup")).toThrow(/provider wake output only supports five-field UTC cron syntax/)
  })

  it("resolves the public Schedule entry from the declared package root", () => {
    expect(resolveSchedulePublicEntry((specifier) => {
      expect(specifier).toBe("@vite-hub/schedule/package.json")
      return "file:///repo/node_modules/@vite-hub/schedule/package.json"
    })).toBe("/repo/node_modules/@vite-hub/schedule/dist/index.js")
  })

  it("writes Cloudflare schedule output to an existing Wrangler main", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-custom-main-")
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareRoot, { recursive: true })
    await writeFile(join(cloudflareRoot, "wrangler.json"), JSON.stringify({
      main: "worker.js",
    }), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    expect(existsSync(join(cloudflareRoot, "worker.js"))).toBe(true)
    expect(existsSync(join(cloudflareRoot, "index.js"))).toBe(false)
    expect(JSON.parse(await readFile(join(cloudflareRoot, "wrangler.json"), "utf8")).main).toBe("worker.js")
  })

  it("rejects dynamic cron expressions before provider output generation", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-dynamic-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "const suffix = '0'",
      "export default defineSchedule({ cron: '0 0 * * *' + suffix, handler: () => 'ok' })",
      "",
    ].join("\n"), "utf8")

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })).rejects.toThrow(/must declare a static cron string/)
  })

  it("writes Cloudflare triggers with weekday names and matches each trigger to its Schedule", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-cloudflare-weekdays-")
    for (const [name, cron, timeZone] of [
      ["sunday", "0 20 * * 0", "UTC"],
      ["weekdays", "0 4 * * 1-5", "UTC"],
      ["list", "0 9 * * 1,3,5", "UTC"],
      ["tokyo", "30 1 * * 1", "Asia/Tokyo"],
    ]) {
      await writeFile(join(rootDir, "src", `${name}.schedule.ts`), [
        "import { defineSchedule } from '@vite-hub/schedule'",
        `export default defineSchedule({ cron: '${cron}', timeZone: '${timeZone}', handler: ({ cron }) => {`,
        `  globalThis.weekdayRuns = [...(globalThis.weekdayRuns ?? []), '${name} ' + cron]`,
        "} })",
      ].join("\n"), "utf8")
    }
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })

    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    expect(JSON.parse(await readFile(join(cloudflareRoot, "wrangler.json"), "utf8")).triggers.crons).toEqual([
      "0 0 * * *",
      "0 9 * * MON,WED,FRI",
      "0 20 * * SUN",
      "30 16 * * SUN",
      "0 4 * * MON,TUE,WED,THU,FRI",
    ])
    expect(JSON.parse(await readFile(join(rootDir, ".vercel", "output", "config.json"), "utf8")).crons).toContainEqual({
      path: "/api/vitehub/schedules/vercel/tokyo",
      schedule: "30 16 * * 0",
    })
    const netlifyModule = await import(pathToFileURL(join(createDefaultNetlifyOutputRoot(rootDir), "functions", "vitehub-schedule-weekdays.mjs")).href)
    expect(netlifyModule.config.schedule).toBe("0 4 * * 1-5")

    const runs = () => (globalThis as { weekdayRuns?: string[] }).weekdayRuns ?? []
    const { default: cloudflareHandler } = await import(pathToFileURL(join(cloudflareRoot, "index.js")).href)
    for (const [cron, scheduledTime] of [
      ["0 20 * * SUN", "2026-11-22T20:00:00Z"],
      ["0 4 * * MON,TUE,WED,THU,FRI", "2026-11-23T04:00:00Z"],
      ["0 9 * * MON,WED,FRI", "2026-11-23T09:00:00Z"],
      ["30 16 * * SUN", "2026-11-22T16:30:00Z"],
      ["0 4 * * 1-5", "2026-11-22T04:00:00Z"],
    ]) {
      await cloudflareHandler.scheduled({ cron, scheduledTime: Date.parse(scheduledTime!) }, {}, { waitUntil: vi.fn() })
    }
    expect(runs()).toEqual(["sunday 0 20 * * 0", "weekdays 0 4 * * 1-5", "list 0 9 * * 1,3,5", "tokyo 30 16 * * 0"])
  })

  it("runs a time-zoned Schedule from a UTC host cron and checks the local time on each wake", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-time-zone-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 8 * * *', timeZone: 'Europe/Madrid', handler: ({ idempotencyKey }) => {",
      "  globalThis.scheduleRuns = [...(globalThis.scheduleRuns ?? []), idempotencyKey]",
      "} })",
      "",
    ].join("\n"), "utf8")
    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })

    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    expect(JSON.parse(await readFile(join(cloudflareRoot, "wrangler.json"), "utf8")).triggers.crons).toEqual(["0 6,7 * * *"])
    expect(JSON.parse(await readFile(join(rootDir, ".vercel", "output", "config.json"), "utf8")).crons).toEqual([{
      path: "/api/vitehub/schedules/vercel/cleanup",
      schedule: "0 6,7 * * *",
    }])
    const runs = () => (globalThis as { scheduleRuns?: string[] }).scheduleRuns ?? []
    const { default: cloudflareHandler } = await import(pathToFileURL(join(cloudflareRoot, "index.js")).href)
    for (const scheduledTime of ["2026-07-15T06:00:00Z", "2026-07-15T07:00:00Z"]) {
      await cloudflareHandler.scheduled({ cron: "0 6,7 * * *", scheduledTime: Date.parse(scheduledTime) }, {}, { waitUntil: vi.fn() })
    }
    expect(runs()).toEqual(["schedule:cleanup:2026-07-15T06:00:00.000Z"])

    const netlifyModule = await import(pathToFileURL(join(createDefaultNetlifyOutputRoot(rootDir), "functions", "vitehub-schedule-cleanup.mjs")).href)
    expect(netlifyModule.config.schedule).toBe("0 6,7 * * *")
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      for (const now of ["2026-01-15T06:00:04Z", "2026-01-15T07:02:31Z"]) {
        vi.setSystemTime(new Date(now))
        expect((await netlifyModule.default(new Request("https://schedule.example"))).status).toBe(204)
      }
    }
    finally {
      vi.useRealTimers()
    }
    expect(runs()).toEqual(["schedule:cleanup:2026-07-15T06:00:00.000Z", "schedule:cleanup:2026-01-15T07:00:00.000Z"])
  })

  it("reads timeZone from the source and lets a cron override run in UTC", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-time-zone-source-")
    const write = async (definition: string) => await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), `export default ${definition}\n`, "utf8")
    const generate = async (cron?: Record<string, string>) => await generateProviderOutputs({ clientOutDir: "dist/client", cron, rootDir })
    const vercelCrons = async () => JSON.parse(await readFile(join(rootDir, ".vercel", "output", "config.json"), "utf8")).crons

    await write("defineSchedule({ cron: '0 8 * * *', timeZone: 'America/New_York', handler: () => 'ok' })")
    await generate()
    expect(await vercelCrons()).toEqual([{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 12,13 * * *" }])

    await write("defineSchedule({ cron: '0 8 * * *', timeZone, handler: () => 'ok' })")
    await expect(generate()).rejects.toThrow(/declares timeZone with a value that is not a static string\. Host cron output reads timeZone at build time/)
    await generate({ cleanup: "0 7 * * *" })
    expect(await vercelCrons()).toEqual([{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 7 * * *" }])

    await write("defineSchedule({ cron: '0 8 * * *', timeZone: 'UTC', handler: () => 'ok' })")
    await generate()
    expect(await vercelCrons()).toEqual([{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 8 * * *" }])
  })

  it("reads cron from the top-level schedule object", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-top-level-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule({",
      "  handler: () => ({ cron: '0 1 * * *' }),",
      "  cron: '0 2 * * *',",
      "})",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const vercelConfig = join(rootDir, ".vercel", "output", "config.json")
    expect(JSON.parse(await readFile(vercelConfig, "utf8")).crons).toEqual([{
      path: "/api/vitehub/schedules/vercel/cleanup",
      schedule: "0 2 * * *",
    }])
  })

  it("reads cron from a top-level property with leading comments", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-commented-property-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule({",
      "  handler: () => 'ok',",
      "  /* schedule */ cron: '0 2 * * *',",
      "})",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const vercelConfig = join(rootDir, ".vercel", "output", "config.json")
    expect(JSON.parse(await readFile(vercelConfig, "utf8")).crons).toEqual([{
      path: "/api/vitehub/schedules/vercel/cleanup",
      schedule: "0 2 * * *",
    }])
  })

  it("balances regex literals while reading top-level provider cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-regex-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule({",
      "  handler: () => /}/.test('x'),",
      "  cron: '0 2 * * *',",
      "})",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("balances regex literals after await while reading top-level provider cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-await-regex-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule({",
      "  handler: async () => { await /}/.test('x') },",
      "  cron: '0 2 * * *',",
      "})",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("balances regex literals after throw while reading top-level provider cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-throw-regex-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule({",
      "  handler: () => { throw /}/.test('x') },",
      "  cron: '0 2 * * *',",
      "})",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("balances regex literals after unary keywords while reading top-level provider cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-unary-regex-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule({",
      "  handler: () => { void /}/.test('x'); return typeof /}/ },",
      "  cron: '0 2 * * *',",
      "})",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("balances template interpolation while reading top-level provider cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-template-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule({",
      "  handler: () => `${`x`}`,",
      "  cron: '0 2 * * *',",
      "})",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("ignores commented defineSchedule examples when reading static provider cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-commented-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "// export default defineSchedule({ cron: '0 1 * * *', handler: () => 'docs' })",
      "export default defineSchedule({ cron: '0 2 * * *', handler: () => 'ok' })",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("ignores quoted defineSchedule examples when reading static provider cron", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-quoted-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "const docs = \"export default defineSchedule({ cron: '0 1 * * *', handler: () => 'docs' })\"",
      "export default defineSchedule({ cron: '0 2 * * *', handler: () => 'ok' })",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("reads static provider cron from generic defineSchedule exports", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-generic-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default defineSchedule<string>({ cron: '0 2 * * *', handler: () => 'ok' })",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it.each([
    "satisfies Record<string, unknown>",
    "as Record<string, unknown>",
    "satisfies { config: Record<string, unknown> }",
    "satisfies (Record<string, unknown>)",
    'satisfies import("types").Record<string, unknown>',
    "satisfies First<string, unknown> & Second<string, unknown>",
    "as First<string, unknown> | Second<string, unknown>",
    "as true extends true ? Options<string, unknown> : never",
    "as true extends true ? readonly Other<string, unknown>[] : never",
    'as true extends true ? ScheduleDefinitionInput : `${Extract<"a" | "b", string>}`',
    "as false extends true ? never : Options<string, unknown>",
    "as false extends true ? never : Types.Options<string, unknown>",
    "as true extends true ? keyof /* branch */ Types.Options<string, unknown> : never",
    "as true extends true ? ScheduleDefinitionInput : { config: string, other: number }",
    "as true extends true ? { config: string, other: number } : ScheduleDefinitionInput",
    "as true extends true ? ScheduleDefinitionInput : [config: string, other: number]",
    "as true extends true ? ScheduleDefinitionInput : ((config: string, other: number) => void)",
    "as keyof Record<string, unknown> extends PropertyKey ? Definition : never",
    "as unknown as typeof shape<string, unknown>",
    "as unknown as typeof /* value */ shapes.schedule /* args */ <string, unknown>",
    "as unknown as () => { config: Record<string, unknown> }",
    "as unknown as new () => { config: Record<string, unknown> }",
    "as unknown as () => [config: Record<string, unknown>, extra: string]",
    "as unknown as new () => [config: Record<string, unknown>, extra: string]",
    "as unknown as () => ({ config: Record<string, unknown> })",
    "as unknown as () => (Result<string, unknown>)",
    "as unknown as () => ((Result<string, unknown>))",
    "as unknown as (<T, U>() => Result<T, U>)",
    'as unknown as "manual" | Result<string, unknown>',
    "as unknown as 'manual' | Result<string, unknown>",
    "as unknown as 42 | Result<string, unknown>",
    "as unknown as -42 | Result<string, unknown>",
    'as unknown as T extends `${infer A}-${infer B}` ? Foo<A, B> : never',
    'as unknown as T extends /* constraint */ `${infer A}-${infer B}` ? Foo<A, B> : never',
    "as unknown as f\\u006Fo<string, unknown> | Other<string, unknown>",
    "as unknown as f\\u{006F}o<string, unknown> & Other<string, unknown>",
    "as unknown as 命名空间.f\\u006Fo<string, unknown> | Other<string, unknown>",
    "as unknown as -.5 | Result<string, unknown>",
    "as unknown as - .5 | Result<string, unknown>",
    "as unknown as - /* comment */ .5 | Result<string, unknown>",
    "as unknown as - /* comment */ 0xF | Result<string, unknown>",
    "as unknown as - 42n | Result<string, unknown>",
    "as unknown as -\n.5e-3 | Result<string, unknown>",
    "as unknown as - // comment\n42n | Result<string, unknown>",
    "as unknown as -.5e-3 | Result<string, unknown>",
    "as unknown as -0xF | Result<string, unknown>",
    "as unknown as -0b10 | Result<string, unknown>",
    "as unknown as -0o10 | Result<string, unknown>",
    "as unknown as -42n | Result<string, unknown>",
    "as Foo < string, unknown > as ScheduleDefinitionInput",
    "as Foo < string, unknown > satisfies ScheduleDefinitionInput",
    'as unknown as keyof `${Extract<"a" | "b", string>}`',
    "as unknown as -1 | Result<string, unknown>",
    "as unknown as -1e-3 | Result<string, unknown>",
    "as unknown as Result<string, unknown> | -42",
    "as unknown as 42n | Result<string, unknown>",
    'as unknown as () => `${Extract<"a" | "b", string>}`',
    'as unknown as new () => `${Extract<"a" | "b", string>}`',
    'as unknown as () => () => `${Extract<"a" | "b", string>}`',
    "as unknown as ((<T, U>(value: T) => Result<T, U>))",
    "as unknown as (new <T, U>() => Result<T, U>)",
    "as unknown as () => ((value: string) => { config: Record<string, unknown> })",
    "as unknown as () => /* return */ { config: Record<string, unknown> }",
    "as unknown as () => () => { config: Record<string, unknown> }",
    "as unknown as () => Result<string, unknown>",
    "as unknown as new () => Result<string, unknown>",
    "as unknown as (value: unknown) => asserts value is Result<string, unknown>",
    "as unknown as (value: unknown) => value is Result<string, unknown>",
    "as unknown as (value: unknown) => this is Result<string, unknown>",
    "as unknown as (callback: (value: string) => void) => Result<string, unknown>",
    "as unknown as () => readonly Result<string, unknown>[]",
    "as unknown as () => keyof Result<string, unknown>",
    "as unknown as () => typeof shape<string, unknown>",
    "as unknown as () => Result<string, unknown> & Types.Other<number, boolean>",
    "as unknown as () => Result<string, unknown> | Other<number, boolean>",
    "as unknown as (value: unknown) => value is Result<string, unknown> | Other<number, boolean>",
    "as unknown as (value: unknown) => asserts value is Result<string, unknown> & Types.Other<number, boolean>",
    "as unknown as (value: unknown) => this is Result<string, unknown> | Other<number, boolean>",
    "as unknown as (value: unknown) => value is Result<string, unknown> | /* member */ 类型<number, boolean>",
    "as unknown as T extends infer 类型 extends Pair<string, unknown> ? Definition : never",
    "as unknown as T extends infer 类型 extends 命名空间.类型<string, unknown> ? Definition : never",
    "as unknown as T extends infer R extends Pair<string, unknown> ? Definition : never",
    "as unknown as T extends 类型<string, unknown> ? Definition : never",
    "as unknown as T extends 命名空间.类型<string, unknown> ? Definition : never",
    "as unknown as T extends keyof /* constraint */ 命名空间.类型<string, unknown> ? Definition : never",
    "as unknown as T extends infer R extends 类型<string, unknown> ? Definition : never",
    'satisfies import("types", { with: { "resolution-mode": "import" } }).Record<string, unknown>',
    "as 𐀀Type<string, unknown>",
    "as Type𐀀<string, unknown> | Other<string, unknown>",
    "as unknown as T extends 𐀀Type<string, unknown> ? Definition : never",
    "as unknown as T extends (Pair<string, unknown>) ? Definition : never",
    "as unknown as T extends [string, unknown] ? Result<string, unknown> : never",
    "as unknown as T extends /* constraint */ [first: string, second: unknown] ? Result<string, unknown> : never",
    "as unknown as T extends { first: string, second: unknown } ? Result<string, unknown> : never",
    "as unknown as T extends ((Pair<string, unknown>)) ? Definition : never",
    "as unknown as T extends /* constraint */ (Pair<string, unknown>) ? Definition : never",
    "as unknown as T extends infer 𐀀Type extends Pair<string, unknown> ? Definition : never",
    "as unknown as (value: unknown) => value is (Result<string, unknown>)",
    "as \\u0066oo<string, unknown>",
    "as f\\u006Fo<string, unknown>",
    "as foo\\u{006f}<string, unknown>",
    "as 类型<string, unknown>",
    "as 类型<string, unknown> | Other<string, unknown>",
    "satisfies 类型<string, unknown> & Other<string, unknown>",
    "as 类型<string, unknown> | Другой<string, unknown>",
    'as import /* type */ ("types" /* module */, /* attributes */ { with: { "resolution-mode": "require" } } /* end */).Record<string, unknown>',
    'satisfies import /* type */ ("types" /* module */).Record<string, unknown>',
  ])("reads static provider cron from a generic assertion: %s", async (assertion) => {
    const rootDir = await createTempProject("vitehub-schedule-output-assertion-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"),
      `export default defineSchedule({ cron: '0 2 * * *', handler: () => 'ok' } ${assertion})\n`, "utf8")

    await generateProviderOutputs({ clientOutDir: "dist/client", rootDir })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it("reads static provider cron from parenthesized defineSchedule exports", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-parenthesized-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "export default ((defineSchedule({ cron: '0 2 * * *', handler: () => 'ok' })))",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })

    const cloudflareConfig = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
    expect(JSON.parse(await readFile(cloudflareConfig, "utf8")).triggers.crons).toEqual(["0 2 * * *"])
  })

  it.each([
    "as Foo<string> ^ (bar())",
    "as unknown as 类型-x",
    'as unknown as "manual" `tag`',
    "as unknown as 'manual' `tag`",
    "as unknown as 类型 `tag`",
    "as unknown as 𐀀类型 `tag`",
    "as unknown as \\u{0066} `tag`",
    "as unknown as { kind: string } `tag`",
    "as unknown as 𐀀Type-x",
    "as unknown as \\u0066oo-x",
    "as unknown as as-foo",
    "as unknown as as -42",
    "as unknown as satisfies-foo",
    "as unknown as is-foo",
    'as unknown as () => `${string}`-foo',
    'as unknown as keyof `${string}`-foo',
    "as unknown as () => { config: Record<string, unknown> } + fallback",
    "as unknown as new () => [config: Record<string, unknown>] (argument)",
    "as unknown as () => { config: string } ? fallback : alternate",
    "as unknown as () => (Result<string, unknown> + fallback)",
    "as unknown as new () => ((Result<string, unknown> || fallback))",
    "as unknown as () => (Result<string, unknown> (argument))",
    "as unknown as () => (Result<string, unknown> ? fallback : alternate)",
    "as (Result<string, unknown> + fallback)",
    "as unknown as () => (Result<string, unknown> ^ (bar()))",
    "as unknown as () => Result<string, unknown> + fallback",
    "as unknown as () => Result<string, unknown> || fallback",
    "as unknown as () => Result<string, unknown> ? fallback : alternate",
    "as unknown as () => Result<string, unknown> (argument)",
    "as unknown as new () => Result<string, unknown> + fallback",
    "as unknown as new () => Result<string, unknown> || fallback",
    "as unknown as new () => Result<string, unknown> ? fallback : alternate",
    "as unknown as new () => Result<string, unknown> (argument)",
    "as unknown as (value: unknown) => asserts value is Result<string, unknown> + fallback",
    "as unknown as (value: unknown) => asserts value is Result<string, unknown> || fallback",
    "as unknown as (value: unknown) => asserts value is Result<string, unknown> ? fallback : alternate",
    "as unknown as (value: unknown) => asserts value is Result<string, unknown> (argument)",
    "as T extends (Pair<string, unknown> + fallback) ? Definition : never",
    "as T extends (Pair<string, unknown>(argument)) ? Definition : never",
    "as Definition ? fallback : fallback",
    "as true extends true ? Definition : never ? fallback : fallback",
    "as Definition ? { config: string, other: number } : fallback",
    "as true extends true ? Definition : never ? (bar()) : fallback",
  ])("rejects runtime expressions after cron assertion types: %s", async (assertion) => {
    const rootDir = await createTempProject("vitehub-schedule-output-runtime-assertion-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"),
      `export default defineSchedule({ cron: '0 2 * * *' } ${assertion})\n`, "utf8")

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })).rejects.toThrow(/Schedule discovery requires a direct default export/)
  })

  it.each([">fallback", ">>fallback", ">>>fallback", ">=fallback", "<fallback", "<<fallback", "<=fallback"])("rejects compact relational cron assertions: %s", async (operator) => {
    const rootDir = await createTempProject("vitehub-schedule-output-relational-assertion-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"),
      `export default defineSchedule({ cron: '0 2 * * *' } as Foo${operator})\n`, "utf8")

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })).rejects.toThrow(/Schedule discovery requires a direct default export/)
  })

  it.each([
    "({ cron: '0 2 * * *' } as Foo) `tag`",
    "({ cron: '0 2 * * *' } as Foo<string>) `tag`",
  ])("rejects tagged-template expressions after cron assertions: %s", async (expression) => {
    const rootDir = await createTempProject("vitehub-schedule-output-tagged-assertion-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"),
      `export default defineSchedule(${expression})\n`, "utf8")

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })).rejects.toThrow(/Schedule discovery requires a direct default export/)
  })

  it("rejects raw default objects for provider cron extraction", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-raw-object-cron-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "const docs = 'export default helper'",
      "export default { cron: '0 2 * * *', handler: () => 'ok' }",
      "",
    ].join("\n"), "utf8")

    await expect(generateProviderOutputs({
      clientOutDir: "dist/client",
      rootDir,
    })).rejects.toThrow(/must declare a static cron string/)
  })

  it("preserves existing Vercel output config when adding schedule crons", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-config-")
    const outputRoot = join(rootDir, ".vercel", "output")
    await mkdir(outputRoot, { recursive: true })
    await writeFile(join(outputRoot, "config.json"), JSON.stringify({
      routes: [{ src: "/api/(.*)", dest: "/api/index.func" }],
      version: 3,
    }), "utf8")
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    await writeFile(registryFile, "export default {}\n", "utf8")

    await writeVercelScheduleFunctions({
      definitions: [{
        handler: join(rootDir, "src", "cleanup.schedule.ts"),
        name: "cleanup",
      }],
      outputRoot,
      registryFile,
      rootDir,
    }, new Map([["cleanup", "0 0 * * *"]]))

    expect(JSON.parse(await readFile(join(outputRoot, "config.json"), "utf8"))).toMatchObject({
      crons: [{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" }],
      routes: [{ src: "/api/(.*)", dest: "/api/index.func" }],
      version: 3,
    })
  })

  it("removes stale generated Vercel schedule crons when rewriting config", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-stale-crons-")
    const outputRoot = join(rootDir, ".vercel", "output")
    await mkdir(outputRoot, { recursive: true })
    await writeFile(join(outputRoot, "config.json"), JSON.stringify({
      crons: [
        { path: "/api/user-cron", schedule: "0 1 * * *" },
        { path: "/api/vitehub/schedules/vercel/old-cleanup", schedule: "0 2 * * *" },
      ],
      version: 3,
    }), "utf8")
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    await writeFile(registryFile, "export default {}\n", "utf8")

    await writeVercelScheduleFunctions({
      definitions: [{
        handler: join(rootDir, "src", "cleanup.schedule.ts"),
        name: "cleanup",
      }],
      outputRoot,
      registryFile,
      rootDir,
    }, new Map([["cleanup", "0 0 * * *"]]))

    expect(JSON.parse(await readFile(join(outputRoot, "config.json"), "utf8")).crons).toEqual([
      { path: "/api/user-cron", schedule: "0 1 * * *" },
      { path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" },
    ])
  })

  it("uses server aliases when bundling Vercel schedule functions", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-alias-")
    const aliasFile = join(rootDir, "server-imports.mjs")
    const outputRoot = join(rootDir, ".vercel", "output")
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    await writeFile(aliasFile, "export const marker = 'server-alias-marker'\n", "utf8")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "import { marker } from '#imports'",
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => marker })",
      "",
    ].join("\n"), "utf8")
    await writeFile(registryFile, [
      "const registry = {",
      `  cleanup: async () => import(${JSON.stringify(join(rootDir, "src", "cleanup.schedule.ts"))}),`,
      "}",
      "export default registry",
      "",
    ].join("\n"), "utf8")

    await writeVercelScheduleFunctions({
      bundleAlias: { "#imports": aliasFile },
      definitions: [{
        handler: join(rootDir, "src", "cleanup.schedule.ts"),
        name: "cleanup",
      }],
      outputRoot,
      registryFile,
      rootDir,
    }, new Map([["cleanup", "0 0 * * *"]]))

    await expect(readFile(join(outputRoot, "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs"), "utf8")).resolves.toContain("server-alias-marker")
  })

  it("uses Vite aliases when bundling provider output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-vite-alias-")
    const aliasFile = join(rootDir, "schedule-helper.mjs")
    await writeFile(aliasFile, "export const marker = 'vite-alias-marker'\n", "utf8")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "import { marker } from '#schedule-helper'",
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => marker })",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      bundleAlias: { "#schedule-helper": aliasFile },
      clientOutDir: "dist/client",
      rootDir,
    })

    await expect(readFile(join(createDefaultCloudflareOutputRoot(rootDir), "index.js"), "utf8")).resolves.toContain("vite-alias-marker")
    await expect(readFile(join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs"), "utf8")).resolves.toContain("vite-alias-marker")
  })

  it("preserves Cloudflare runtime imports in standalone output", async () => {
    const rootDir = await createTempProject("vitehub-schedule-output-cloudflare-runtime-")
    await writeFile(join(rootDir, "src", "cleanup.schedule.ts"), [
      "import { EmailMessage } from 'cloudflare:email'",
      "export default defineSchedule({ cron: '0 0 * * *', handler: () => EmailMessage })",
      "",
    ].join("\n"), "utf8")

    await generateProviderOutputs({
      bundleExternal: ["cloudflare:email"],
      clientOutDir: "dist/client",
      rootDir,
    })

    await expect(readFile(join(createDefaultCloudflareOutputRoot(rootDir), "index.js"), "utf8")).resolves.toContain("cloudflare:email")
  })

  it("rejects sanitized Vercel function path collisions", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-collision-")
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    await writeFile(registryFile, "export default {}\n", "utf8")

    await expect(writeVercelScheduleFunctions({
      definitions: [
        { handler: join(rootDir, "src", "cleanup.schedule.ts"), name: "daily?report" },
        { handler: join(rootDir, "src", "cleanup.schedule.ts"), name: "daily:report" },
      ],
      outputRoot: join(rootDir, ".vercel", "output"),
      registryFile,
      rootDir,
    }, new Map([
      ["daily?report", "0 0 * * *"],
      ["daily:report", "0 0 * * *"],
    ]))).rejects.toThrow(/same Vercel function path/)
  })

  it("rejects normalized Vercel function path collisions", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-normalized-collision-")
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    await writeFile(registryFile, "export default {}\n", "utf8")

    await expect(writeVercelScheduleFunctions({
      definitions: [
        { handler: join(rootDir, "src", "cleanup.schedule.ts"), name: "reports/daily" },
        { handler: join(rootDir, "src", "cleanup.schedule.ts"), name: "reports//daily" },
      ],
      outputRoot: join(rootDir, ".vercel", "output"),
      registryFile,
      rootDir,
    }, new Map([
      ["reports/daily", "0 0 * * *"],
      ["reports//daily", "0 0 * * *"],
    ]))).rejects.toThrow(/same Vercel function path/)
  })

  it("emits Vercel handlers that load nested schedule names from the full path", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-nested-")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await writeFile(registryFile, "export default {}\n", "utf8")

    await writeVercelScheduleFunctions({
      definitions: [{ handler: join(rootDir, "src", "cleanup.schedule.ts"), name: "reports/daily" }],
      outputRoot: join(rootDir, ".vercel", "output"),
      registryFile,
      rootDir,
    }, new Map([["reports/daily", "0 0 * * *"]]))

    const source = await readFile(join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "reports", "daily.func", "index.mjs"), "utf8")
    expect(source).toContain("const name = \"reports/daily\"")
  })

  it("emits Vercel handlers that require the cron secret", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-auth-")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await writeFile(registryFile, "export default {}\n", "utf8")

    await writeVercelScheduleFunctions({
      definitions: [{ handler: join(rootDir, "src", "cleanup.schedule.ts"), name: "cleanup" }],
      outputRoot: join(rootDir, ".vercel", "output"),
      registryFile,
      rootDir,
    }, new Map([["cleanup", "0 0 * * *"]]))

    const source = await readFile(join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs"), "utf8")
    expect(source).toContain("process.env.CRON_SECRET")
    expect(source).toContain("if (!isScheduleCronAuthorized(authorization, cronSecret))")
    expect(source).not.toContain("!== `Bearer ${cronSecret}`")
    expect(source).toContain("res.statusCode = 401")

    const { default: handler }: { default: (req: { headers: Record<string, string>, url: string }, res: { end: (body?: string) => void, statusCode?: number }) => Promise<void> } = await import(pathToFileURL(join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs")).href)
    const run = async (authorization?: string) => {
      const res: { end: (body?: string) => void, statusCode?: number } = { end: () => {} }
      await handler({ headers: authorization ? { authorization } : {}, url: "/api/vitehub/schedules/vercel/cleanup" }, res)
      return res.statusCode
    }
    const previousSecret = process.env.CRON_SECRET
    try {
      for (const secret of [undefined, ""]) {
        if (secret === undefined) delete process.env.CRON_SECRET
        else process.env.CRON_SECRET = secret
        for (const authorization of [undefined, "Bearer ", "Bearer undefined", "Bearer cron-secret"]) {
          expect(await run(authorization)).toBe(401)
        }
      }
      process.env.CRON_SECRET = "cron-secret"
      for (const authorization of [undefined, "Bearer cron", "Bearer cron-secret-", "Bearer cron-secreT", "Basic cron-secret"]) {
        expect(await run(authorization)).toBe(401)
      }
      expect(await run("Bearer cron-secret")).toBe(404)
    }
    finally {
      if (previousSecret === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = previousSecret
    }
  })

  it("emits Vercel handlers that load unsanitized schedule names", async () => {
    const rootDir = await createTempProject("vitehub-schedule-vercel-unsanitized-")
    await mkdir(join(rootDir, ".vitehub", "schedule"), { recursive: true })
    const registryFile = join(rootDir, ".vitehub", "schedule", "registry.mjs")
    await writeFile(registryFile, "export default {}\n", "utf8")

    await writeVercelScheduleFunctions({
      definitions: [{ handler: join(rootDir, "src", "cleanup.schedule.ts"), name: "billing:daily" }],
      outputRoot: join(rootDir, ".vercel", "output"),
      registryFile,
      rootDir,
    }, new Map([["billing:daily", "0 0 * * *"]]))

    const source = await readFile(join(rootDir, ".vercel", "output", "functions", "api", "vitehub", "schedules", "vercel", "billing_daily.func", "index.mjs"), "utf8")
    expect(source).toContain("const name = \"billing:daily\"")
  })
})
