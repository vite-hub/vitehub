import { join } from "node:path"

import { parseProgram } from "@vite-hub/internal/ast"
import { locateViteHubConfig, staticViteHubConfigRoot } from "@vite-hub/internal/config-edit"
import { vitehubConfigFiles } from "@vite-hub/internal/inspect"
import type { LocateResult } from "@vite-hub/internal/config-edit"
import type { RuleContext } from "vite-doctor/extension"

export function configProgram(text: string | undefined) {
  if (text === undefined) return
  try {
    return parseProgram(text).program
  }
  catch {
    return undefined
  }
}

export function configObject(text: string | undefined) {
  const program = configProgram(text)
  const exported = program?.body.find(node => node.type === "ExportDefaultDeclaration")?.declaration
  const value = exported?.type === "Identifier"
    ? program?.body.flatMap(node => node.type === "VariableDeclaration" && node.kind === "const" ? node.declarations : [])
      .find(node => node.id.type === "Identifier" && node.id.name === exported.name)?.init
    : exported
  const object = value?.type === "CallExpression" ? value.arguments[0] : value
  if (object?.type === "ObjectExpression") return object
}

export function workspacePrefix(ctx: RuleContext): string {
  return (ctx.project.workspacePackages ?? [])
    .map(item => item.root.replaceAll("\\", "/").replace(/^\.\/?/, "").replace(/\/$/, ""))
    .filter(root => root && ctx.file.relativePath.startsWith(`${root}/`))
    .reduce((longest, root) => root.length > longest.length ? root : longest, "")
}

export function frameworkConfig(read: (name: string) => string | undefined) {
  for (const framework of ["nuxt", "vite"]) {
    for (const extension of ["ts", "mts", "js", "mjs", "cts", "cjs"]) {
      const name = `${framework}.config.${extension}`
      const text = read(name)
      if (text !== undefined) return { name, text, config: locateViteHubConfig(name, text) }
    }
  }
}

export function highestConfigLayer(config: LocateResult | undefined, key: string) {
  return config?.ok ? config.site.layers.findLast(layer => Object.hasOwn(layer.keys, key) || (layer.spread && !layer.passthrough?.has(key))) : undefined
}

/** Finds the first standalone config at the framework's statically known root. */
export function standaloneConfig(read: (name: string) => string | undefined, framework = frameworkConfig(read)) {
  const root = framework ? staticViteHubConfigRoot(framework.name, framework.text) : "."
  if (root === false) return
  for (const name of vitehubConfigFiles) {
    const path = join(root, name)
    const text = read(path)
    if (text !== undefined) return { name: path, text }
  }
}
