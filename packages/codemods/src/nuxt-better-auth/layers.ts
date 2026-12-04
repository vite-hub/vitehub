/*
 * Finds the Nuxt configs that the Auth migration must inspect without running them.
 * A package layer and its relative layers are read-only, even if a local path finds them first.
 * Package resolution uses the original app; inspection uses its staged copy when available.
 */
import { existsSync } from "node:fs"
import { realpath } from "node:fs/promises"
import { basename, dirname, extname, join, posix, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"

import { findProperty, line } from "@vite-hub/internal/ast"
import { resolveModulePath } from "exsolve"
import { glob } from "tinyglobby"

import { isCodemodError } from "../error-diagnostics.ts"
import { findModuleEntry, findNuxtConfigName, literalValue, readConfigFile, staticOptionsObject, unwrapExpression } from "../shared/nuxt-config.ts"

import type { NuxtConfigFile } from "../shared/nuxt-config.ts"

export const moduleName = "@nuxtjs/better-auth"
const packageSource = /^(?:@[\da-z~-][\d._a-z~-]*\/)?[\da-z~-][\d._a-z~-]*(?:\/.+)?$/
const scriptExtensions = [".js", ".ts", ".mjs", ".cjs", ".mts", ".cts"]

export interface LayerConfig {
  dir: string
  config: NuxtConfigFile
  listsModule: boolean
  readonly: boolean
}

function resolvePackageConfig(from: string, source: string): string | undefined {
  if (!packageSource.test(source)) return
  return resolveModulePath(source, {
    from: pathToFileURL(join(from, "nuxt.config")),
    extensions: [...scriptExtensions, ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml"],
    suffixes: ["", "/index"],
    cache: false,
    try: true,
  })
}

export async function readLayers(cwd: string, root: NuxtConfigFile, dependencyRoot: string, block?: (message: string) => void): Promise<LayerConfig[]> {
  const layers: LayerConfig[] = [{ dir: ".", config: root, listsModule: Boolean(findModuleEntry(root, moduleName)), readonly: false }]
  const toRelative = (file: string) => relative(cwd, file).split(sep).join("/")
  const isOutside = (path: string) => path === ".." || path.startsWith(`..${sep}`)
  const originalDir = (dir: string) => isOutside(relative(cwd, dir)) ? dir : resolve(dependencyRoot, relative(cwd, dir))
  const identity = async (dir: string) => realpath(originalDir(dir))
  const rootDir = await identity(cwd)
  const configs = new Set([join(rootDir, root.fileName)])
  const directories = new Map([[layers[0]!, rootDir]])
  const readonly = new Set<string>()
  const relativeLayers = new Map<string, Set<string>>()

  async function add(path: string, owner?: string, byPackage = false) {
    const dir = toRelative(dirname(path)) || "."
    const canonical = await identity(dirname(path))
    if (byPackage) readonly.add(canonical)
    else if (owner) {
      const children = relativeLayers.get(owner) ?? new Set<string>()
      children.add(canonical)
      relativeLayers.set(owner, children)
    }
    const file = basename(path)
    const key = join(canonical, file)
    if (configs.has(key)) return
    configs.add(key)
    try {
      const config = await readConfigFile(dirname(path), file, "defineNuxtConfig")
      const layer = { dir, config, listsModule: Boolean(findModuleEntry(config, moduleName)), readonly: false }
      layers.push(layer)
      directories.set(layer, canonical)
    }
    catch (error) {
      if (!isCodemodError(error)) throw error
      block?.(`${dir}: The codemod could not read this layer config: ${error.message}`)
    }
  }

  for (const dir of (await glob(["layers/*"], { cwd, onlyDirectories: true })).sort()) {
    const file = findNuxtConfigName(join(cwd, dir))
    if (file) await add(join(cwd, dir, file))
  }
  for (const layer of layers) {
    const property = findProperty(layer.config.root, "extends")
    if (!property) continue
    const value = unwrapExpression(property.value)
    for (const entry of value.type === "ArrayExpression" ? value.elements : [value]) {
      const source = entry?.type === "ArrayExpression" ? entry.elements[0] : entry
      const options = entry?.type === "ArrayExpression" ? entry.elements[1] : undefined
      const file = posix.join(layer.dir, layer.config.fileName)
      if (options) {
        const object = staticOptionsObject(options)
        if (!object || findProperty(object, "overrides")) {
          block?.(`${file}:${line(options)}: The codemod cannot verify Auth with extends overrides or computed layer options. Migrate Auth by hand.`)
        }
      }
      const specifier = source && literalValue(source)
      const directory = dirname(layer.config.path)
      const canonical = directories.get(layer)!
      if (typeof specifier === "string" && specifier.startsWith(".")) {
        const target = resolve(directory, specifier)
        const name = findNuxtConfigName(target)
        if (name && (!isOutside(relative(cwd, target)) || isOutside(relative(cwd, directory)) || readonly.has(canonical))) {
          await add(join(target, name), canonical)
          continue
        }
      }
      else if (typeof specifier === "string") {
        const resolved = resolvePackageConfig(originalDir(directory), specifier)
        if (resolved && scriptExtensions.includes(extname(resolved))) {
          const projectPath = relative(dependencyRoot, resolved)
          const staged = resolve(cwd, projectPath)
          await add(!isOutside(projectPath) && existsSync(staged) ? staged : resolved, undefined, true)
          continue
        }
      }
      block?.(`${file}:${line(entry ?? property)}: The codemod cannot verify the Auth configuration of the extends entry ${typeof specifier === "string" ? JSON.stringify(specifier) : "here"}, because it could not resolve a supported Nuxt config file on disk. Install the dependencies and run the codemod again, or migrate Auth by hand.`)
    }
  }
  for (const dir of readonly) {
    for (const child of relativeLayers.get(dir) ?? []) readonly.add(child)
  }
  for (const layer of layers) layer.readonly = readonly.has(directories.get(layer)!)
  return layers
}
