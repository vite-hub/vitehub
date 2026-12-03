import { mkdir, rm } from "node:fs/promises"
import { createRequire } from "node:module"

import { computePackageDir, createImportPath, resolveRuntimeModule } from "@vite-hub/internal/build/paths"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { createPathsMatcher, getTsconfig } from "get-tsconfig"
import { dirname, isAbsolute, join, relative } from "pathe"

import { renderConfigValueExpression } from "../config-value.ts"
import { readDatabaseDefinitionConnectionIsStatic } from "../config.ts"
import { localPgliteDir } from "../runtime/local-path.ts"
import { postgresEnvNames } from "../runtime/postgres-env.ts"
import { describeDatabaseContribution } from "../contributions.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { renderManyDatabasesDrizzleConfig } from "./drizzle-config.injected.ts"
import { assertDistinctLoadedSchemas, loadContributedDatabaseSchema, loadDefinitionSchemas, mergeLoadedSchemas } from "./schema-tables.ts"

import type { ResolvedDatabaseContribution } from "../contributions.ts"
import type { DatabaseTableNameOptions, LoadedDatabaseSchema } from "./schema-tables.ts"
import type { DiscoveredDatabaseDefinition, ResolvedDBViteConfig, ResolvedDrizzleDatabaseConfig } from "../types.ts"

const reservedSchemaExports = new Set(["default", "relations", "schema"])
const packageDir = computePackageDir(import.meta.url)

/** The generated registry types, relative to the project root. */
export const generatedDatabaseTypesFile = ".vitehub/types/database.d.ts"

function renderExportName(name: string) {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)
}

/** Imports a contribution from a generated file: absolute files relative to it, package specifiers as written. */
function contributionImportPath(file: string, contribution: ResolvedDatabaseContribution) {
  const { module } = contribution.definition
  return isAbsolute(module) ? createImportPath(file, module) : module
}

/** Renders the import of contributed tables into a generated module. */
export function renderContributionImport(file: string, contribution: ResolvedDatabaseContribution, variable: string, typeOnly = false) {
  const keyword = typeOnly ? "import type" : "import"
  const from = JSON.stringify(contributionImportPath(file, contribution))
  const exportName = contribution.definition.export
  return exportName === "default"
    ? `${keyword} ${variable} from ${from}`
    : `${keyword} { ${renderExportName(exportName)} as ${variable} } from ${from}`
}

/** Renders the import of the relations export of a contribution, when it names one. */
export function renderContributionRelationsImport(file: string, contribution: ResolvedDatabaseContribution, variable: string, typeOnly = false) {
  const keyword = typeOnly ? "import type" : "import"
  return `${keyword} { ${renderExportName(contribution.relations!)} as ${variable} } from ${JSON.stringify(contributionImportPath(file, contribution))}`
}

/**
 * Renders the merged relations of a Database: contributed relations first, then the Definition sources in layer order,
 * so the application wins a relation field.
 */
export function renderMergedRelations(database: string, schemaExpression: string, contributionVariables: readonly string[], sourceExpressions: readonly string[]) {
  return `mergeDatabaseRelations(${JSON.stringify(database)}, ${schemaExpression}, [${[...contributionVariables, ...sourceExpressions.map(source => `${source}.relations`)].join(", ")}])`
}

/** Variables of the schema sources of a Definition. One source keeps the `single` name. */
function schemaSourceVariables(definition: DiscoveredDatabaseDefinition, single: string, prefix: string) {
  return definition.schemaSources.length === 1 ? [single] : definition.schemaSources.map((_, index) => `${prefix}${index}`)
}

interface SchemaPart {
  /** Expression that evaluates to the schema object. */
  expression: string
  owner: string
  schema: LoadedDatabaseSchema
  /** Expression of the object that holds each table. Defaults to `expression`. */
  tableSources?: Map<string, string>
}

