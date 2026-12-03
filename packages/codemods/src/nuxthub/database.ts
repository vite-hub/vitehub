import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join, posix } from "node:path"

import { detectStyle, end, findProperty, keyName, line, parseProgram, quoteString, start, walk } from "@vite-hub/internal/ast"
import MagicString from "magic-string"
import { glob } from "tinyglobby"

import { moduleSource } from "../shared/module-source.ts"
import { isHubCasing, rewriteTableCasing } from "./casing.ts"
import { literalValue, unwrapExpression } from "../shared/nuxt-config.ts"

import type { File } from "@babel/types"
import type { CodeStyle, Node } from "@vite-hub/internal/ast"
import type { NuxtConfigFile } from "../shared/nuxt-config.ts"
import type { FileEdit, FollowUp } from "../types.ts"
import type { Dialect, HubDatabaseOptions, StaticValue } from "./config.ts"

const scriptExtension = /\.(?:ts|mts|js|mjs)$/
const definitionFile = "server/databases/default/index.ts"

export interface SchemaMove {
  /** Old path of each moved file, by new path. */
  moved: Map<string, string>
  /** The module that holds the schema now, without extension, such as `server/databases/default/schema`. */
  schemaModule?: string
  /** Old schema module, without extension, such as `server/db/schema`. */
  oldModule?: string
  edits: FileEdit[]
  followUps: FollowUp[]
  /** The codemod wrote the Database Definition. */
  definition?: boolean
}

/** Every relative import or export source in a module, with the node that holds it. */
function relativeSources(program: File): Array<{ value: string, from: number, to: number, line: number }> {
  const sources: Array<{ value: string, from: number, to: number, line: number }> = []
  walk(program, (node) => {
    const source = moduleSource(node)
    if (source?.value.startsWith(".")) sources.push({ value: source.value, from: start(source) + 1, to: end(source) - 1, line: line(source) })
  })
  return sources
}

/** Finds the file that a relative import names, among `files`. */
function resolveIn(files: ReadonlySet<string>, from: string, specifier: string): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier))
  const stripped = base.replace(scriptExtension, "")
  for (const candidate of [base, ...["ts", "mts", "js", "mjs"].map(extension => `${stripped}.${extension}`), ...["ts", "mts", "js", "mjs"].map(extension => `${stripped}/index.${extension}`)]) {
    if (files.has(candidate)) return candidate
  }
  return undefined
}

export function relativeSpecifier(fromFile: string, toModule: string): string {
  const path = posix.relative(posix.dirname(fromFile), toModule)
  return path.startsWith(".") ? path : `./${path}`
}

/** The dialect of a NuxtHub schema file, such as `users.postgresql.ts`, like NuxtHub's `getDatabaseSchemaPathMetadata()`. */
function fileDialect(file: string): string | undefined {
  return /\.(postgresql|sqlite|mysql)\.\w+$/.exec(file)?.[1]
}

/**
 * Finds the schema files of an app or a layer as NuxtHub does: `server/db/schema.ts`, `server/db/schema.<dialect>.ts`,
 * and the top-level files of `server/db/schema/`. Files for another dialect are in `others`. Subfolders hold no schema.
 */
async function findSchemaFiles(root: string, dialect: Dialect | undefined): Promise<{ single: string[], folder: string[], others: string[] }> {
  const prefix = "server/db/schema"
  const single = await glob([`${prefix}.{ts,mts,js,mjs}`, `${prefix}.*.{ts,mts,js,mjs}`], { cwd: root })
  const folder = (await glob([`${prefix}/*.{ts,mts,js,mjs}`], { cwd: root })).sort()
  const module = (file: string) => file.replace(scriptExtension, "")
  // `schema.ts` comes before `schema.<dialect>.ts`.
  const read = single.filter(file => module(file) === prefix).concat(single.filter(file => dialect ? module(file) === `${prefix}.${dialect}` : Boolean(fileDialect(file))))
  const readFolder = folder.filter(file => !dialect || !fileDialect(file) || fileDialect(file) === dialect)
  return { single: read, folder: readFolder, others: [...single, ...folder].filter(file => !read.includes(file) && !readFolder.includes(file)) }
}

