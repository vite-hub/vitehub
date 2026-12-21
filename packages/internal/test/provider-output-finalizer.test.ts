import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { describe, expect, it, onTestFinished, vi } from "vitest"

import type { Rolldown } from "vite"

import {
  captureProviderDeploymentOutputGeneration,
  contributeProviderDeploymentOutput,
  createDefaultCloudflareOutputRoot,
  createDefaultVercelOutputRoot,
  createProviderDeploymentOutputGenerationState,
  finalizeProviderDeploymentOutputs,
  resetProviderDeploymentOutputs,
} from "../src/build/deployment-output.ts"
import { bundleEsmEntry } from "../src/build/rolldown.ts"
import { createProviderOutputCatalog } from "../src/build/provider-output-catalog.ts"
import { createGate, openProviderCatalog } from "./support/provider-output.ts"
import { readJson, tempDir, writeFiles, writeText } from "./support/temp.ts"

type BundledProviderOutput = Pick<typeof import("../src/build/deployment-output.ts"),
  | "contributeProviderDeploymentOutput"
  | "createProviderOutputCatalog"
  | "finalizeProviderDeploymentOutputs"
>

const execFileAsync = promisify(execFile)

const externalPackages: Rolldown.Plugin = {
  name: "external-packages",
  resolveId(source) {
    if (/^[./]|^node:|^\0/.test(source)) return
    return { id: import.meta.resolve(source), external: true }
  },
}

const createTempProject = () => tempDir("vitehub-provider-output-finalizer-")
const openCatalog = () => openProviderCatalog("vitehub-provider-output-finalizer-")

