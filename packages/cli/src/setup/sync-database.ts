/*
 * Finds the app's static Default Database for the Sync starter. It does not
 * load config or Definitions, or require the optional Database package.
 */
import { existsSync } from "node:fs"

import { argumentExpression, defaultExportExpression, findCalls, findProperty, scanSourceFile, staticString } from "@vite-hub/internal/build/scan-module"
import { listSourceFiles, normalizeSuffixDefinitionName, serverDatabaseDefinitionName } from "@vite-hub/internal/definition-catalog"
import { join, resolve } from "pathe"

import type { SetupProject } from "./project.ts"

const databaseSuffix = /\.database\.(?:c|m)?[jt]s$/iu

export function syncDefaultDatabase(project: SetupProject) {
  const viteRoot = project.config?.ok ? project.config.site.viteRoot : undefined
  if (viteRoot === false || (project.framework === "nuxt" && !project.serverDirs?.length)) return
  const root = resolve(project.root, viteRoot ?? ".")
  const serverDirs = viteRoot === undefined ? project.serverDirs ?? [join(root, "server")] : [join(root, "server")]
  const files = new Map<string, string[]>()
  function add(name: string | undefined, file: string) {
    if (!name) return
    const existing = files.get(name) ?? []
    if (!existing.includes(file)) files.set(name, [...existing, file])
  }
  for (const server of serverDirs) {
    const directory = join(server, "databases")
    for (const file of listSourceFiles(directory)) add(serverDatabaseDefinitionName(directory, file), file)
  }
  const viteDefault = join(root, "src/database.ts")
  if (existsSync(viteDefault)) add("default", viteDefault)
  for (const file of listSourceFiles(root)) {
    if (!databaseSuffix.test(file)) continue
    const name = normalizeSuffixDefinitionName(root, file, databaseSuffix, { stripPrefix: "src/" })
    if (name !== "database") add(name, file)
  }
  if (!files.size) return { status: "implicit" as const }
  const target = files.get("default") ?? (files.size === 1 ? files.values().next().value : undefined)
  return target ? { status: "resolved" as const, files: target } : { status: "ambiguous" as const }
}

export function syncDatabaseIsPostgres(file: string): boolean {
  const module = scanSourceFile(file)
  const exported = defaultExportExpression(module)
  const calls = findCalls(module, ["defineDatabase"])
  const call = exported?.type === "CallExpression" ? calls.find(call => call.start === exported.start) : calls.length === 1 ? calls[0] : undefined
  const options = argumentExpression(call?.arguments[0])
  return options?.type === "ObjectExpression" && staticString(findProperty(options, "dialect")?.value) === "postgresql"
}