// drizzle-kit finds tables through named exports, so each table gets one.
function createTableExports(parts: SchemaPart[]) {
  let index = 0
  return parts.flatMap(part => part.schema.tableNames.flatMap((tableName) => {
    if (reservedSchemaExports.has(tableName)) {
      throw databaseErrorDiagnostics.DATABASE_RESERVED_SCHEMA_KEY({ key: tableName, owner: part.owner })
    }
    const variable = `table_${index++}`
    return [
      `const ${variable} = ${part.tableSources?.get(tableName) ?? part.expression}[${JSON.stringify(tableName)}]`,
      `export { ${variable} as ${renderExportName(tableName)} }`,
    ]
  }))
}

function renderCasingOfLastLayerThatSetsIt(sourceVariables: readonly string[]) {
  return sourceVariables.toReversed().map(variable => `${variable}.casing`).join(" ?? ")
}

function renderGeneratedDrizzleSchema(file: string, definition: DiscoveredDatabaseDefinition, parts: SchemaPart[], contributions: ResolvedDatabaseContribution[]) {
  const sourceVariables = schemaSourceVariables(definition, "databaseDefinition", "schemaSource_")
  const layered = sourceVariables.length > 1
  const relationContributions = contributions.flatMap((contribution, index) => contribution.relations ? [{ contribution, variable: `contributedRelations_${index}` }] : [])
  return [
    `import { applyDatabaseCasing } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule(packageDir, "runtime/casing")))}`,
    `import { mergeDatabaseRelations } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule(packageDir, "runtime/relations")))}`,
    ...definition.schemaSources.map((source, index) => `import ${sourceVariables[index]} from ${JSON.stringify(createImportPath(file, source.handler))}`),
    ...contributions.map((contribution, index) => renderContributionImport(file, contribution, `contributedSchema_${index}`)),
    ...relationContributions.map(({ contribution, variable }) => renderContributionRelationsImport(file, contribution, variable)),
    "",
    // Nuxt layers merge in order, so the application wins a key.
    ...layered ? [`const definitionSchema = { ${sourceVariables.map(variable => `...${variable}.schema`).join(", ")} }`] : [],
    ...createTableExports(parts),
    `export const schema = applyDatabaseCasing(${renderCasingOfLastLayerThatSetsIt(sourceVariables)}, ${parts.length > 1 ? `{ ${parts.map(part => `...${part.expression}`).join(", ")} }` : parts[0]!.expression})`,
    `export const relations = ${renderMergedRelations(definition.name, "schema", relationContributions.map(({ variable }) => variable), sourceVariables)}`,
    "export default schema",
    "",
  ].join("\n")
}

async function writeGeneratedDrizzleSchema(config: ResolvedDBViteConfig, definition: DiscoveredDatabaseDefinition, options: DatabaseTableNameOptions) {
  const file = config.generatedSchemaFilesByDatabase[definition.name]!
  const contributions = config.tableContributionsByDatabase[definition.name] ?? []
  await mkdir(dirname(file), { recursive: true })
  const [sources, loadedContributions] = await Promise.all([
    loadDefinitionSchemas(definition, options),
    Promise.all(contributions.map(async contribution => ({
      contribution,
      schema: await loadContributedDatabaseSchema(contribution, file, options),
    }))),
  ])
  // A failed contribution is intentionally omitted in non-strict mode. Its module cannot be imported by the
  // generated schema, while the fallback warning already explains that its tables are unavailable.
  // A Definition source that cannot load here stays: the host resolves its aliases and Nuxt auto-imports when it
  // imports the generated schema, and the fallback lists the keys of its literal `schema: { ... }` object.
  const activeContributions = loadedContributions.filter(item => item.schema.loaded)
  const sourceVariables = schemaSourceVariables(definition, "databaseDefinition", "schemaSource_")
  const contributed = activeContributions.map(item => item.schema)
  // Each table comes from the layer source that wins its key, so drizzle-kit sees every table once.
  const tableSources = new Map<string, string>()
  sources.forEach((source, index) => {
    for (const key of source.keys) tableSources.set(key, `${sourceVariables[index]}.schema`)
  })
  const parts: SchemaPart[] = [
    {
      expression: definition.schemaSources.length > 1 ? "definitionSchema" : "databaseDefinition.schema",
      owner: `Database Definition "${definition.handler}"`,
      schema: mergeLoadedSchemas(sources),
      tableSources,
    },
    ...activeContributions.map((item, index) => ({
      expression: `contributedSchema_${index}`,
      owner: `contributed tables ${describeDatabaseContribution(item.contribution)}`,
      schema: contributed[index]!,
    })),
  ]
  assertDistinctLoadedSchemas(definition.name, parts)
  await writeFileIfChanged(file, renderGeneratedDrizzleSchema(file, definition, parts, activeContributions.map(item => item.contribution)))
}

