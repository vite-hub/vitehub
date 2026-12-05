import { createRequire } from "node:module"
import { basename, resolve } from "node:path"

import { findViteHubConfigFile } from "@vite-hub/internal/build/vite"
import { isPlainRecord, isRecordOrFunction } from "@vite-hub/internal/object"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { assertViteHubOptions, supportsViteHubOptionTrueWithObject } from "./option-checks.ts"

import type { ViteHubConfigInspection, ViteHubOptionSource } from "@vite-hub/internal/inspect"
import type { Plugin } from "vite"
import type { ViteHubOptions } from "./plugins.ts"

/** Types the options of `vitehub.config.ts`. It returns its argument. */
export function defineVitehubConfig(options: ViteHubOptions): ViteHubOptions {
  return options
}

/** Loads `vitehub.config.{ts,mts,js,mjs}` from `root`. `file` is undefined when the project has no config file. */
export function loadVitehubConfig(root: string): { file: string | undefined, options: ViteHubOptions } {
  const file = findViteHubConfigFile(root)
  if (!file) return { file: undefined, options: {} }
  let loaded: unknown
  try {
    const jiti: unknown = createRequire(import.meta.url)("jiti")
    if (!isRecordOrFunction(jiti) || typeof jiti.createJiti !== "function") throw new TypeError("jiti does not export createJiti")
    const load: unknown = jiti.createJiti(file, { interopDefault: true, moduleCache: false, virtualModules: { "vite-hub": { defineVitehubConfig } } })
    if (typeof load !== "function") throw new TypeError("createJiti did not return a loader")
    const exports: unknown = load(file)
    if (exports != null && Object.hasOwn(Object(exports), "default")) loaded = Reflect.get(Object(exports), "default")
  }
  catch (error) {
    throw viteHubErrorDiagnostics.VITE_HUB_CONFIG_FILE_INVALID({ file, why: `it throws when it loads: ${error instanceof Error ? error.message : String(error)}` })
  }
  if (!isPlainRecord(loaded)) throw viteHubErrorDiagnostics.VITE_HUB_CONFIG_FILE_INVALID({ file, why: loaded === undefined ? "it has no default export." : "its default export is not an object." })
  assertViteHubOptions(loaded, basename(file))
  return { file, options: loaded }
}

function mergeOptionLeaves(higher: Record<string, unknown>, lower: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...lower }
  for (const [key, value] of Object.entries(higher)) {
    if (value === undefined) continue
    const current = Object.hasOwn(merged, key) ? merged[key] : undefined
    Object.defineProperty(merged, key, {
      value: isPlainRecord(value) && isPlainRecord(current) ? mergeOptionLeaves(value, current) : value,
      enumerable: true, configurable: true, writable: true,
    })
  }
  return merged
}

function mergeViteHubOptions(lower: unknown, higher: unknown): Record<string, unknown> {
  const base = isPlainRecord(lower) ? lower : {}
  if (!isPlainRecord(higher)) return { ...base }
  const features = Object.fromEntries(Object.entries(higher).filter(([key, value]) => !(value === true && supportsViteHubOptionTrueWithObject(key) && Object.hasOwn(base, key) && isPlainRecord(base[key]))))
  return mergeOptionLeaves(features, base)
}

/**
 * Merges the option layers, lowest first, and records the layer that set each top-level key. Objects merge key by key,
 * and arrays and functions are replaced. A feature that is `true` keeps the object of a lower layer.
 */
export function layerViteHubOptions(file: string | undefined, layers: ReadonlyArray<readonly [ViteHubOptionSource, unknown]>): ViteHubConfigInspection & { options: ViteHubOptions & Record<string, unknown> } {
  let options: Record<string, unknown> = {}
  const sources = new Map<string, ViteHubOptionSource>()
  for (const [source, layer] of layers) {
    options = mergeViteHubOptions(options, layer)
    if (!isPlainRecord(layer)) continue
    for (const [key, value] of Object.entries(layer)) {
      if (value !== undefined) sources.set(key, source)
    }
  }
  // SAFETY: Each layer is a checked ViteHubOptions object, and the merge keeps the form of each key.
  return { file, options: options as ViteHubOptions & Record<string, unknown>, sources: Object.fromEntries(sources) }
}

/** Adds the host that ViteHub picks when no layer sets `host`. */
export function withDefaultHost(inspection: ViteHubConfigInspection, host: string): ViteHubConfigInspection {
  return inspection.sources.host
    ? inspection
    : { ...inspection, options: { ...inspection.options, host }, sources: { ...inspection.sources, host: "default" } }
}

/** Gives `vitehub inspect config` the final options. In Vite dev, a change to the config file restarts the server. */
export function configFilePlugin(inspection: ViteHubConfigInspection, watch: boolean): Plugin & { vitehub: { inspect: { config: ViteHubConfigInspection } } } {
  const file = inspection.file
  return {
    name: "vite-hub/config-file",
    vitehub: { inspect: { config: inspection } },
    ...(watch && file
      ? {
          configureServer(server) {
            server.watcher.add(file)
            server.watcher.on("change", (changed) => {
              if (resolve(changed) === resolve(file)) void server.restart()
            })
          },
        }
      : {}),
  }
}