/** Finds the NuxtHub schema: `server/db/schema.ts`, `server/db/schema.<dialect>.ts`, or a `server/db/schema/` folder. */
async function findSchema(cwd: string, dialect: Dialect): Promise<{ files: string[], folder: boolean, others: string[] }> {
  const { single, folder, others } = await findSchemaFiles(cwd, dialect)
  if (folder.length) return { files: folder, folder: true, others: [...single, ...others] }
  // NuxtHub reads both files. The codemod moves one and lists the other.
  const chosen = single[0]
  return { files: chosen ? [chosen] : [], folder: false, others: [...single, ...others].filter(file => file !== chosen) }
}

/**
 * NuxtHub connects a SQLite app to Turso when `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are set, with no config. A
 * ViteHub Definition reads only its `connection`, so the codemod names the variables when an env file of the app sets
 * both. It reads only the variable names.
 */
async function usesTursoVariables(cwd: string): Promise<boolean> {
  const names = new Set<string>()
  for (const file of await glob([".env", ".env.*"], { cwd, dot: true })) {
    const code = await readFile(join(cwd, file), "utf8")
    for (const match of code.matchAll(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=/gm)) names.add(match[1]!)
  }
  return names.has("TURSO_DATABASE_URL") && names.has("TURSO_AUTH_TOKEN")
}

/**
 * Moves the NuxtHub schema to `server/databases/default/` and writes the Database Definition. Relative imports in the
 * moved files are rewritten when they point outside the moved set.
 */
