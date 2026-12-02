import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import {
  captureProviderDeploymentOutputGeneration,
  contributeProviderDeploymentOutput,
  finalizeProviderDeploymentOutputs,
  resetProviderDeploymentOutputs,
} from "../src/build/deployment-output.ts"
import { createProviderOutputCatalog } from "../src/build/provider-output-catalog.ts"
import { removeProviderOutputArtifactDir } from "../src/build/provider-output-sources.ts"

const roots: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function generation() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-failed-build-"))
  roots.push(rootDir)
  const artifactDir = join(rootDir, ".vitehub/schedule-generations", randomUUID())
  const tsconfig = join(artifactDir, "sources/.nuxt/tsconfig.app.json")
  await mkdir(join(artifactDir, "sources/.nuxt"), { recursive: true })
  await writeFile(tsconfig, "{}")
  return { artifactDir, rootDir, tsconfig }
}

function failingBuild(rootDir: string, artifactDir: string, error: Error) {
  const catalog = createProviderOutputCatalog()
  contributeProviderDeploymentOutput(catalog, {
    discard: async failure => await removeProviderOutputArtifactDir(artifactDir, failure),
    owner: "schedule",
    rootDir,
    write: async () => {
      throw error
    },
  })
  return catalog
}

describe("failed provider builds", () => {
  it("removes the failed generation and names the switch when the error points into it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { artifactDir, rootDir, tsconfig } = await generation()
    const error = new Error(`[TSCONFIG_ERROR] Tsconfig not found: ${tsconfig}`)

    await expect(finalizeProviderDeploymentOutputs(failingBuild(rootDir, artifactDir, error))).rejects.toBe(error)

    expect(existsSync(artifactDir)).toBe(false)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Set VITEHUB_KEEP_FAILED_BUILD=1 to keep them."))
  })

  it("does not name the switch when the error does not point into the generation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { artifactDir, rootDir } = await generation()

    await expect(finalizeProviderDeploymentOutputs(failingBuild(rootDir, artifactDir, new Error("Network down")))).rejects.toThrow("Network down")

    expect(existsSync(artifactDir)).toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })

  it("keeps the failed generation with VITEHUB_KEEP_FAILED_BUILD=1 and says where it is", async () => {
    vi.stubEnv("VITEHUB_KEEP_FAILED_BUILD", "1")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { artifactDir, rootDir, tsconfig } = await generation()
    const error = new Error(`[TSCONFIG_ERROR] Tsconfig not found: ${tsconfig}`)

    await expect(finalizeProviderDeploymentOutputs(failingBuild(rootDir, artifactDir, error))).rejects.toBe(error)

    expect(existsSync(tsconfig)).toBe(true)
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(artifactDir.split("/").at(-1)!))
  })

  it("keeps a staged generation that a failed build resets", async () => {
    vi.stubEnv("VITEHUB_KEEP_FAILED_BUILD", "true")
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { artifactDir, rootDir } = await generation()
    const catalog = createProviderOutputCatalog()
    const staged = captureProviderDeploymentOutputGeneration(catalog)
    contributeProviderDeploymentOutput(catalog, {
      discard: async failure => await removeProviderOutputArtifactDir(artifactDir, failure),
      owner: "schedule",
      rootDir,
      write: async () => undefined,
    }, staged)

    await resetProviderDeploymentOutputs(catalog, new Error("Vite build failed"), staged)
    contributeProviderDeploymentOutput(catalog, { owner: "schedule", rootDir, write: async () => undefined }, captureProviderDeploymentOutputGeneration(catalog))
    await finalizeProviderDeploymentOutputs(catalog)

    expect(existsSync(artifactDir)).toBe(true)
  })

  it("still removes the generations of a build that passes", async () => {
    vi.stubEnv("VITEHUB_KEEP_FAILED_BUILD", "1")
    const older = await generation()
    const newer = await generation()
    const catalog = createProviderOutputCatalog()
    for (const { artifactDir, rootDir } of [older, newer]) {
      contributeProviderDeploymentOutput(catalog, {
        discard: async failure => await removeProviderOutputArtifactDir(artifactDir, failure),
        owner: "schedule",
        rootDir,
        write: async () => undefined,
      }, captureProviderDeploymentOutputGeneration(catalog))
    }

    await finalizeProviderDeploymentOutputs(catalog)

    expect(existsSync(older.artifactDir)).toBe(false)
    expect(existsSync(newer.artifactDir)).toBe(false)
  })

  it.each(["scoped", "global"])("keeps a fallback invalidated by a %s failure reset", async (scope) => {
    vi.stubEnv("VITEHUB_KEEP_FAILED_BUILD", "1")
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { artifactDir, rootDir } = await generation()
    const catalog = createProviderOutputCatalog()
    const older = captureProviderDeploymentOutputGeneration(catalog)
    contributeProviderDeploymentOutput(catalog, {
      discard: async failure => await removeProviderOutputArtifactDir(artifactDir, failure),
      owner: "schedule",
      rootDir,
      write: async () => undefined,
    }, older)
    contributeProviderDeploymentOutput(catalog, {
      owner: "schedule",
      rootDir,
      write: async () => undefined,
    }, captureProviderDeploymentOutputGeneration(catalog))
    const taken = catalog.takeDeploymentContributions()

    await resetProviderDeploymentOutputs(catalog, new Error("Vite build failed"), scope === "scoped" ? older : undefined)
    await catalog.completeDeploymentContributions(taken)

    expect(existsSync(artifactDir)).toBe(true)
  })

  it("does not warn about keeping a generation directory that does not exist", async () => {
    vi.stubEnv("VITEHUB_KEEP_FAILED_BUILD", "1")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { artifactDir } = await generation()
    const missing = join(artifactDir, "missing")

    await removeProviderOutputArtifactDir(missing, new Error("Vite build failed"))

    expect(warn).not.toHaveBeenCalled()
  })
})