/**
 * Drizzle Kit connects to a Postgres Database like `vite dev`: with the URL, else with the PG* variables, else to the
 * PGlite folder. `driver: "pglite"` always uses the folder. The preamble goes before `export default`.
 */
function renderPostgresKitConfig(database: ResolvedDrizzleDatabaseConfig): { entries: string[], preamble: string[] } {
  const pglite = `{ driver: "pglite", dbCredentials: { url: ${JSON.stringify(localPgliteDir(database.name))} } }`
  if (database.driver === "pglite") return { entries: [`  ...${pglite},`], preamble: [] }
  const literal = typeof database.connection?.url === "string" ? database.connection.url.trim() : undefined
  if (literal) return { entries: ["  dbCredentials: {", `    url: ${JSON.stringify(literal)},`, "  },"], preamble: [] }
  const url = literal === undefined ? renderConfigValueExpression(database.connection?.url) : undefined
  // Without a URL, Drizzle Kit needs `host` and `database`. Its Postgres driver reads the other PG* variables.
  const server = `postgresEnv ? { dbCredentials: { host: process.env["PGHOST"], database: process.env["PGDATABASE"] } } : ${pglite}`
  return {
    entries: [`  ...(${url ? `url ? { dbCredentials: { url } } : ` : ""}${server}),`],
    preamble: [
      ...url ? [`const url = (${url})?.trim()`] : [],
      `const postgresEnv = ${JSON.stringify(postgresEnvNames)}.some(name => process.env[name]?.trim())`,
      "",
    ],
  }
}

function renderDbCredentials(database: ResolvedDrizzleDatabaseConfig) {
  if (database.dialect === "postgresql") return renderPostgresKitConfig(database).entries

  const databaseId = renderConfigValueExpression(database.cloudflare?.databaseId)
  if (database.cloudflare?.http && databaseId) {
    return [
      "  driver: \"d1-http\",",
      "  dbCredentials: {",
      "    accountId: process.env[\"CLOUDFLARE_ACCOUNT_ID\"],",
      `    databaseId: ${databaseId},`,
      "    token: process.env[\"CLOUDFLARE_API_TOKEN\"],",
      "  },",
    ]
  }

  return []
}

function hostAliases(alias: Record<string, string> | undefined): [string, string][] {
  return Object.entries(alias ?? {}).filter(([, target]) => isAbsolute(target)).map(([name, target]) => [name.replace(/\/+$/, ""), target])
}

function renderJitiAlias(alias: Record<string, string> | undefined) {
  const entries = hostAliases(alias)
  if (!entries.length) return []
  return [
    `process.env["JITI_ALIAS"] = JSON.stringify({ ...JSON.parse(process.env["JITI_ALIAS"] || "{}"), ...${JSON.stringify(Object.fromEntries(entries))} })`,
    "",
  ]
}

