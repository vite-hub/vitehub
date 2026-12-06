import { existsSync, readFileSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { repoRoot } from "../lib.mjs"

export const compareOptions = { baseline: { type: "string" } }

export async function loadVariants(packageDir, file, baseline) {
  const roots = [["vitehub", resolve(repoRoot, packageDir)]]
  if (baseline) roots.push(["before", resolve(repoRoot, baseline)])
  const loaded = {}
  for (const [label, root] of roots) {
    const path = resolve(root, "src", file)
    if (!existsSync(path)) throw new Error(`missing ${path}`)
    loaded[label] = await import(pathToFileURL(path).href)
  }
  return loaded
}

export function printGain(results) {
  for (const result of results) {
    if (!result.before) continue
    const gain = Math.round((result.vitehub.median / result.before.median) * 100) / 100
    console.log(`${result.call} | ${result.n} | before ${result.before.median} (${result.before.min}) | after ${result.vitehub.median} (${result.vitehub.min}) | gain ${gain}`)
  }
}

function pickExport(entry) {
  if (typeof entry === "string") return entry
  if (!entry || typeof entry !== "object") return undefined
  for (const condition of ["import", "node", "default"]) {
    const found = pickExport(entry[condition])
    if (found) return found
  }
  return undefined
}

export function importFrom(packageDir, name) {
  const [scope, base, ...rest] = name.startsWith("@") ? name.split("/") : ["", ...name.split("/")]
  const packageName = scope ? `${scope}/${base}` : base
  const subpath = rest.length ? `./${rest.join("/")}` : "."
  const root = realpathSync(resolve(repoRoot, packageDir, "node_modules", packageName))
  const { exports } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const wildcard = Object.keys(exports ?? {}).find(key => key.endsWith("/*") && subpath.startsWith(key.slice(0, -1)))
  const file = pickExport(exports?.[subpath]) ?? (wildcard && pickExport(exports[wildcard])?.replace("*", subpath.slice(wildcard.length - 1)))
  if (!file) throw new Error(`no export ${subpath} in ${packageName}`)
  return import(pathToFileURL(resolve(root, file)).href)
}