describe("Provider Output finalizer", () => {
  it("shares one build generation across contributors in a Vite environment", async () => {
    const { catalog, contribute } = await openCatalog()
    const first = createProviderDeploymentOutputGenerationState()
    const second = createProviderDeploymentOutputGenerationState()
    const environment = {}
    const write = vi.fn(async () => undefined)
    first.capture({ environment }, catalog)
    second.capture({ environment }, catalog)
    contribute("agent", write, first.get({ environment }))

    await second.reset({ environment }, catalog, new Error("build failed"))
    await finalizeProviderDeploymentOutputs(catalog)

    expect(write).not.toHaveBeenCalled()
  })

  it("keeps every owner pending until a deferred contribution is ready", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const generations = createProviderDeploymentOutputGenerationState()
    const context = { environment: {} }
    const writes: string[] = []
    generations.capture(context, catalog)
    contribute("browser", async () => { writes.push("browser") }, generations.get(context))
    generations.defer(context, catalog, {
      owner: "workspace",
      rootDir,
      write: async () => { writes.push("workspace") },
    })

    await finalizeProviderDeploymentOutputs(catalog)
    expect(writes).toEqual([])

    generations.ready(context)
    await finalizeProviderDeploymentOutputs(catalog)
    expect(writes).toEqual(["browser", "workspace"])
  })

  it("shares one build generation across plain Vite plugin contexts", async () => {
    const { catalog, contribute } = await openCatalog()
    const first = createProviderDeploymentOutputGenerationState()
    const second = createProviderDeploymentOutputGenerationState()
    const firstContext = {}
    const secondContext = {}
    const write = vi.fn(async () => undefined)
    first.capture(firstContext, catalog)
    await Promise.resolve()
    second.capture(secondContext, catalog)
    contribute("blob", write, first.get(firstContext))

    await second.reset(secondContext, catalog, new Error("peer build failed"))
    await finalizeProviderDeploymentOutputs(catalog)

    expect(write).not.toHaveBeenCalled()
  })

  it("shares one build generation across independently loaded Internal copies", async () => {
    const independentModule = await import("../src/build/deployment-output.ts?independent-provider-output-copy")
    const { catalog, contribute } = await openCatalog()
    const first = createProviderDeploymentOutputGenerationState()
    const second = independentModule.createProviderDeploymentOutputGenerationState()
    const environment = {}
    const write = vi.fn(async () => undefined)
    first.capture({ environment }, catalog)
    second.capture({ environment }, catalog)
    contribute("agent", write, first.get({ environment }))

    await second.reset({ environment }, catalog, new Error("peer build failed"))
    await finalizeProviderDeploymentOutputs(catalog)

    expect(write).not.toHaveBeenCalled()
  })

  it("shares active finalization and reset coordination across independently loaded Internal copies", async () => {
    const independentModule = await import("../src/build/deployment-output.ts?independent-provider-output-finalization-copy")
    const { catalog, contribute } = await openCatalog()
    let activeSignal: AbortSignal | undefined
    const gate = createGate()
    contribute("agent", async ({ signal }) => {
      activeSignal = signal
      await gate.pause()
      signal.throwIfAborted()
    })

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = independentModule.resetProviderDeploymentOutputs(catalog)
    expect(activeSignal?.aborted).toBe(true)
    gate.release()

    await reset
    await expect(finalization).rejects.toThrow("Provider Output finalization reset")
  })

  it("keeps build generations local to each Vite environment", async () => {
    const { catalog, contribute } = await openCatalog()
    const generations = createProviderDeploymentOutputGenerationState()
    const environmentA = {}
    const environmentB = {}
    const writes: string[] = []
    generations.capture({ environment: environmentA }, catalog)
    generations.capture({ environment: environmentB }, catalog)
    contribute("agent", async () => { writes.push("A") }, generations.get({ environment: environmentA }))
    await generations.reset({ environment: environmentA }, catalog, new Error("build A failed"))
    contribute("agent", async () => { writes.push("stale A") }, generations.get({ environment: environmentA }))
    contribute("blob", async () => { writes.push("B") }, generations.get({ environment: environmentB }))
    await finalizeProviderDeploymentOutputs(catalog)

    expect(writes).toEqual(["B"])
  })

  it("invalidates every generation when Vite repeats one failure", async () => {
    const { catalog, contribute } = await openCatalog()
    const failure = new Error("render failed")
    const first = captureProviderDeploymentOutputGeneration(catalog)
    const second = captureProviderDeploymentOutputGeneration(catalog)
    const writes: string[] = []

    await resetProviderDeploymentOutputs(catalog, failure, first)
    await resetProviderDeploymentOutputs(catalog, failure, second)
    contribute("agent", async () => { writes.push("first") }, first)
    contribute("blob", async () => { writes.push("second") }, second)
    await finalizeProviderDeploymentOutputs(catalog)

    expect(writes).toEqual([])
  })

  it("preserves an older owner contribution when its replacement resets", async () => {
    const { catalog, contribute } = await openCatalog()
    const first = captureProviderDeploymentOutputGeneration(catalog)
    const second = captureProviderDeploymentOutputGeneration(catalog)
    const writes: string[] = []
    contribute("agent", async () => { writes.push("first") }, first)
    contribute("agent", async () => { writes.push("second") }, second)

    await resetProviderDeploymentOutputs(catalog, new Error("replacement failed"), second)
    await finalizeProviderDeploymentOutputs(catalog)

    expect(writes).toEqual(["first"])
  })

  it("does not abort another generation's active finalization", async () => {
    const { catalog, contribute } = await openCatalog()
    const failed = captureProviderDeploymentOutputGeneration(catalog)
    const active = captureProviderDeploymentOutputGeneration(catalog)
    let activeSignal: AbortSignal | undefined
    const gate = createGate()
    contribute("blob", async ({ signal }) => {
      activeSignal = signal
      await gate.pause()
    }, active)

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    await resetProviderDeploymentOutputs(catalog, new Error("other environment failed"), failed)

    expect(activeSignal?.aborted).toBe(false)
    gate.release()
    await finalization
  })

  it("requeues valid generations when a peer resets active finalization", async () => {
    const { catalog, contribute } = await openCatalog()
    const failed = captureProviderDeploymentOutputGeneration(catalog)
    const valid = captureProviderDeploymentOutputGeneration(catalog)
    const validWrite = vi.fn(async () => undefined)
    const gate = createGate()
    contribute("agent", gate.pause, failed)
    contribute("blob", validWrite, valid)

    const failedFinalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = resetProviderDeploymentOutputs(catalog, new Error("agent failed"), failed)
    gate.release()
    await reset
    await expect(failedFinalization).rejects.toThrow("Provider Output finalization reset")
    await finalizeProviderDeploymentOutputs(catalog)

    expect(validWrite).toHaveBeenCalledOnce()
  })

  it("settles contributions in stable owner order and replaces duplicates", async () => {
    const { catalog, contribute } = await openCatalog()
    const writes: string[] = []
    const record = (owner: "agent" | "blob" | "browser" | "database" | "kv" | "workspace", value = owner) => {
      contribute(owner, async () => { writes.push(value) })
    }

    record("blob", "stale")
    record("agent")
    record("database")
    record("blob", "current")
    record("browser")
    record("kv", "stale-kv")
    record("kv", "current-kv")
    record("workspace")
    await finalizeProviderDeploymentOutputs(catalog)

    expect(writes).toEqual(["agent", "database", "current", "browser", "current-kv", "workspace"])
  })

  it("clears settled contributions between repeat builds", async () => {
    const { catalog, contribute } = await openCatalog()
    const write = vi.fn(async () => undefined)

    contribute("blob", write)
    await finalizeProviderDeploymentOutputs(catalog)
    await finalizeProviderDeploymentOutputs(catalog)
    contribute("blob", write)
    await finalizeProviderDeploymentOutputs(catalog)

    expect(write).toHaveBeenCalledTimes(2)
  })

  it("discards a staged contribution rejected after its generation resets", async () => {
    const { catalog, stage } = await openCatalog()
    const generation = captureProviderDeploymentOutputGeneration(catalog)!
    const discard = vi.fn(async () => undefined)
    await resetProviderDeploymentOutputs(catalog, new Error("build failed"), generation)

    stage({ discard, owner: "blob", write: async () => undefined }, generation)
    await finalizeProviderDeploymentOutputs(catalog)

    expect(discard).toHaveBeenCalledOnce()
  })

  it("retires successful generations from catalog-wide resets", async () => {
    const { catalog, contribute } = await openCatalog()
    const generation = captureProviderDeploymentOutputGeneration(catalog)!
    contribute("blob", async () => undefined, generation)

    await finalizeProviderDeploymentOutputs(catalog)
    await resetProviderDeploymentOutputs(catalog)

    expect(generation.valid).toBe(true)
  })

  it("does not restore a fallback after the selected output commits", async () => {
    const { catalog, contribute } = await openCatalog()
    const olderGeneration = captureProviderDeploymentOutputGeneration(catalog)!
    const newerGeneration = captureProviderDeploymentOutputGeneration(catalog)!
    contribute("blob", async () => undefined, olderGeneration)
    contribute("blob", async () => undefined, newerGeneration)
    const selected = catalog.takeDeploymentContributions()
    await catalog.prepareDeploymentContributions(selected)
    catalog.commitDeploymentContributions(selected)

    catalog.resetDeploymentContributions(newerGeneration)
    await catalog.completeDeploymentContributions(selected)

    expect(catalog.takeDeploymentContributions()).toEqual([])
  })

  it("rolls back earlier owners when a later owner fails", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const customOutputRoot = join(rootDir, "custom-cloudflare")
    const files = [
      join(outputRoot, "index.js"),
      join(customOutputRoot, "owner.js"),
      join(rootDir, ".vitehub/agent/netlify-function.mjs"),
      join(rootDir, ".vitehub/agent/schedule-registry.js"),
      join(rootDir, ".vitehub/blob/cloudflare-output.json"),
      join(rootDir, ".vitehub/queue/registry.mjs"),
      join(rootDir, ".vitehub/schedule/registry.mjs"),
      join(rootDir, ".vitehub/schedule/deno-cron.mjs"),
    ]
    await Promise.all(files.map(file => writeText(file, "previous\n")))
    contribute("agent", async ({ write }) => {
      await writeFile(files[0]!, "replacement\n")
      await write({
        clientOutDir: "dist/client",
        cloudflare: {
          files: { "owner.js": "replacement\n" },
          outputRoot: customOutputRoot,
          wranglerConfig: {},
        },
        rootDir,
      })
      await Promise.all(files.slice(2).map(file => writeFile(file, "replacement\n")))
    })
    contribute("database", async () => { throw new Error("database failed") })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("database failed")
    for (const file of files) await expect(readFile(file, "utf8")).resolves.toBe("previous\n")
  })

  it.each([
    ["malformed JSON", "not-json\n"],
    ["an object", '{"binding":"SETTINGS"}\n'],
    ["an array with an object", '["SETTINGS",{"binding":"OTHER"}]\n'],
    ["an array with a non-string primitive", '["SETTINGS",42]\n'],
  ])("removes the Cloudflare backup when persisted ownership contains %s", async (_description, persistedOwnership) => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const ownershipFile = ".vitehub-kv-bindings.json"
    await writeFiles(outputRoot, {
      "wrangler.json": '{"name":"app"}\n',
      [ownershipFile]: persistedOwnership,
    })
    contribute("kv", async ({ write }) => await write({
      clientOutDir: "dist/client",
      cloudflare: {
        wranglerConfigOwnership: {
          arrays: { kv_namespaces: { key: "binding", values: [] } },
        },
        wranglerConfigOwnershipFiles: { kv_namespaces: ownershipFile },
      },
      rootDir,
    }))

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow()

    await expect(readFile(join(outputRoot, "wrangler.json"), "utf8")).resolves.toBe('{"name":"app"}\n')
    await expect(readFile(join(outputRoot, ownershipFile), "utf8")).resolves.toBe(persistedOwnership)
    expect(existsSync(`${outputRoot}.previous`)).toBe(false)
  })

  it.runIf(process.platform !== "win32")("does not snapshot provider output when required persisted ownership is absent", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const vercelOutputRoot = createDefaultVercelOutputRoot(rootDir)
    const unsupportedEntries = [
      join(outputRoot, "unsupported-pipe"),
      join(vercelOutputRoot, "unsupported-pipe"),
    ]
    await Promise.all([writeText(join(outputRoot, "wrangler.json"), '{"name":"app"}\n'), mkdir(vercelOutputRoot, { recursive: true })])
    await Promise.all(unsupportedEntries.map(path => execFileAsync("mkfifo", [path])))
    contribute("kv", async ({ write }) => await write({
      cleanup: {
        cloudflare: {
          requirePersistedOwnership: true,
          wranglerConfigOwnership: {
            arrays: { kv_namespaces: { key: "binding", values: [] } },
          },
          wranglerConfigOwnershipFiles: { kv_namespaces: ".vitehub-kv-bindings.json" },
        },
      },
      clientOutDir: "dist/client",
      rootDir,
    }))

    await expect(finalizeProviderDeploymentOutputs(catalog)).resolves.toBeUndefined()

    await expect(readFile(join(outputRoot, "wrangler.json"), "utf8")).resolves.toBe('{"name":"app"}\n')
    for (const unsupportedEntry of unsupportedEntries) expect(existsSync(unsupportedEntry)).toBe(true)
  })

  it.runIf(process.platform !== "win32")("removes a partial Cloudflare backup when backup creation fails", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const unsupportedEntry = join(outputRoot, "unsupported-pipe")
    await writeText(join(outputRoot, "wrangler.json"), '{"name":"app"}\n')
    await execFileAsync("mkfifo", [unsupportedEntry])
    contribute("kv", async ({ write }) => await write({
      clientOutDir: "dist/client",
      cloudflare: { wranglerConfig: { name: "replacement" } },
      rootDir,
    }))

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow()

    await expect(readFile(join(outputRoot, "wrangler.json"), "utf8")).resolves.toBe('{"name":"app"}\n')
    expect(existsSync(unsupportedEntry)).toBe(true)
    expect(existsSync(`${outputRoot}.previous`)).toBe(false)
  })

  it.runIf(process.platform !== "win32")("removes the output backup when static backup creation fails", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const staticOutputDir = join(rootDir, ".vitehub/output/static")
    const unsupportedEntry = join(staticOutputDir, "unsupported-pipe")
    const bundleEntry = join(rootDir, "worker.ts")
    await Promise.all([
      writeText(join(outputRoot, "wrangler.json"), '{"name":"app"}\n'),
      writeFiles(rootDir, { "dist/client/index.html": "client\n", "worker.ts": "export default {}\n" }),
      mkdir(staticOutputDir, { recursive: true }),
    ])
    await execFileAsync("mkfifo", [unsupportedEntry])
    contribute("kv", async ({ write }) => await write({
      bundleEntry,
      clientOutDir: "dist/client",
      cloudflare: { staticOutputDir, wranglerConfig: { name: "replacement" } },
      rootDir,
    }))

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow()

    await expect(readFile(join(outputRoot, "wrangler.json"), "utf8")).resolves.toBe('{"name":"app"}\n')
    expect(existsSync(unsupportedEntry)).toBe(true)
    expect((await readdir(rootDir)).some(entry => entry.startsWith(".vitehub-cloudflare-output-"))).toBe(false)
  })

  it("restores Vercel output after a later owner removes its parent directory", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const vercelRoot = join(rootDir, ".vercel", "output")
    const outputFile = await writeText(join(vercelRoot, "config.json"), "previous\n")
    contribute("agent", async () => await writeFile(outputFile, "replacement\n"))
    contribute("schedule", async () => await rm(dirname(vercelRoot), { recursive: true }))
    contribute("workflow", async () => { throw new Error("workflow failed") })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("workflow failed")
    await expect(readFile(outputFile, "utf8")).resolves.toBe("previous\n")
  })

  it("restores Schedule ownership when a later owner fails", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const ownershipFile = await writeText(join(rootDir, ".vitehub/schedule/cloudflare-output.json"), "previous\n")
    contribute("schedule", async () => await writeFile(ownershipFile, "replacement\n"))
    contribute("workflow", async () => { throw new Error("workflow failed") })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("workflow failed")
    await expect(readFile(ownershipFile, "utf8")).resolves.toBe("previous\n")
  })

  it("does not roll back client output written by a newer build", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const clientOutput = await writeText(join(rootDir, "dist/client/index.html"), "older build\n")
    contribute("agent", async ({ write }) => {
      await write({ clientOutDir: "dist/client", rootDir })
      await writeFile(clientOutput, "newer build\n")
      throw new Error("older output failed")
    })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("older output failed")
    await expect(readFile(clientOutput, "utf8")).resolves.toBe("newer build\n")
  })

  it("discards superseded contribution artifacts after completion", async () => {
    const { catalog, stage } = await openCatalog()
    const olderDiscard = vi.fn(async () => undefined)
    const newerDiscard = vi.fn(async () => undefined)
    const olderWrite = vi.fn(async () => undefined)
    const newerWrite = vi.fn(async () => undefined)
    stage({ discard: olderDiscard, owner: "blob", write: olderWrite }, captureProviderDeploymentOutputGeneration(catalog))
    stage({ discard: newerDiscard, owner: "blob", write: newerWrite }, captureProviderDeploymentOutputGeneration(catalog))

    await finalizeProviderDeploymentOutputs(catalog)

    expect(olderWrite).not.toHaveBeenCalled()
    expect(newerWrite).toHaveBeenCalledOnce()
    expect(olderDiscard).toHaveBeenCalledOnce()
    expect(newerDiscard).toHaveBeenCalledOnce()
  })

  it("preserves fallback artifacts when the selected generation resets during cleanup", async () => {
    const { catalog, stage } = await openCatalog()
    const olderDiscard = vi.fn(async () => undefined)
    const olderWrite = vi.fn(async () => undefined)
    const cleanup = createGate()
    const olderGeneration = captureProviderDeploymentOutputGeneration(catalog)
    const newerGeneration = captureProviderDeploymentOutputGeneration(catalog)
    stage({ discard: olderDiscard, owner: "blob", write: olderWrite }, olderGeneration)
    stage({ discard: cleanup.pause, owner: "blob", write: async () => undefined }, newerGeneration)

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await cleanup.started
    const reset = resetProviderDeploymentOutputs(catalog, undefined, newerGeneration)
    cleanup.release()

    await reset
    await expect(finalization).rejects.toThrow("Provider Output finalization reset")
    expect(olderDiscard).not.toHaveBeenCalled()
    await finalizeProviderDeploymentOutputs(catalog)
    expect(olderWrite).toHaveBeenCalledOnce()
    expect(olderDiscard).toHaveBeenCalledOnce()
  })

  it("discards fallback artifacts invalidated while their replacement is active", async () => {
    const { catalog, contribute, stage } = await openCatalog()
    const olderGeneration = captureProviderDeploymentOutputGeneration(catalog)
    const newerGeneration = captureProviderDeploymentOutputGeneration(catalog)
    const olderDiscard = vi.fn(async () => undefined)
    const newer = createGate()
    stage({ discard: olderDiscard, owner: "blob", write: async () => undefined }, olderGeneration)
    contribute("blob", newer.pause, newerGeneration)

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await newer.started
    await resetProviderDeploymentOutputs(catalog, new Error("older build failed"), olderGeneration)
    newer.release()
    await finalization

    expect(olderDiscard).toHaveBeenCalledOnce()
  })

  it("discards pending staged artifacts when their generation resets", async () => {
    const { catalog, stage } = await openCatalog()
    const generation = captureProviderDeploymentOutputGeneration(catalog)
    const discard = vi.fn(async () => undefined)
    stage({ discard, owner: "blob", write: async () => undefined }, generation)

    await resetProviderDeploymentOutputs(catalog, new Error("build failed"), generation)

    expect(discard).toHaveBeenCalledOnce()
  })

  it("rolls back completed roots when a peer root fails", async () => {
    const catalog = createProviderOutputCatalog()
    const firstRoot = await createTempProject()
    const secondRoot = await createTempProject()
    const firstOutput = createDefaultCloudflareOutputRoot(firstRoot)
    const secondOutput = createDefaultCloudflareOutputRoot(secondRoot)
    await Promise.all([
      writeText(join(firstOutput, "index.js"), "first previous\n"),
      writeText(join(secondOutput, "index.js"), "second previous\n"),
    ])
    const firstDone = Promise.withResolvers<void>()
    contributeProviderDeploymentOutput(catalog, {
      owner: "agent",
      rootDir: firstRoot,
      write: async ({ write }) => {
        await write({
          clientOutDir: "dist/client",
          cloudflare: { files: { "index.js": "first replacement\n" }, outputRoot: firstOutput, wranglerConfig: {} },
          rootDir: firstRoot,
        })
        firstDone.resolve()
      },
    })
    contributeProviderDeploymentOutput(catalog, {
      owner: "blob",
      rootDir: secondRoot,
      write: async ({ write }) => {
        await firstDone.promise
        await write({
          clientOutDir: "dist/client",
          cloudflare: { files: { "index.js": "second replacement\n" }, outputRoot: secondOutput, wranglerConfig: {} },
          rootDir: secondRoot,
        })
        throw new Error("second root failed")
      },
    })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("second root failed")
    await expect(readFile(join(firstOutput, "index.js"), "utf8")).resolves.toBe("first previous\n")
    await expect(readFile(join(secondOutput, "index.js"), "utf8")).resolves.toBe("second previous\n")
  })

  it("rolls back KV output at the default Cloudflare root when a peer root fails", async () => {
    const catalog = createProviderOutputCatalog()
    const kvRoot = await createTempProject()
    const failingRoot = await createTempProject()
    const kvOutput = createDefaultCloudflareOutputRoot(kvRoot)
    await writeText(join(kvOutput, "wrangler.json"), '{"name":"previous"}\n')
    const kvDone = Promise.withResolvers<void>()
    contributeProviderDeploymentOutput(catalog, {
      owner: "kv",
      rootDir: kvRoot,
      write: async ({ write }) => {
        await write({
          clientOutDir: "dist/client",
          cloudflare: { wranglerConfig: { name: "replacement" } },
          rootDir: kvRoot,
        })
        kvDone.resolve()
      },
    })
    contributeProviderDeploymentOutput(catalog, {
      owner: "blob",
      rootDir: failingRoot,
      write: async () => {
        await kvDone.promise
        throw new Error("peer root failed")
      },
    })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("peer root failed")

    await expect(readFile(join(kvOutput, "wrangler.json"), "utf8")).resolves.toBe('{"name":"previous"}\n')
  })

  it("preserves newer generated inputs when rolling back output ownership", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const generatedInput = await writeText(join(rootDir, ".vitehub/blob/runtime.mjs"), "old input\n")
    contribute("agent", async () => {
      await writeFile(generatedInput, "new input\n")
      throw new Error("output failed")
    })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("output failed")
    await expect(readFile(generatedInput, "utf8")).resolves.toBe("new input\n")
  })

  it("coalesces a custom parent output root with default child snapshots", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = join(rootDir, "dist")
    const clientOutput = join(outputRoot, "client", "index.html")
    const previousFile = join(outputRoot, "existing.txt")
    await writeFiles(outputRoot, { "client/index.html": "older client\n", "existing.txt": "previous\n" })
    contribute("agent", async ({ write }) => {
      await write({
        clientOutDir: join(outputRoot, "client"),
        cloudflare: { files: { "index.js": "replacement\n" }, outputRoot, wranglerConfig: {} },
        rootDir,
      })
      await writeFile(clientOutput, "newer client\n")
      throw new Error("output failed")
    })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("output failed")
    await expect(readFile(previousFile, "utf8")).resolves.toBe("previous\n")
    await expect(readFile(clientOutput, "utf8")).resolves.toBe("newer client\n")
    expect(existsSync(join(outputRoot, "index.js"))).toBe(false)
  })

  it("does not enter finalization when a root snapshot fails", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(dirname(outputRoot), { recursive: true })
    const socket = createServer()
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject)
      socket.listen(outputRoot, resolve)
    })
    onTestFinished(async () => await new Promise<void>(resolve => socket.close(() => resolve())))
    const write = vi.fn(async () => undefined)
    contribute("agent", write)

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow()
    expect(write).not.toHaveBeenCalled()
    expect(existsSync(outputRoot)).toBe(true)
  })

  it("restores snapshots across filesystems", async () => {
    const memoryRoot = "/dev/shm"
    if (!existsSync(memoryRoot)) return
    const [temporaryFilesystem, memoryFilesystem] = await Promise.all([stat(tmpdir()), stat(memoryRoot)])
    if (temporaryFilesystem.dev === memoryFilesystem.dev) return
    const catalog = createProviderOutputCatalog()
    const rootDir = await tempDir("vitehub-provider-output-finalizer-", memoryRoot)
    const outputFile = await writeText(join(createDefaultCloudflareOutputRoot(rootDir), "index.js"), "previous\n")
    contributeProviderDeploymentOutput(catalog, {
      owner: "agent",
      rootDir,
      write: async () => await writeFile(outputFile, "replacement\n"),
    })
    contributeProviderDeploymentOutput(catalog, {
      owner: "database",
      rootDir,
      write: async () => { throw new Error("database failed") },
    })

    await expect(finalizeProviderDeploymentOutputs(catalog)).rejects.toThrow("database failed")
    await expect(readFile(outputFile, "utf8")).resolves.toBe("previous\n")
  })

  it("drains contributions registered during active finalization", async () => {
    const { catalog, contribute } = await openCatalog()
    const writes: string[] = []
    const gate = createGate()
    contribute("agent", async () => {
      writes.push("agent")
      await gate.pause()
    })

    const firstFinalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    expect(writes).toEqual(["agent"])
    contribute("blob", async () => { writes.push("blob") })
    const overlappingFinalization = finalizeProviderDeploymentOutputs(catalog)
    gate.release()
    await Promise.all([firstFinalization, overlappingFinalization])

    expect(writes).toEqual(["agent", "blob"])
  })

  it("drains contributions registered while an active finalizer settles", async () => {
    const { catalog, contribute } = await openCatalog()
    const writes: string[] = []
    let takeCount = 0
    const take = catalog.takeDeploymentContributions.bind(catalog)
    catalog.takeDeploymentContributions = () => {
      const contributions = take()
      if (++takeCount === 2) queueMicrotask(() => contribute("blob", async () => { writes.push("blob") }))
      return contributions
    }
    contribute("agent", async () => { writes.push("agent") })

    const first = finalizeProviderDeploymentOutputs(catalog)
    const overlapping = finalizeProviderDeploymentOutputs(catalog)
    await Promise.all([first, overlapping])

    expect(writes).toEqual(["agent", "blob"])
  })

  it("isolates concurrent roots", async () => {
    const first = await openCatalog()
    const second = await openCatalog()
    const started: string[] = []
    const releases: Array<() => void> = []
    const block = (name: string) => async () => {
      started.push(name)
      await new Promise<void>(resolve => releases.push(resolve))
    }
    first.contribute("blob", block("first"))
    second.contribute("blob", block("second"))

    const finalizations = Promise.all([
      finalizeProviderDeploymentOutputs(first.catalog),
      finalizeProviderDeploymentOutputs(second.catalog),
    ])
    await vi.waitFor(() => expect(new Set(started)).toEqual(new Set(["first", "second"])))
    releases.splice(0).forEach(release => release())
    await finalizations
  })

  it("serializes concurrent finalizers for the same root", async () => {
    const first = createProviderOutputCatalog()
    const second = createProviderOutputCatalog()
    const rootDir = await createTempProject()
    const started: string[] = []
    const gate = createGate()
    contributeProviderDeploymentOutput(first, {
      owner: "blob",
      rootDir,
      write: async () => {
        started.push("first")
        await gate.pause()
      },
    })
    contributeProviderDeploymentOutput(second, { owner: "blob", rootDir, write: async () => { started.push("second") } })

    const firstFinalization = finalizeProviderDeploymentOutputs(first)
    const secondFinalization = finalizeProviderDeploymentOutputs(second)
    await gate.started
    expect(started).toEqual(["first"])
    gate.release()
    await Promise.all([firstFinalization, secondFinalization])

    expect(started).toEqual(["first", "second"])
  })

  it("shares root locks across separately bundled providers", async () => {
    const rootDir = await createTempProject()
    const deploymentOutput = join(import.meta.dirname, "../src/build/deployment-output.ts")
    const browserEntry = join(rootDir, "browser-provider.mjs")
    const browserBundle = join(rootDir, "browser-provider-bundle.mjs")
    const kvEntry = join(rootDir, "kv-provider.mjs")
    const kvBundle = join(rootDir, "kv-provider-bundle.mjs")
    const entry = `export { contributeProviderDeploymentOutput, createProviderOutputCatalog, finalizeProviderDeploymentOutputs } from ${JSON.stringify(deploymentOutput)}\n`
    await writeFiles(rootDir, { "browser-provider.mjs": entry, "kv-provider.mjs": entry })
    await Promise.all([
      bundleEsmEntry(browserEntry, browserBundle, { format: "esm", platform: "node", plugins: [externalPackages] }),
      bundleEsmEntry(kvEntry, kvBundle, { format: "esm", platform: "node", plugins: [externalPackages] }),
    ])

    const browserProvider: BundledProviderOutput = await import(pathToFileURL(browserBundle).href)
    const kvProvider: BundledProviderOutput = await import(pathToFileURL(kvBundle).href)
    const browserCatalog = browserProvider.createProviderOutputCatalog()
    const kvCatalog = kvProvider.createProviderOutputCatalog()
    const started: string[] = []
    const gate = createGate()
    browserProvider.contributeProviderDeploymentOutput(browserCatalog, {
      owner: "browser",
      rootDir,
      write: async () => {
        started.push("browser")
        await gate.pause()
      },
    })
    kvProvider.contributeProviderDeploymentOutput(kvCatalog, {
      owner: "kv",
      rootDir,
      write: async () => { started.push("kv") },
    })

    const browserFinalization = browserProvider.finalizeProviderDeploymentOutputs(browserCatalog)
    await gate.started
    const kvFinalization = kvProvider.finalizeProviderDeploymentOutputs(kvCatalog)
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(started).toEqual(["browser"])
    gate.release()
    await Promise.all([browserFinalization, kvFinalization])

    expect(started).toEqual(["browser", "kv"])
  })

  it("serializes the same root across independently loaded Internal copies", async () => {
    const independentModule = await import("../src/build/deployment-output.ts?independent-provider-output-lock-copy")
    const first = createProviderOutputCatalog()
    const second = createProviderOutputCatalog()
    const rootDir = await createTempProject()
    const started: string[] = []
    const gate = createGate()
    contributeProviderDeploymentOutput(first, {
      owner: "blob",
      rootDir,
      write: async () => {
        started.push("first")
        await gate.pause()
      },
    })
    contributeProviderDeploymentOutput(second, { owner: "blob", rootDir, write: async () => { started.push("second") } })

    const firstFinalization = finalizeProviderDeploymentOutputs(first)
    const secondFinalization = independentModule.finalizeProviderDeploymentOutputs(second)
    await gate.started
    expect(started).toEqual(["first"])
    gate.release()
    await Promise.all([firstFinalization, secondFinalization])

    expect(started).toEqual(["first", "second"])
  })

  it("releases state and the root lock after a writer error", async () => {
    const failed = createProviderOutputCatalog()
    const recovered = createProviderOutputCatalog()
    const rootDir = await createTempProject()
    const afterFailure = vi.fn(async () => undefined)
    contributeProviderDeploymentOutput(failed, { owner: "agent", rootDir, write: async () => { throw new Error("writer failed") } })
    contributeProviderDeploymentOutput(failed, { owner: "blob", rootDir, write: afterFailure })

    await expect(finalizeProviderDeploymentOutputs(failed)).rejects.toThrow("writer failed")
    expect(afterFailure).not.toHaveBeenCalled()

    const recoveredWrite = vi.fn(async () => undefined)
    contributeProviderDeploymentOutput(recovered, { owner: "blob", rootDir, write: recoveredWrite })
    await finalizeProviderDeploymentOutputs(recovered)
    expect(recoveredWrite).toHaveBeenCalledOnce()
  })

  it("clears pending work when finalization is aborted", async () => {
    const { catalog, contribute } = await openCatalog()
    const controller = new AbortController()
    const write = vi.fn(async () => undefined)
    contribute("blob", write)
    controller.abort(new Error("build aborted"))

    await expect(finalizeProviderDeploymentOutputs(catalog, { signal: controller.signal })).rejects.toThrow("build aborted")
    expect(write).not.toHaveBeenCalled()
    await finalizeProviderDeploymentOutputs(catalog)
    expect(write).not.toHaveBeenCalled()
  })

  it("clears deferred work when finalization is aborted", async () => {
    const { catalog, stage } = await openCatalog()
    const controller = new AbortController()
    const write = vi.fn(async () => undefined)
    const discard = vi.fn(async () => undefined)
    stage({ owner: "workspace", ready: () => false, write, discard })
    controller.abort(new Error("build aborted"))

    await expect(finalizeProviderDeploymentOutputs(catalog, { signal: controller.signal })).rejects.toThrow("build aborted")
    expect(write).not.toHaveBeenCalled()
    expect(discard).toHaveBeenCalledOnce()
    await finalizeProviderDeploymentOutputs(catalog)
    expect(write).not.toHaveBeenCalled()
  })

  it("aborts and settles active finalization when reset", async () => {
    const { catalog, contribute } = await openCatalog()
    let activeSignal: AbortSignal | undefined
    const gate = createGate()
    const laterWrite = vi.fn(async () => undefined)
    contribute("agent", async ({ signal }) => {
      activeSignal = signal
      await gate.pause()
    })
    contribute("blob", laterWrite)

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = resetProviderDeploymentOutputs(catalog)
    expect(activeSignal?.aborted).toBe(true)
    gate.release()
    await reset
    await expect(finalization).rejects.toThrow("Provider Output finalization reset")
    expect(laterWrite).not.toHaveBeenCalled()
  })

  it("rolls back root output when reset interrupts contribution cleanup", async () => {
    const { catalog, rootDir, stage } = await openCatalog()
    const outputFile = await writeText(join(createDefaultCloudflareOutputRoot(rootDir), "index.js"), "previous\n")
    const cleanup = createGate()
    stage({
      discard: cleanup.pause,
      owner: "agent",
      write: async () => await writeFile(outputFile, "replacement\n"),
    })

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await cleanup.started
    const reset = resetProviderDeploymentOutputs(catalog)
    cleanup.release()

    await reset
    await expect(finalization).rejects.toThrow("Provider Output finalization reset")
    await expect(readFile(outputFile, "utf8")).resolves.toBe("previous\n")
  })

  it("finalizes newer contributions registered while reset unwinds", async () => {
    const { catalog, contribute } = await openCatalog()
    const gate = createGate()
    contribute("agent", gate.pause)

    const failedFinalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = resetProviderDeploymentOutputs(catalog)
    const newerWrite = vi.fn(async () => undefined)
    contribute("blob", newerWrite)
    const repeatedReset = resetProviderDeploymentOutputs(catalog)
    const newerFinalization = finalizeProviderDeploymentOutputs(catalog)
    gate.release()

    await Promise.all([reset, repeatedReset])
    await expect(failedFinalization).rejects.toThrow("Provider Output finalization reset")
    await newerFinalization
    expect(newerWrite).toHaveBeenCalledOnce()
  })

  it("preserves newer contributions from a reset repeated after teardown", async () => {
    const { catalog, contribute } = await openCatalog()
    const failedBuild = new Error("build failed")
    const gate = createGate()
    contribute("agent", gate.pause)

    const failedFinalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = resetProviderDeploymentOutputs(catalog, failedBuild)
    gate.release()
    await reset
    await expect(failedFinalization).rejects.toThrow("Provider Output finalization reset")

    const newerWrite = vi.fn(async () => undefined)
    contribute("blob", newerWrite)
    await resetProviderDeploymentOutputs(catalog, failedBuild)
    await finalizeProviderDeploymentOutputs(catalog)
    expect(newerWrite).toHaveBeenCalledOnce()
  })

  it("rejects a contribution prepared before a build reset", async () => {
    const { catalog, contribute } = await openCatalog()
    const generation = captureProviderDeploymentOutputGeneration(catalog)
    const staleWrite = vi.fn(async () => undefined)

    await resetProviderDeploymentOutputs(catalog, new Error("build failed"))
    contribute("blob", staleWrite, generation)
    await finalizeProviderDeploymentOutputs(catalog)

    expect(staleWrite).not.toHaveBeenCalled()
  })

  it("deduplicates an old failure without shielding a newer failure", async () => {
    const { catalog, contribute } = await openCatalog()
    const oldFailure = new Error("old build failed")
    const oldGate = createGate()
    contribute("agent", oldGate.pause)

    const oldFinalization = finalizeProviderDeploymentOutputs(catalog)
    await oldGate.started
    const oldReset = resetProviderDeploymentOutputs(catalog, oldFailure)
    oldGate.release()
    await oldReset
    await expect(oldFinalization).rejects.toThrow("Provider Output finalization reset")

    let activeSignal: AbortSignal | undefined
    const newGate = createGate()
    contribute("blob", async ({ signal }) => {
      activeSignal = signal
      await newGate.pause()
    })
    const newFinalization = finalizeProviderDeploymentOutputs(catalog)
    await newGate.started

    await resetProviderDeploymentOutputs(catalog, oldFailure)
    expect(activeSignal?.aborted).toBe(false)

    const newReset = resetProviderDeploymentOutputs(catalog, new Error("new build failed"))
    expect(activeSignal?.aborted).toBe(true)
    newGate.release()
    await newReset
    await expect(newFinalization).rejects.toThrow("Provider Output finalization reset")
  })

  it("deduplicates an old failure after a successful replacement", async () => {
    const { catalog, contribute } = await openCatalog()
    const oldFailure = new Error("old build failed")
    await resetProviderDeploymentOutputs(catalog, oldFailure)
    const replacementWrite = vi.fn(async () => undefined)
    contribute("agent", replacementWrite)
    await finalizeProviderDeploymentOutputs(catalog)
    const laterWrite = vi.fn(async () => undefined)
    contribute("blob", laterWrite)

    await resetProviderDeploymentOutputs(catalog, oldFailure)
    await finalizeProviderDeploymentOutputs(catalog)

    expect(replacementWrite).toHaveBeenCalledOnce()
    expect(laterWrite).toHaveBeenCalledOnce()
  })

  it("clears the next build's contributions when it fails after reset teardown", async () => {
    const { catalog, contribute } = await openCatalog()
    const failedBuild = new Error("first build failed")
    const gate = createGate()
    contribute("agent", gate.pause)

    const failedFinalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = resetProviderDeploymentOutputs(catalog, failedBuild)
    gate.release()
    await reset
    await expect(failedFinalization).rejects.toThrow("Provider Output finalization reset")

    const staleWrite = vi.fn(async () => undefined)
    contribute("blob", staleWrite)
    await resetProviderDeploymentOutputs(catalog, new Error("next build failed"))
    await finalizeProviderDeploymentOutputs(catalog)
    expect(staleWrite).not.toHaveBeenCalled()
  })

  it("joins every reset waiter to the same replacement finalization", async () => {
    const { catalog, contribute } = await openCatalog()
    const gate = createGate()
    contribute("agent", gate.pause)

    const failedFinalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = resetProviderDeploymentOutputs(catalog)
    const newerWrite = vi.fn(async () => undefined)
    contribute("blob", newerWrite)
    const firstWaiter = finalizeProviderDeploymentOutputs(catalog)
    const secondWaiter = finalizeProviderDeploymentOutputs(catalog)
    gate.release()

    await reset
    await expect(failedFinalization).rejects.toThrow("Provider Output finalization reset")
    await Promise.all([firstWaiter, secondWaiter])
    expect(newerWrite).toHaveBeenCalledOnce()
  })

  it("preserves newer contributions after a writer failure", async () => {
    const { catalog, contribute } = await openCatalog()
    const gate = createGate()
    contribute("agent", async () => {
      await gate.pause()
      throw new Error("writer failed")
    })

    const failedFinalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const newerWrite = vi.fn(async () => undefined)
    contribute("blob", newerWrite)
    const newerFinalization = finalizeProviderDeploymentOutputs(catalog)
    gate.release()

    await expect(failedFinalization).rejects.toThrow("writer failed")
    await newerFinalization
    expect(newerWrite).toHaveBeenCalledOnce()
  })

  it("prevents publication resumed after active finalization is reset", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const gate = createGate()
    const publication = vi.fn(async () => undefined)
    contribute("agent", async ({ write }) => {
      await gate.pause()
      await write({ clientOutDir: "dist/client", rootDir })
      await publication()
    })

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await gate.started
    const reset = resetProviderDeploymentOutputs(catalog)
    gate.release()
    await reset
    await expect(finalization).rejects.toThrow("Provider Output finalization reset")
    expect(publication).not.toHaveBeenCalled()
  })

  it("does not publish a bundle when finalization is reset during bundling", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const entry = await writeText(join(rootDir, "entry.ts"), "export default true\n")
    const outputRoot = join(rootDir, "provider-output")
    let reset!: Promise<void>
    contribute("agent", async ({ write }) => await write({
      clientOutDir: "dist/client",
      cloudflare: {
        bundleEntry: entry,
        bundleOptions: {
          plugins: [{
            name: "reset-finalization",
            buildStart() {
              reset = resetProviderDeploymentOutputs(catalog)
            },
          }],
        },
        outputRoot,
        wranglerConfig: {},
      },
      rootDir,
    }))

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await expect(finalization).rejects.toThrow("Provider Output finalization reset")
    await reset
    expect(existsSync(join(outputRoot, "index.js"))).toBe(false)
  })

  it("does not start cleanup after finalization is reset", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const staleFile = await writeText(join(createDefaultCloudflareOutputRoot(rootDir), "stale.js"), "stale\n")
    const cleanup = createGate()
    contribute("agent", async ({ write }) => await write({
      clientOutDir: "dist/client",
      cleanup: {
        cloudflare: async () => {
          await cleanup.pause()
          return { fileNames: ["stale.js"] }
        },
      },
      rootDir,
    }))

    const finalization = finalizeProviderDeploymentOutputs(catalog)
    await cleanup.started
    const reset = resetProviderDeploymentOutputs(catalog)
    cleanup.release()
    await reset
    await expect(finalization).rejects.toThrow("Provider Output finalization reset")
    expect(existsSync(staleFile)).toBe(true)
  })

  it("removes stale output for every disabled host", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    const vercelRoot = join(rootDir, ".vercel", "output")
    const netlifyRoot = join(rootDir, ".netlify", "v1")
    await Promise.all([
      writeFiles(cloudflareRoot, {
        "index.js": "stale\n",
        "wrangler.json": '{"name":"app","queues":{"producers":[]}}\n',
      }),
      writeFiles(vercelRoot, {
        "config.json": '{"version":3,"routes":[]}\n',
        "functions/stale.func/index.mjs": "stale\n",
      }),
      writeFiles(netlifyRoot, {
        "config.json": '{"version":1,"routes":[]}\n',
        "functions/stale.mjs": "stale\n",
      }),
    ])
    contribute("agent", async ({ write }) => await write({
      clientOutDir: "dist/client",
      cleanup: {
        cloudflare: { fileNames: ["index.js"], wranglerConfigOwnership: { keys: ["queues"] } },
        netlify: { configKeys: ["routes"], functionNames: ["stale"] },
        vercel: { configKeys: ["routes"], serverFunctionName: "stale.func" },
      },
      rootDir,
    }))

    await finalizeProviderDeploymentOutputs(catalog)

    expect(existsSync(join(cloudflareRoot, "index.js"))).toBe(false)
    await expect(readJson(join(cloudflareRoot, "wrangler.json"))).resolves.toEqual({ name: "app" })
    expect(existsSync(join(vercelRoot, "functions", "stale.func"))).toBe(false)
    await expect(readJson(join(vercelRoot, "config.json"))).resolves.toEqual({ version: 3 })
    expect(existsSync(join(netlifyRoot, "functions", "stale.mjs"))).toBe(false)
    await expect(readJson(join(netlifyRoot, "config.json"))).resolves.toEqual({ version: 1 })
  })

  it("owns persisted Wrangler array cleanup state", async () => {
    const rootDir = await createTempProject()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const ownershipFile = ".vitehub-kv-bindings.json"
    await writeText(join(outputRoot, "wrangler.json"), `${JSON.stringify({
      kv_namespaces: [{ binding: "MANUAL", id: "manual" }],
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    }, null, 2)}\n`)

    const enabled = createProviderOutputCatalog()
    contributeProviderDeploymentOutput(enabled, {
      owner: "kv",
      rootDir,
      write: async ({ write }) => await write({
        clientOutDir: "dist/client",
        cloudflare: {
          wranglerConfig: { kv_namespaces: [{ binding: "SETTINGS", id: "settings" }] },
          wranglerConfigOwnership: {
            arrays: { kv_namespaces: { key: "binding", values: ["SETTINGS"] } },
          },
          wranglerConfigOwnershipFiles: { kv_namespaces: ownershipFile },
        },
        rootDir,
      }),
    })
    await finalizeProviderDeploymentOutputs(enabled)

    await expect(readFile(join(outputRoot, ownershipFile), "utf8")).resolves.toBe('[\n  "SETTINGS"\n]\n')
    await expect(readJson(join(outputRoot, "wrangler.json"))).resolves.toEqual({
      kv_namespaces: [
        { binding: "MANUAL", id: "manual" },
        { binding: "SETTINGS", id: "settings" },
      ],
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    })

    const disabled = createProviderOutputCatalog()
    contributeProviderDeploymentOutput(disabled, {
      owner: "kv",
      rootDir,
      write: async ({ write }) => await write({
        clientOutDir: "dist/client",
        cleanup: {
          cloudflare: {
            wranglerConfigOwnership: {
              arrays: { kv_namespaces: { key: "binding", values: [] } },
            },
            wranglerConfigOwnershipFiles: { kv_namespaces: ownershipFile },
          },
        },
        rootDir,
      }),
    })
    await finalizeProviderDeploymentOutputs(disabled)

    expect(existsSync(join(outputRoot, ownershipFile))).toBe(false)
    await expect(readJson(join(outputRoot, "wrangler.json"))).resolves.toEqual({
      kv_namespaces: [{ binding: "MANUAL", id: "manual" }],
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    })
  })

  it("reads Wrangler config and persisted ownership inside finalization", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const ownershipFile = ".vitehub-workspace-artifacts-bindings.json"
    await writeFiles(outputRoot, {
      "wrangler.json": '{"artifacts":[{"binding":"APP","namespace":"app"}]}\n',
      [ownershipFile]: '["PREVIOUS"]\n',
    })
    contribute("workspace", async ({ readCloudflareState }) => {
      const state = await readCloudflareState({
        wranglerConfigOwnership: {
          arrays: { artifacts: { key: "binding", values: ["CURRENT"] } },
        },
        wranglerConfigOwnershipFiles: { artifacts: ownershipFile },
      })
      expect(state.wranglerConfig).toEqual({ artifacts: [{ binding: "APP", namespace: "app" }] })
      expect(state.wranglerConfigOwnership?.arrays?.artifacts?.values).toEqual(["PREVIOUS", "CURRENT"])
    })

    await finalizeProviderDeploymentOutputs(catalog)
  })

  it("does not let a disabled owner remove Cloudflare output written by a peer", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    contribute("blob", async ({ write }) => await write({
      clientOutDir: "dist/client",
      cloudflare: { files: { "index.js": "current\n" } },
      rootDir,
    }))
    contribute("workflow", async ({ write }) => await write({
      clientOutDir: "dist/client",
      cleanup: { cloudflare: { fileNames: ["index.js"] } },
      rootDir,
    }))

    await finalizeProviderDeploymentOutputs(catalog)

    await expect(readFile(join(cloudflareRoot, "index.js"), "utf8")).resolves.toBe("current\n")
  })

  it("lets a later serialized catalog clean Cloudflare output for the same root", async () => {
    const writerCatalog = createProviderOutputCatalog()
    const cleanupCatalog = createProviderOutputCatalog()
    const rootDir = await createTempProject()
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    const writerBlocked = Promise.withResolvers<void>()
    contributeProviderDeploymentOutput(writerCatalog, {
      owner: "blob",
      rootDir,
      write: async ({ write }) => await write({
        afterWrite: async () => await writerBlocked.promise,
        clientOutDir: "dist/client",
        cloudflare: { files: { "index.js": "current\n" } },
        rootDir,
      }),
    })
    contributeProviderDeploymentOutput(cleanupCatalog, {
      owner: "workflow",
      rootDir,
      write: async ({ write }) => await write({
        clientOutDir: "dist/client",
        cleanup: { cloudflare: { fileNames: ["index.js"] } },
        rootDir,
      }),
    })

    const writer = finalizeProviderDeploymentOutputs(writerCatalog)
    await vi.waitFor(() => expect(existsSync(join(cloudflareRoot, "index.js"))).toBe(true))
    const cleanup = finalizeProviderDeploymentOutputs(cleanupCatalog)
    writerBlocked.resolve()
    await Promise.all([writer, cleanup])

    expect(existsSync(join(cloudflareRoot, "index.js"))).toBe(false)
  })

  it("preserves client files when Cloudflare cleanup shares the client directory", async () => {
    const { catalog, contribute, rootDir } = await openCatalog()
    const cloudflareRoot = createDefaultCloudflareOutputRoot(rootDir)
    await writeText(join(cloudflareRoot, "index.js"), "client\n")
    contribute("agent", async ({ write }) => await write({
      clientOutDir: relative(rootDir, cloudflareRoot),
      cleanup: { cloudflare: { fileNames: ["index.js"] } },
      rootDir,
    }))

    await finalizeProviderDeploymentOutputs(catalog)

    await expect(readFile(join(cloudflareRoot, "index.js"), "utf8")).resolves.toBe("client\n")
  })
})
