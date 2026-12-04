import { existsSync } from "node:fs"
import { readFile, realpath } from "node:fs/promises"
import { dirname, extname, join, posix, resolve } from "node:path"

import { findProperty } from "@vite-hub/internal/ast"
import { glob } from "tinyglobby"

import { parseDocument } from "yaml"

import { unwrapExpression } from "./nuxt-config.ts"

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
    const node = entry?.type === "ArrayExpression" ? entry.elements[0] : entry
    return node?.type === "StringLiteral" && packageSource.test(node.value) ? [{ source: node.value, node }] : []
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
      const workspace: unknown = parseDocument(await readFile(join(root, "pnpm-workspace.yaml"), "utf8")).toJS()
      patterns = typeof workspace === "object" && workspace !== null && "packages" in workspace ? workspace.packages : undefined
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

/**
 * The absolute folder of a Nuxt layer that `extends` names by package, or `undefined` when the package is not on disk.
 * Like Nuxt, it finds the package in the nearest `node_modules` and takes the folder of its entry file (`main`, or a
 * string `exports`). A pnpm, npm, or Yarn workspace package also resolves before the install. It does not read
 * conditional `exports`.
 */
export async function resolvePackageLayer(from: string, source: string): Promise<string | undefined> {
  const [, name, subpath] = packageSource.exec(source) ?? []
  if (!name) return
  let root: string | undefined
  for (let directory = from; !root; directory = dirname(directory)) {
    const installed = join(directory, "node_modules", name)
    if (existsSync(join(installed, "package.json"))) root = await realpath(installed)
    else if (dirname(directory) === directory) break
  }
  root ??= await findWorkspacePackage(from, name)
  if (!root) return
  const manifest = await readManifest(root)
  const entry = subpath ?? [manifest?.exports, manifest?.main].find(value => typeof value === "string") ?? "."
  const target = resolve(root, entry)
  return extname(target) ? dirname(target) : target
}
