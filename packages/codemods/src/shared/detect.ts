import { AsyncLocalStorage } from "node:async_hooks"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { findProperty } from "@vite-hub/internal/ast"

import { isCodemodError } from "../error-diagnostics.ts"
import { findModuleEntry, readNuxtConfig } from "./nuxt-config.ts"

import type { Detection } from "../types.ts"
import type { NuxtConfigFile } from "./nuxt-config.ts"

export interface DetectReadCache {
  files: Map<string, Promise<string>>
  manifests: Map<string, Promise<unknown>>
  nuxtConfigs: Map<string, Promise<NuxtConfigFile>>
  sources: Map<string, Promise<string[]>>
}

const detectCacheStorage = new AsyncLocalStorage<DetectReadCache>()

/** Returns the active per-detection read cache when called inside `withDetectCache`. */
export function getDetectCache(): DetectReadCache | undefined {
  return detectCacheStorage.getStore()
}

/** Runs `work` with a shared read-only cache for `package.json`, `nuxt.config.*`, source lists, and file reads. */
export function withDetectCache<T>(work: () => Promise<T>): Promise<T> {
  return detectCacheStorage.run({
    files: new Map(),
    manifests: new Map(),
    nuxtConfigs: new Map(),
    sources: new Map(),
  }, work)
}

/** Reads a UTF-8 file, sharing the promise across concurrent codemod detectors when a detect cache is active. */
export function readCachedFile(path: string): Promise<string> {
  const cache = detectCacheStorage.getStore()
  if (!cache) return readFile(path, "utf8")
  let pending = cache.files.get(path)
  if (!pending) {
    pending = readFile(path, "utf8")
    cache.files.set(path, pending)
  }
  return pending
}

async function readManifestObject(cwd: string): Promise<unknown> {
  const path = join(cwd, "package.json")
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(await readCachedFile(path))
  }
  catch {
    return undefined
  }
}

/** Names in `dependencies` and `devDependencies` of the project's package.json, or in the sections you name. */
export async function readDependencies(cwd: string, sections: readonly string[] = ["dependencies", "devDependencies"]): Promise<Map<string, string>> {
  const cache = detectCacheStorage.getStore()
  let manifest: unknown
  if (cache) {
    let pending = cache.manifests.get(cwd)
    if (!pending) {
      pending = readManifestObject(cwd)
      cache.manifests.set(cwd, pending)
    }
    manifest = await pending
  }
  else {
    manifest = await readManifestObject(cwd)
  }
  if (typeof manifest !== "object" || manifest === null) return new Map()
  const entries: Array<[string, string]> = []
  for (const section of sections) {
    const value = Reflect.get(manifest, section)
    if (typeof value !== "object" || value === null) continue
    for (const [name, range] of Object.entries(value)) if (typeof range === "string") entries.push([name, range])
  }
  return new Map(entries)
}

/**
 * Detects a Nuxt module by its `modules` entry, by one of its root config keys, or by its package.json entry.
 * A nuxt.config that cannot be read counts as a match when package.json lists the module, so the codemod can
 * explain the problem.
 */
export async function detectNuxtModule(cwd: string, moduleName: string, configKeys: readonly string[] = []): Promise<Detection | undefined> {
  const dependencies = await readDependencies(cwd)
  try {
    const config = await readNuxtConfig(cwd)
    if (findModuleEntry(config, moduleName)) return { reason: `${config.fileName} lists ${moduleName} in modules` }
    const key = configKeys.find(name => findProperty(config.root, name))
    if (key) return { reason: `${config.fileName} sets ${key}` }
  }
  catch (error) {
    if (!isCodemodError(error)) throw error
  }
  if (dependencies.has(moduleName)) return { reason: `package.json depends on ${moduleName}` }
  return undefined
}
