/*
 * Checks the Database that receives the Webhooks tables before setup writes a starter.
 * This reads static Definitions and options; it does not load application modules.
 */
import { existsSync } from "node:fs"

import { findDefaultExportCall, objectProperties, scanSourceFile, staticString } from "@vite-hub/internal/build/scan-module"
import { listMatchingFiles, listSourceFiles, normalizeSuffixDefinitionName, serverDatabaseDefinitionName } from "@vite-hub/internal/definition-catalog"
import { isRecord } from "@vite-hub/internal/object"
import { join, resolve } from "pathe"

import type { JsonValue } from "@vite-hub/internal/config-edit"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { SetupProject } from "./project.ts"

const databaseSuffix = /\.database\.(?:c|m)?[jt]s$/iu

function databaseDefinitions(project: SetupProject) {
  const site = project.config?.ok ? project.config.site : undefined
  const nuxtRoot = site?.nuxt?.keys.rootDir
  const root = resolve(project.root, typeof site?.viteRoot === "string" ? site.viteRoot
    : nuxtRoot?.kind === "literal" && typeof nuxtRoot.value === "string" ? nuxtRoot.value : ".")
  const serverDirs = project.framework === "nuxt" ? project.serverDirs ?? [] : [join(root, "server")]
  const definitions = new Map<string, Set<string>>()
  function add(name: string | undefined, file: string) {
    if (!name) return
    const files = definitions.get(name) ?? new Set<string>()
    files.add(file)
    definitions.set(name, files)
  }
  for (const dir of serverDirs.map(dir => join(dir, "databases"))) {
    for (const file of listSourceFiles(dir)) add(serverDatabaseDefinitionName(dir, file), file)
  }
  const viteDefault = join(root, "src/database.ts")
  if (existsSync(viteDefault)) add("default", viteDefault)
  for (const file of listMatchingFiles(root, name => databaseSuffix.test(name))) {
    const name = normalizeSuffixDefinitionName(root, file, databaseSuffix, { stripPrefix: "src/" })
    if (name !== "database") add(name, file)
  }
  return definitions
}

export function webhookDatabaseProblem(project: SetupProject, database: JsonValue | undefined, host: ViteHubHost): string | undefined {
  const definitions = databaseDefinitions(project)
  const target = definitions.get("default") ?? (definitions.size === 1 ? definitions.values().next().value : undefined)
  if (!target && definitions.size > 1) return "Webhooks requires a SQLite Default Database. Add a Database named `default` to select where the tables go."

  const options = isRecord(database) ? database : undefined
  const connection = isRecord(options?.connection) ? options.connection : undefined
  const sqliteRequired = "Webhooks requires a SQLite Default Database. Use SQLite, hosted libSQL, or D1 instead of Postgres."
  const invalidUrl = (url: unknown) => typeof url === "string" && (/^postgres(?:ql)?:/iu.test(url)
    || ((host === "vercel" || host === "netlify") && /^(?:file:|:memory:$)/iu.test(url)))
  if ((!target && options?.dialect === "postgresql") || invalidUrl(connection?.url)) return sqliteRequired
  for (const file of target ?? []) {
    const module = scanSourceFile(file)
    const definition = findDefaultExportCall(module, ["defineDatabase"])?.options
    const properties = definition && objectProperties(definition)
    const dialectProperty = properties?.findLast(property => property.key === "dialect")
    const dialect = staticString(dialectProperty?.value)
    if (dialect === "postgresql") return sqliteRequired
    if (!properties || properties.some(property => property.key === undefined) || (dialectProperty && dialect !== "sqlite")) {
      return `Use a static SQLite Database Definition in \`${file}\` before adding Webhooks.`
    }
    const definedConnection = properties.findLast(property => property.key === "connection")?.value
    if (definedConnection?.type === "ObjectExpression") {
      const url = staticString(objectProperties(definedConnection).findLast(property => property.key === "url")?.value)
      if (invalidUrl(url)) return sqliteRequired
    }
  }
}