function renderGeneratedDrizzleConfig(file: string, config: ResolvedDBViteConfig, alias: Record<string, string> | undefined, databaseNames = config.databaseNames) {
  if (databaseNames.length > 1) {
    // One Drizzle config has one set of credentials and one migrations folder, so each Database needs its own.
    const configs = databaseNames.map(name => relative(config.rootDir, config.generatedDrizzleConfigFilesByDatabase[name]!)).join(", ")
    return renderManyDatabasesDrizzleConfig(configs)
  }
  const database = config.databases[databaseNames[0]!]!
  const sqlite = database.dialect === "sqlite" && !(database.cloudflare?.http && database.cloudflare.databaseId)
  const defaultUrl = database.name === "default" ? "file:.vitehub/data/database/sqlite.db" : `file:.vitehub/data/database/${database.name}.sqlite.db`
  return [
    ...renderJitiAlias(alias),
    ...(sqlite ? [
      "const dbCredentials = {",
      `  authToken: ${renderConfigValueExpression(database.connection?.authToken) ?? "undefined"} || undefined,`,
      `  url: ${renderConfigValueExpression(database.connection?.url) ?? "undefined"} || ${JSON.stringify(defaultUrl)},`,
      "}",
      "",
    ] : []),
    ...(database.dialect === "postgresql" ? renderPostgresKitConfig(database).preamble : []),
    "export default {",
    ...(sqlite ? [
      '  dialect: /^(?:libsql:|https?:\\/\\/|wss?:\\/\\/)/i.test(dbCredentials.url) || dbCredentials.authToken ? "turso" : "sqlite",',
      "  dbCredentials,",
    ] : [`  dialect: ${JSON.stringify(database.dialect)},`, ...renderDbCredentials(database)]),
    `  schema: ${JSON.stringify([config.generatedSchemaFilesByDatabase[database.name]!])},`,
    `  out: ${JSON.stringify(database.migrationsDir)},`,
    ...database.migrationsSchema === undefined ? [] : [`  migrations: { schema: ${JSON.stringify(database.migrationsSchema)} },`],
    "}",
    "",
  ].join("\n")
}

// The registry lists the relation parts, and `@vite-hub/database` merges them. A module augmentation cannot
// reference the exports of its module, and an `import()` would fail when only one of the two package names resolves.
function renderRelationsType(contributionTypes: readonly string[], variables: readonly string[]) {
  return `[${[...contributionTypes, ...variables.map(variable => `typeof ${variable}.relations`)].join(", ")}]`
}

function renderSchemaType(variables: string[]) {
  const [first, ...rest] = variables.map(variable => `typeof ${variable}.schema`)
  if (!first) return "{}"
  return rest.reduce((merged, next) => `Omit<${merged}, keyof ${next}> & ${next}`, first)
}

const pgliteClient = 'import("@electric-sql/pglite").PGlite'

function pgliteFallbackType(file: string) {
  try {
    createRequire(file).resolve("@electric-sql/pglite")
    return pgliteClient
  }
  catch {
    return "object"
  }
}

function postgresClientType(database: ResolvedDrizzleDatabaseConfig, definition: DiscoveredDatabaseDefinition, fallback: string | undefined) {
  if (database.driver === "pglite") return pgliteClient
  const client = database.driver === "node-postgres"
    ? 'import("pg").Pool'
    : database.driver === "drizzle-postgres" ? 'import("drizzle-orm/postgres/client").Pool' : 'import("postgres").Sql'
  if (!fallback) return client
  const url = database.connection?.url
  const fixedUrl = typeof url === "string" && url.trim() && readDatabaseDefinitionConnectionIsStatic(definition.handler)
  return fixedUrl ? client : `${client} | ${fallback}`
}

