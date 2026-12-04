import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"

import { findProperty } from "@vite-hub/internal/ast"
import { resolveModulePath } from "exsolve"
import { glob } from "tinyglobby"

import { parseDocument } from "yaml"

import { literalValue, unwrapExpression } from "./nuxt-config.ts"

import type { Node } from "@babel/types"
import type { NuxtConfigFile } from "./nuxt-config.ts"

/** The app root (`.`) and its local Nuxt layers: `layers/*` and relative `extends` paths. */
export async function localLayerDirectories(cwd: string, config: NuxtConfigFile): Promise<string[]> {
  const layers = await glob(["layers/*"], { cwd, onlyDirectories: true })
  const directories = new Set([".", ...layers.map(layer => layer.replace(/\/$/, ""))])
  const property = findProperty(config.root, "extends")
  const value = property && unwrapExpression(property.value)
  const entries: Array<Node | null> = value?.type === "ArrayExpression" ? value.elements : value ? [value] : []
  for (const entry of entries) {
    const node = entry?.type === "ArrayExpression" ? entry.elements[0] : entry
    if (node?.type !== "StringLiteral" || !node.value.startsWith(".")) continue
    const directory = posix.normalize(node.value)
    if (!directory.startsWith("..") && existsSync(join(cwd, directory))) directories.add(directory)
  }
  return [...directories]
}

const packageSource = /^((?:@[\da-z~-][\d._a-z~-]*\/)?[\da-z~-][\d._a-z~-]*)(?:\/(.+))?$/

/** The string entries of `extends` that name a package, such as `@acme/layer`, with the node of each one. */
export function packageLayerSources(config: NuxtConfigFile): Array<{ source: string, node: Node }> {
  const property = findProperty(config.root, "extends")
  const value = property && unwrapExpression(property.value)
  const entries: Array<Node | null> = value?.type === "ArrayExpression" ? value.elements : value ? [value] : []
  return entries.flatMap((entry) => {
    const item = entry && unwrapExpression(entry)
    const head = item?.type === "ArrayExpression" ? item.elements[0] : item
    const element = head && unwrapExpression(head)
    const node = element?.type === "ObjectExpression" ? findProperty(element, "source")?.value : element
    const source = node && literalValue(node)
    return node && typeof source === "string" && packageSource.test(source) ? [{ source, node }] : []
  })
}

async function readManifest(directory: string): Promise<Record<string, unknown> | undefined> {
  const file = join(directory, "package.json")
  if (!existsSync(file)) return
  const manifest: unknown = JSON.parse(await readFile(file, "utf8"))
  if (typeof manifest === "object" && manifest !== null && !Array.isArray(manifest)) return { ...manifest }
}

async function findWorkspacePackage(from: string, name: string): Promise<string | undefined> {
  for (let root = from; ; root = dirname(root)) {
    let patterns: unknown
    if (existsSync(join(root, "pnpm-workspace.yaml"))) {
      if ((await readManifest(root))?.name === name) return root
      const workspace: unknown = parseDocument(await readFile(join(root, "pnpm-workspace.yaml"), "utf8")).toJS()
      patterns = typeof workspace === "object" && workspace !== null && "packages" in workspace ? workspace.packages : []
    }
    else {
      const workspaces = (await readManifest(root))?.workspaces
      patterns = typeof workspaces === "object" && workspaces !== null && "packages" in workspaces ? workspaces.packages : workspaces
    }
    if (Array.isArray(patterns)) {
      const globs = patterns.filter(pattern => typeof pattern === "string").map(pattern => `${pattern.replace(/\/$/, "")}/package.json`)
      for (const file of (await glob(globs, { cwd: root, ignore: ["**/node_modules/**"] })).sort()) {
        const directory = join(root, dirname(file))
        if ((await readManifest(directory))?.name === name) return directory
      }
      return
    }
    if (dirname(root) === root) return
  }
}

function resolveLayerEntry(source: string, from: string) {
  return resolveModulePath(source, {
    try: true,
    from: pathToFileURL(join(from, "nuxt.config")),
    suffixes: ["", "/index"],
    extensions: [".js", ".ts", ".mjs", ".cjs", ".mts", ".cts", ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml"],
    cache: false,
  })
}

/** Resolves the config entry as Nuxt does, with a fallback for packages in an uninstalled workspace. */
export async function resolvePackageLayer(from: string, source: string): Promise<string | undefined> {
  const [, name, subpath] = packageSource.exec(source) ?? []
  if (!name) return
  const installed = resolveLayerEntry(source, from)
  if (installed) return dirname(installed)
  const root = await findWorkspacePackage(from, name)
  if (!root) return
  const manifest = await readManifest(root)
  if (manifest?.exports != null) {
    const entry = resolveLayerEntry(source, root)
    return entry ? dirname(entry) : undefined
  }
  const entry = subpath ?? (typeof manifest?.main === "string" ? manifest.main : "nuxt.config")
  const target = resolve(root, entry)
  const path = relative(root, target)
  if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) return
  const resolved = resolveLayerEntry(target, root)
  return resolved ? dirname(resolved) : undefined
}