export async function moveSchema(cwd: string, dialect: Dialect, options: HubDatabaseOptions = { migrationsDuringBuild: true }): Promise<SchemaMove> {
  const result: SchemaMove = { moved: new Map(), edits: [], followUps: [] }
  const skipped = () => {
    const value = (item: StaticValue) => item.kind === "env" ? `process.env[${JSON.stringify(item.name)}]` : JSON.stringify(item.value)
    if (options.casing) result.followUps.push(casingFollowUp(options.casing, dialect, definitionFile, "No Definition was generated."))
    if (options.hyperdriveId) result.followUps.push({ file: definitionFile, message: `No Definition was generated. Move hub.db.connection.hyperdriveId to cloudflare.hyperdriveId: ${value(options.hyperdriveId)} in your Database Definition. Keep cloudflare.binding: "POSTGRES" or rename the Hyperdrive binding to HYPERDRIVE.` })
    if (options.migrationsSchema) result.followUps.push({ file: definitionFile, message: `No Definition was generated. Move hub.db.migrationsSchema to migrationsSchema: ${JSON.stringify(options.migrationsSchema)} in your Database Definition.` })
    if (options.d1Http) result.followUps.push({ file: definitionFile, message: `No Definition was generated. Move hub.db.driver: "d1-http" to cloudflare: { http: true, databaseId: ${options.d1Http.databaseId ? value(options.d1Http.databaseId) : "process.env.CLOUDFLARE_D1_DATABASE_ID"} } in your Database Definition. Rename NUXT_HUB_CLOUDFLARE_ACCOUNT_ID to CLOUDFLARE_ACCOUNT_ID, NUXT_HUB_CLOUDFLARE_API_TOKEN to CLOUDFLARE_API_TOKEN, and NUXT_HUB_CLOUDFLARE_DATABASE_ID to CLOUDFLARE_D1_DATABASE_ID if using the implicit ID.` })
    return result
  }
  const schema = await findSchema(cwd, dialect)
  for (const other of schema.others) {
    result.followUps.push({ file: other, message: `The codemod moved the ${dialect} schema only and left this file. Move it to server/databases/default/ by hand if the app uses it.` })
  }
  if (!schema.files.length) {
    result.followUps.push({ file: "server/db", message: `The codemod found no schema in server/db/. Write the Drizzle tables in a Database Definition at ${definitionFile} with defineDatabase({ schema }) from "vite-hub/database".` })
    return skipped()
  }
  const [existingDefinition] = await glob(["server/databases/default.{ts,mts,js,mjs}", "server/databases/default/index.{ts,mts,js,mjs}"], { cwd })
  if (existingDefinition) {
    result.followUps.push({ file: existingDefinition, message: `${existingDefinition} already exists, so the codemod did not move the schema in ${schema.files.join(", ")}. Add its tables to this Definition by hand.` })
    return skipped()
  }
  const targetOf = (file: string) => schema.folder
    ? file.replace(/^server\/db\/schema\//, "server/databases/default/schema/")
    : file.replace(/^server\/db\/schema(?:\.\w+)?\.(\w+)$/, "server/databases/default/schema.$1")
  const targets = schema.files.map(targetOf)
  const taken = targets.find(target => existsSync(join(cwd, target)))
  if (taken) {
    result.followUps.push({ file: taken, message: `${taken} already exists, so the codemod did not move the schema. Move it to server/databases/default/ and write ${definitionFile} by hand.` })
    return skipped()
  }
  const oldFiles = new Set(schema.files)
  const allFiles = new Set(await glob(["**/*.{ts,mts,js,mjs}"], { cwd, ignore: ["**/node_modules/**", "**/.nuxt/**", "**/.output/**"] }))
  let style: CodeStyle = { quote: "\"", semicolons: false, indent: "  " }
  const casing = isHubCasing(options.casing) ? options.casing : undefined
  if (options.casing && !casing) result.followUps.push(casingFollowUp(options.casing, dialect, definitionFile, "The codemod cannot rewrite this casing."))
  for (const [index, file] of schema.files.entries()) {
    const target = targets[index]!
    const code = await readFile(join(cwd, file), "utf8")
    const output = new MagicString(code)
    try {
      const program = parseProgram(code, { typescript: !/\.m?js$/.test(file) })
      if (index === 0) style = detectStyle(code, program)
      walk(program, (node) => {
        if (node.type !== "ImportDeclaration" || !["drizzle-orm", "drizzle-orm/relations"].includes(node.source.value)) return
        if (!node.specifiers.some(specifier => specifier.type === "ImportSpecifier" && keyName(specifier.imported) === "relations")) return
        result.followUps.push({ file: target, line: line(node), message: `Drizzle 1.0 replaces relations() with defineRelations(schema, r => ({ ... })). Rewrite these relations, pass the result as relations to defineDatabase() in ${definitionFile}, and update db.query calls to Drizzle 1.0's relational query syntax.` })
      })
      for (const source of relativeSources(program)) {
        const resolved = resolveIn(allFiles, file, source.value)
        if (!resolved) {
          result.followUps.push({ file: target, line: source.line, message: `The codemod cannot find "${source.value}". Check this import after the move from ${file}.` })
          continue
        }
        if (oldFiles.has(resolved)) continue
        if (casing) result.followUps.push(casingFollowUp(casing, dialect, target, `The codemod did not move ${resolved}. If it declares tables,`, source.line))
        const extension = scriptExtension.exec(source.value)?.[0] ?? ""
        const module = extension ? resolved : resolved.replace(scriptExtension, "").replace(/\/index$/, "")
        const moved = relativeSpecifier(target, module)
        if (moved !== source.value) output.overwrite(source.from, source.to, moved)
      }
      if (casing) {
        const { unhandled, columns } = rewriteTableCasing(code, program, output, casing, style)
        for (const at of unhandled) {
          result.followUps.push(casingFollowUp(casing, dialect, target, "The codemod cannot rewrite this reference.", at))
        }
        for (const [at, names] of columns) {
          for (const [key, legacy] of names) {
            result.followUps.push({ file: target, line: at, message: `Drizzle 1.0 changes how hub.db.casing handles the key ${JSON.stringify(key)}. If this is an implicitly named column, set its SQL name to ${JSON.stringify(legacy)} to keep the existing name.` })
          }
        }
      }
    }
    catch {
      result.followUps.push({ file: target, message: `The codemod could not parse this schema file, so it did not check its relative imports after the move from ${file}.` })
      if (options.casing) result.followUps.push(casingFollowUp(options.casing, dialect, target, "The codemod could not parse this schema file."))
    }
    result.edits.push({ path: file, before: code, after: null }, { path: target, before: undefined, after: output.toString() })
    result.moved.set(target, file)
  }
  const extension = /\.m?js$/.test(schema.files[0]!) ? "js" : "ts"
  if (schema.folder) {
    result.schemaModule = "server/databases/default/schema"
    result.oldModule = "server/db/schema"
    const existingIndex = targets.find(target => /^server\/databases\/default\/schema\/index\.\w+$/.test(target))
    const aggregate = existingIndex ? `server/databases/default/schema.${extension}` : `server/databases/default/schema/index.${extension}`
    if (existsSync(join(cwd, aggregate))) {
      // No files have been written: abort the plan rather than overwrite a user's module.
      return { moved: new Map(), edits: [], followUps: [{ file: aggregate, message: "The aggregate schema module already exists. Combine every server/db/schema/ module there by hand before moving the schema." }] }
    }
    const exports = targets.map(target => `export * from ${quoteString(relativeSpecifier(aggregate, target.replace(scriptExtension, "")), style)}${style.semicolons ? ";" : ""}`)
    result.edits.push({ path: aggregate, before: undefined, after: `${exports.join("\n")}\n` })
    if (existingIndex) result.followUps.push({ file: aggregate, message: `The aggregate exports every discovered schema file, including the existing index. Check for conflicting export names and resolve any ambiguity before ${dialect === "postgresql" ? "running migrations" : "generating the baseline"}.` })
  }
  else {
    result.schemaModule = "server/databases/default/schema"
    result.oldModule = schema.files[0]!.replace(scriptExtension, "")
  }
  const semicolon = style.semicolons ? ";" : ""
  const tursoVariables = dialect === "sqlite" && await usesTursoVariables(cwd)
  const turso = tursoVariables && !options.d1Http
  if (tursoVariables && options.d1Http) result.followUps.push({ file: definitionFile, message: "The codemod preserved the explicit D1 HTTP resource. Env files also declare TURSO_DATABASE_URL and TURSO_AUTH_TOKEN. If both are truthy in the active environment, NuxtHub selected Turso instead; replace cloudflare with connection: { url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN } to keep that deployment on Turso." })
  if (turso) result.followUps.push({ file: definitionFile, message: "An env file of the app sets TURSO_DATABASE_URL and TURSO_AUTH_TOKEN, which NuxtHub read on its own. The codemod set connection to these variables. Without them, the Database uses the local SQLite file." })
  const indent = style.indent
  const value = (item: StaticValue) => item.kind === "env" ? (/^[A-Za-z_$][\w$]*$/.test(item.name) ? `process.env.${item.name}` : `process.env[${quoteString(item.name, style)}]`) : quoteString(item.value, style)
  const cloudflare: string[] = []
  if (dialect === "postgresql" && options.hyperdriveId) {
    cloudflare.push(`hyperdriveId: ${value(options.hyperdriveId)}`)
    result.followUps.push({ file: definitionFile, message: "NuxtHub named the Hyperdrive binding POSTGRES. ViteHub adds a binding named HYPERDRIVE. Remove a POSTGRES Hyperdrive binding from your Wrangler config, or set cloudflare.binding: \"POSTGRES\" here to keep the name. See https://vitehub.dev/docs/database/hosts#use-postgres." })
  }
  if (options.d1Http && !turso) {
    cloudflare.push(`databaseId: ${options.d1Http.databaseId ? value(options.d1Http.databaseId) : "process.env.CLOUDFLARE_D1_DATABASE_ID"}`, "http: true")
    const renames = ["NUXT_HUB_CLOUDFLARE_ACCOUNT_ID to CLOUDFLARE_ACCOUNT_ID", "NUXT_HUB_CLOUDFLARE_API_TOKEN to CLOUDFLARE_API_TOKEN", ...(options.d1Http.databaseId ? [] : ["NUXT_HUB_CLOUDFLARE_DATABASE_ID to CLOUDFLARE_D1_DATABASE_ID"])]
    result.followUps.push({ file: definitionFile, message: `NuxtHub's d1-http driver became cloudflare.http: true. Rename the variables in your env files and on each host: ${renames.join(", ")}. See https://vitehub.dev/docs/database/hosts#use-cloudflare-d1-over-http.` })
  }
  const definition = [
    `import { defineDatabase } from ${quoteString("vite-hub/database", style)}${semicolon}`,
    `import * as schema from ${quoteString("./schema", style)}${semicolon}`,
    "",
    "export default defineDatabase({",
    ...(dialect === "postgresql" ? [`${indent}dialect: ${quoteString("postgresql", style)},`] : []),
    ...(dialect === "postgresql" && options.migrationsSchema ? [`${indent}migrationsSchema: ${quoteString(options.migrationsSchema, style)},`] : []),
    ...(cloudflare.length ? [`${indent}cloudflare: {`, ...cloudflare.map(entry => `${indent}${indent}${entry},`), `${indent}},`] : []),
    // NuxtHub reads these variables, in this order, when hub.db sets no URL.
    ...(dialect === "postgresql" ? [`${indent}connection: {`, `${indent}${indent}url: process.env.POSTGRES_URL || process.env.POSTGRESQL_URL || process.env.DATABASE_URL,`, `${indent}},`] : []),
    ...(turso
      ? [
          `${style.indent}connection: {`,
          `${style.indent}${style.indent}url: process.env.TURSO_DATABASE_URL || undefined,`,
          `${style.indent}${style.indent}authToken: process.env.TURSO_AUTH_TOKEN,`,
          `${style.indent}},`,
        ]
      : []),
    `${style.indent}schema,`,
    `})${semicolon}`,
    "",
  ].join("\n")
  result.edits.push({ path: definitionFile, before: undefined, after: definition })
  result.definition = true
  return result
}

const nuxthubMarker = "-- nuxthub:no-transaction"
const vitehubMarker = "-- vitehub:no-transaction"

/**
 * Moves NuxtHub's marker to ViteHub's. NuxtHub accepts it after other comment lines, and ViteHub reads only the first
 * non-blank line, so the marker moves to the top. Returns undefined for a file without the marker.
 */
export function rewriteNoTransactionMarker(sql: string): string | undefined {
  const lines = sql.split("\n")
  for (const [index, text] of lines.entries()) {
    const trimmed = text.trim()
    if (!trimmed) continue
    if (!trimmed.startsWith("--")) return undefined
    if (trimmed !== nuxthubMarker) continue
    const firstLine = lines.findIndex(entry => entry.trim())
    if (index === firstLine) return [...lines.slice(0, index), text.replace(nuxthubMarker, vitehubMarker), ...lines.slice(index + 1)].join("\n")
    return [vitehubMarker, ...lines.slice(0, index), ...lines.slice(index + 1)].join("\n")
  }
  return undefined
}

export interface MigrationsMove {
  edits: FileEdit[]
  followUps: FollowUp[]
  /** The number of NuxtHub Postgres migrations that the codemod found. */
  files: number
  /** The codemod moved them to the migrations folder of the Definition. */
  moved: boolean
}

const migrationsTarget = "server/databases/default/migrations"

async function findPostgresMigrations(cwd: string): Promise<{ sql: Map<string, string>, meta: string[] }> {
  const root = "server/db/migrations"
  const sql = new Map<string, string>()
  for (const file of (await glob(["postgresql/*.sql"], { cwd: join(cwd, root) })).sort()) sql.set(posix.basename(file), `${root}/${file}`)
  for (const file of (await glob(["*.sql"], { cwd: join(cwd, root) })).sort()) {
    const dialect = /\.(postgresql|sqlite|mysql)\.sql$/.exec(file)?.[1]
    if (dialect && dialect !== "postgresql") continue
    const name = dialect ? file.replace(/\.postgresql\.sql$/, ".sql") : file
    if (!dialect && sql.has(name)) continue
    sql.set(name, `${root}/${file}`)
  }
  const meta = (await glob(["postgresql/meta/*.json"], { cwd: join(cwd, root) })).sort().map(file => `${root}/${file}`)
  return { sql, meta }
}

/**
 * Moves NuxtHub's Postgres migrations to the migrations folder of the Definition, so `vitehub database up` can give each
 * one its own folder. Like NuxtHub's `getDatabaseMigrationFiles()`, it takes `postgresql/*.sql`, `*.postgresql.sql`, and
 * the files without a dialect that no Postgres file replaces. The file names keep the names that `_hub_migrations` lists, and the Drizzle Kit 0.x journal comes
 * along so the folders keep their timestamps. Without a generated Definition, the files stay and the report lists them.
 */
export async function movePostgresMigrations(cwd: string, definition: boolean): Promise<MigrationsMove> {
  const result: MigrationsMove = { edits: [], followUps: [], files: 0, moved: false }
  const { sql, meta } = await findPostgresMigrations(cwd)
  if (!sql.size) return result
  result.files = sql.size
  const marked: string[] = []
  const occupied = existsSync(join(cwd, migrationsTarget)) && (await glob(["**/*"], { cwd: join(cwd, migrationsTarget) })).length > 0
  if (!definition || occupied) {
    for (const file of sql.values()) {
      if (rewriteNoTransactionMarker(await readFile(join(cwd, file), "utf8")) !== undefined) marked.push(file)
    }
    result.followUps.push({ file: [...sql.values()][0], message: `${occupied ? `${migrationsTarget}/ already has files` : "No Definition was generated"}, so the codemod did not move NuxtHub's Postgres migrations. SQL left in place: ${[...sql.values()].join(", ")}.${meta.length ? ` Drizzle metadata left in place: ${meta.join(", ")}.` : ""}` })
    if (marked.length) result.followUps.push({ file: marked[0], message: `Replace \`${nuxthubMarker}\` with \`${vitehubMarker}\` in ${marked.join(", ")}. Put the new marker on the first line of each migration.` })
    return result
  }
  for (const [name, file] of sql) {
    const code = await readFile(join(cwd, file), "utf8")
    const rewritten = rewriteNoTransactionMarker(code)
    if (rewritten !== undefined) marked.push(`${migrationsTarget}/${name}`)
    result.edits.push({ path: file, before: code, after: null }, { path: `${migrationsTarget}/${name}`, before: undefined, after: rewritten ?? code })
  }
  for (const file of meta) {
    const code = await readFile(join(cwd, file), "utf8")
    result.edits.push({ path: file, before: code, after: null }, { path: `${migrationsTarget}/meta/${posix.basename(file)}`, before: undefined, after: code })
  }
  result.moved = true
  if (marked.length) result.followUps.push({ file: marked[0], message: `The codemod replaced \`${nuxthubMarker}\` with \`${vitehubMarker}\` in ${marked.join(", ")}. ViteHub runs these files outside a transaction, statement by statement. They need a session connection, not a transaction-mode pooler such as PgBouncer.` })
  return result
}

/** The local layers of the app: each `layers/*` folder and each relative path in `extends`. */
async function localLayers(cwd: string, config: NuxtConfigFile): Promise<string[]> {
  const layers = (await glob(["layers/*/"], { cwd, onlyDirectories: true })).map(layer => layer.replace(/\/$/, ""))
  const extendsProperty = findProperty(config.root, "extends")
  const value = extendsProperty && unwrapExpression(extendsProperty.value)
  const entries: Node[] = value?.type === "ArrayExpression" ? value.elements.filter(element => element !== null) : value ? [value] : []
  for (const entry of entries) {
    const path = literalValue(entry.type === "ArrayExpression" && entry.elements[0] ? entry.elements[0] : entry)
    if (typeof path === "string" && /^\.\.?\//.test(path)) layers.push(posix.normalize(path).replace(/\/$/, ""))
  }
  return [...new Set(layers)]
}

/**
 * NuxtHub merged `server/db/schema*` of every layer into one Database. The codemod moves only the app schema, so it lists
 * the schema files of each local layer.
 */
export async function findLayerSchemas(cwd: string, config: NuxtConfigFile, dialect: Dialect, casing?: string): Promise<FollowUp[]> {
  const followUps: FollowUp[] = []
  for (const layer of await localLayers(cwd, config)) followUps.push(...await layerSchemaFollowUps(join(cwd, layer), layer, layer, dialect, casing))
  return followUps
}

/** The schema follow-ups of one layer. `layer` is its path from the app, and `name` is how the report names it. */
export async function layerSchemaFollowUps(directory: string, layer: string, name: string, dialect: Dialect | undefined, casing?: string): Promise<FollowUp[]> {
  const { single, folder } = await findSchemaFiles(directory, dialect)
  const files = [...single, ...folder].map(file => posix.join(layer, file))
  if (!files.length) return []
  return [
    {
      file: files[0]!,
      message: `${dialect ? "NuxtHub merged the schema" : "Check the schema"} of the layer ${name} ${dialect ? "into the app Database" : "for the app Database"}: ${files.join(", ")}. ${dialect ? "" : "Check the inherited database dialect and casing before you move the schema. "}ViteHub does not read server/db/ in a layer. Export these tables from ${layer}/server/databases/default.ts with defineDatabase({ schema }), and ViteHub merges them into the app Database. See https://vitehub.dev/docs/database/layers-and-packages#tables-from-nuxt-layers.`,
    },
    ...(dialect && casing ? [casingFollowUp(casing, dialect, files[0]!, `The codemod did not move the schema of the layer ${name}.`)] : []),
  ]
}

function casingFollowUp(casing: string, dialect: Dialect, file: string, reason: string, at?: number): FollowUp {
  const helper = casing === "camelCase" ? "camelCase" : "snakeCase"
  return {
    file,
    ...(at === undefined ? {} : { line: at }),
    message: `${reason} hub.db.casing was "${casing}", and Drizzle 1.0 sets casing per table, so declare its tables with ${helper}.table() from drizzle-orm/${dialect === "postgresql" ? "pg-core" : "sqlite-core"}. Without it, the column names change. See https://vitehub.dev/docs/database/configure#name-columns-in-snake_case.`,
  }
}