function renderGeneratedDatabaseTypes(file: string, config: ResolvedDBViteConfig, loadedContributions: ReadonlyMap<string, readonly ResolvedDatabaseContribution[]>, dev: boolean) {
  const { definitions } = config
  const variables = definitions.map((definition, index) => schemaSourceVariables(definition, `database_${index}`, `database_${index}_`))
  const imports = definitions.flatMap((definition, index) => [
    ...definition.schemaSources.map((source, sourceIndex) =>
      `import type ${variables[index]![sourceIndex]} from ${JSON.stringify(createImportPath(file, source.handler))}`),
    ...(loadedContributions.get(definition.name) ?? []).flatMap((contribution, contributionIndex) => [
      renderContributionImport(file, contribution, `contribution_${index}_${contributionIndex}`, true),
      ...contribution.relations ? [renderContributionRelationsImport(file, contribution, `contributionRelations_${index}_${contributionIndex}`, true)] : [],
    ]),
  ])
  // A later layer source replaces a key. Contributed tables never share a key with the Definition, so the
  // intersection equals the merged schema.
  const schemaType = (definition: DiscoveredDatabaseDefinition, index: number) => [
    renderSchemaType(variables[index]!),
    ...(loadedContributions.get(definition.name) ?? []).map((_, contributionIndex) => `typeof contribution_${index}_${contributionIndex}`),
  ].join(" & ")
  // Contributed relations come first and the application last, as in the generated schema module.
  const relationsType = (definition: DiscoveredDatabaseDefinition, index: number) => renderRelationsType(
    (loadedContributions.get(definition.name) ?? []).flatMap((contribution, contributionIndex) =>
      contribution.relations ? [`typeof contributionRelations_${index}_${contributionIndex}`] : []),
    variables[index]!,
  )
  const schemaDefinitionIndex = Math.max(0, definitions.findIndex(definition => definition.name === "default"))
  const fallback = dev ? pgliteFallbackType(file) : undefined
  const registryEntries = definitions.flatMap((definition, index) => {
    const database = config.databases[definition.name]
    return [
      `    ${JSON.stringify(definition.name)}: {`,
      ...(database?.dialect === "postgresql"
        ? [`      client: ${postgresClientType(database, definition, fallback)}`, "      dialect: \"postgresql\""]
        : []),
      `      relations: ${relationsType(definition, index)}`,
      `      schema: ${schemaType(definition, index)}`,
      "    },",
    ]
  })
  const registryDeclarations = ["@vite-hub/database", "vite-hub/database"].flatMap(moduleName => [
    `declare module ${JSON.stringify(moduleName)} {`,
    "  interface DatabaseRegistry {",
    ...registryEntries,
    "  }",
    "}",
    "",
  ])

  return [
    ...imports,
    "",
    `type DefaultDatabaseSchema = ${definitions.length ? schemaType(definitions[schemaDefinitionIndex]!, schemaDefinitionIndex) : "{}"}`,
    "",
    'declare module "#vitehub/database/schema" {',
    "  interface DatabaseSchema extends DefaultDatabaseSchema {}",
    "}",
    "",
    ...registryDeclarations,
    "export {}",
    "",
  ].join("\n")
}

export async function removeGeneratedDatabaseTypes(rootDir: string) {
  const generatedTypesFile = join(rootDir, generatedDatabaseTypesFile)
  await mkdir(dirname(generatedTypesFile), { recursive: true })
  await writeFileIfChanged(generatedTypesFile, "export {}\n")
}

/**
 * The nearest `tsconfig.json` of the app. A Nuxt app's `tsconfig.json` can extend `./.nuxt/tsconfig.json`, which
 * `nuxt prepare` writes after this generation runs, such as in the `postinstall` of a fresh install. That config has no
 * `paths` to inherit yet, and the host aliases come from `alias`.
 */
function readInheritedTsconfig(dir: string): ReturnType<typeof getTsconfig> {
  try {
    return getTsconfig(dir)
  }
  catch (error) {
    // get-tsconfig throws "File '<extends>' not found." for an `extends` file that does not exist.
    if (error instanceof Error && /^File '.+' not found\.$/.test(error.message)) return null
    throw error
  }
}

/**
 * Drizzle Kit 1.0.0-rc.5 loads the generated schema with jiti and takes import aliases only from the `paths` of the
 * `tsconfig.json` nearest to the schema. A Nuxt 5 root `tsconfig.json` has only project references, so a Definition
 * that imports `~~/server/tables` or `#layers/...` loads in `vite dev` but not in `vitehub database generate`. This file
 * sits beside the generated schema and configs and gives Drizzle Kit the aliases of the host. `files: []` keeps
 * TypeScript out.
 * Drizzle Kit 1.0.0-rc.6 reads the nearest `tsconfig.json` of each module instead, so the generated configs also set
 * `JITI_ALIAS`, which jiti reads when Drizzle Kit loads the schema after the config.
 */
async function writeGeneratedAliasTsconfig(dir: string, alias: Record<string, string> | undefined) {
  const file = join(dir, "tsconfig.json")
  const entries = hostAliases(alias)
  if (!entries.length) {
    await rm(file, { force: true })
    return
  }
  // Start above our own generated file, including when rewriting an existing generation.
  // The matcher preserves the base of paths inherited through extends, with or without baseUrl.
  const inherited = readInheritedTsconfig(dirname(dir))
  const matchPaths = inherited && createPathsMatcher(inherited)
  const paths: Record<string, string[]> = Object.fromEntries(
    Object.keys(inherited?.config.compilerOptions?.paths ?? {}).map(key => [key, matchPaths?.(key) ?? []]),
  )
  for (const [key, target] of entries) {
    paths[key] = [target]
    // A folder alias such as `~~` or `#layers/auth` also maps the files below it.
    if (!/\.[cm]?[jt]sx?$/.test(target)) paths[`${key}/*`] = [`${target.replace(/\/+$/, "")}/*`]
  }
  await writeFileIfChanged(file, `${JSON.stringify({ compilerOptions: { paths }, files: [] }, null, 2)}\n`)
}

async function finishArtifactWrites(writes: Promise<void>[]) {
  // Callers serialize generations on this promise, so even a failed generation must finish its sibling writes.
  for (const result of await Promise.allSettled(writes)) {
    if (result.status === "rejected") throw result.reason
  }
}

/**
 * Writes generated schemas, Drizzle configs, and types. Each Database Definition and each contribution is loaded to
 * list its tables. Contributed tables join the schema of their target Database.
 */
export async function writeGeneratedDatabaseArtifacts(config: ResolvedDBViteConfig, options: DatabaseTableNameOptions & { dev?: boolean } = {}) {
  const generatedTypesFile = join(config.rootDir, generatedDatabaseTypesFile)
  await finishArtifactWrites(config.definitions.map(definition => writeGeneratedDrizzleSchema(config, definition, options)))
  const loadedContributions = new Map<string, readonly ResolvedDatabaseContribution[]>()
  await Promise.all(config.definitions.map(async (definition) => {
    const contributions = config.tableContributionsByDatabase[definition.name] ?? []
    const loaded = await Promise.all(contributions.map(async contribution =>
      ({ contribution, schema: await loadContributedDatabaseSchema(contribution, config.generatedSchemaFilesByDatabase[definition.name]!, options) })))
    loadedContributions.set(definition.name, loaded.filter(item => item.schema.loaded).map(item => item.contribution))
  }))

  await mkdir(dirname(config.generatedDrizzleConfigFile), { recursive: true })
  await writeFileIfChanged(config.generatedDrizzleConfigFile, renderGeneratedDrizzleConfig(config.generatedDrizzleConfigFile, config, options.alias))
  await writeGeneratedAliasTsconfig(dirname(config.generatedDrizzleConfigFile), options.alias)
  await mkdir(dirname(generatedTypesFile), { recursive: true })
  await writeFileIfChanged(generatedTypesFile, renderGeneratedDatabaseTypes(generatedTypesFile, config, loadedContributions, options.dev === true))
  await finishArtifactWrites(config.databaseNames.map(async (name) => {
    const file = config.generatedDrizzleConfigFilesByDatabase[name]!
    await mkdir(dirname(file), { recursive: true })
    await writeFileIfChanged(file, renderGeneratedDrizzleConfig(file, config, options.alias, [name]))
  }))
}
