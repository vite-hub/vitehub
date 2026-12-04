import { end, findProperty, indentAt, keyName, line, quoteString, start } from "@vite-hub/internal/ast"

import { addViteHubOptions, ConfigEditor, createLineResolver, planHost, useViteHubModule } from "../shared/config-editor.ts"
import { findModuleEntry, literalValue, staticOptionsObject, unwrapExpression } from "../shared/nuxt-config.ts"
import { codemodError } from "../error-diagnostics.ts"

import type { ObjectExpression, ObjectProperty } from "@babel/types"
import type { CodeStyle, Node } from "@vite-hub/internal/ast"
import type { DefaultHost } from "../shared/config-editor.ts"
import type { NuxtConfigFile } from "../shared/nuxt-config.ts"
import type { FollowUp } from "../types.ts"
import type { RedisKVSource } from "./kv-env.ts"
import type { CloudflareResourceOptions } from "./wrangler.ts"

export const moduleName = "@nuxthub/core"

export type Dialect = "sqlite" | "postgresql"

/** The NuxtHub features that the app turns on, read from `hub`. */
export interface HubFeatures {
  database?: Dialect
  kv: boolean
  blob: boolean
  cache: boolean
}

/** A message about one `hub` option, placed on a `vitehub` key after the edit. */
interface ConfigNote {
  /** Path under `vitehub` in the edited config, such as `["kv"]`. */
  path: string[]
  at?: string[]
  message: string
}

/** NuxtHub's KV used Redis: `hub.kv` set the `redis` driver, or the app has a Redis variable that NuxtHub read on its own. */
type RedisKV =
  | { from: "driver", options: string, otherOptions: boolean }
  | { from: "env", source: RedisKVSource }

interface HubPlan {
  features: HubFeatures
  notes: ConfigNote[]
  bindings: FeatureBindings
  redisKV?: RedisKV
  env: EnvHub[]
}

interface EnvHub {
  scope: string[]
  notes: ConfigNote[]
  moved?: { features: HubFeatures, property: ObjectProperty, hub: ObjectExpression, options: Array<[string, string]> }
}

/** Only bindings proven by the original options may select an existing resource. */
export type FeatureBindings = Partial<Record<"database" | "kv" | "cache" | "blob", string>>

const featureKeys = ["kv", "blob", "cache"] as const

const droppedKeys: Record<string, string> = {
  dir: ".dir set the local data folder. ViteHub keeps local data in .vitehub/data/. Set dataDir under vitehub to keep another folder.",
  hosting: ".hosting chose the host. ViteHub reads vitehub.host instead.",
}

function optionText(config: NuxtConfigFile, node: Node): string {
  return config.code.slice(start(node), end(node)).replace(/\s+/g, " ")
}

/** A `hub.db` value that the Database Definition can repeat: a string, or `process.env.NAME`. */
export type StaticValue = { kind: "literal", value: string } | { kind: "env", name: string }

/** The `hub.db` options that the codemod moves to the Database Definition or turns into follow-ups. */
export interface HubDatabaseOptions {
  /** NuxtHub's `connection.hyperdriveId` for Postgres. */
  hyperdriveId?: StaticValue
  /** NuxtHub's `driver: 'd1-http'`, with its `connection.databaseId`. */
  d1Http?: { databaseId?: StaticValue }
  /** NuxtHub's Drizzle `casing`. The codemod moves it to each table, as Drizzle 1.0 sets casing per table. */
  casing?: string
  /** NuxtHub applied migrations during the build, the `applyMigrationsDuringBuild` default. */
  migrationsDuringBuild: boolean
  /** NuxtHub's Postgres `migrationsSchema`, the schema that holds `_hub_migrations`. */
  migrationsSchema?: string
}

function staticValue(node: Node): StaticValue | undefined {
  const literal = literalValue(node)
  if (typeof literal === "string" && literal) return { kind: "literal", value: literal }
  const value = unwrapExpression(node)
  if (value.type !== "MemberExpression" || value.object.type !== "MemberExpression") return undefined
  const { object } = value
  if (object.computed || object.object.type !== "Identifier" || object.object.name !== "process" || keyName(object.property) !== "env") return undefined
  const name = keyName(value.property, value.computed)
  return name ? { kind: "env", name } : undefined
}

/** Reads the `hub.db` options that the codemod handles. `consumed` holds the properties that need no note. */
function readDatabaseObject(object: ObjectExpression, dialect: Dialect): { options: HubDatabaseOptions, consumed: Set<Node> } {
  const options: HubDatabaseOptions = { migrationsDuringBuild: true }
  const consumed = new Set<Node>()
  const property = (name: string) => findProperty(object, name)
  const casing = property("casing")
  if (casing && typeof literalValue(casing.value) === "string") {
    options.casing = String(literalValue(casing.value))
    consumed.add(casing)
  }
  const migrations = property("applyMigrationsDuringBuild")
  if (migrations && typeof literalValue(migrations.value) === "boolean") {
    options.migrationsDuringBuild = literalValue(migrations.value) === true
    consumed.add(migrations)
  }
  const migrationsSchema = dialect === "postgresql" ? property("migrationsSchema") : undefined
  const schema = migrationsSchema && literalValue(migrationsSchema.value)
  if (migrationsSchema && typeof schema === "string" && schema.trim()) {
    options.migrationsSchema = schema
    consumed.add(migrationsSchema)
  }
  const driver = property("driver")
  const d1Http = dialect === "sqlite" && driver !== undefined && literalValue(driver.value) === "d1-http"
  if (d1Http) consumed.add(driver)
  const connectionProperty = property("connection")
  const connection = connectionProperty && staticOptionsObject(connectionProperty.value)
  if (d1Http) options.d1Http = {}
  // Only the ids move to the Definition. Other connection options keep the note.
  let moved = 0
  for (const entry of connection?.properties ?? []) {
    if (entry.type !== "ObjectProperty") continue
    const key = keyName(entry.key, entry.computed)
    const value = staticValue(entry.value)
    if (value && key === "hyperdriveId" && dialect === "postgresql") options.hyperdriveId = value
    else if (value && key === "databaseId" && options.d1Http) options.d1Http.databaseId = value
    else continue
    moved++
  }
  if (connectionProperty && connection && moved === connection.properties.length) consumed.add(connectionProperty)
  return { options, consumed }
}

/** Reads the `hub.db` options that the Database Definition and the follow-ups need. */
export function readDatabaseOptions(config: NuxtConfigFile, dialect: Dialect): HubDatabaseOptions {
  const hubProperty = findProperty(config.root, "hub")
  const hub = hubProperty && staticOptionsObject(hubProperty.value)
  const db = hub && (findProperty(hub, "db") ?? findProperty(hub, "database"))
  const object = db && unwrapExpression(db.value)
  return object?.type === "ObjectExpression" ? readDatabaseObject(object, dialect).options : { migrationsDuringBuild: true }
}

function readDatabase(config: NuxtConfigFile, value: Node, notes: ConfigNote[], name: string, rootFeatures?: HubFeatures): Dialect | undefined {
  const inherited = rootFeatures?.database ?? "sqlite"
  const literal = literalValue(value)
  if (literal === false) return undefined
  if (literal === true) return inherited
  if (literal === "sqlite" || literal === "postgresql") return literal
  if (literal === "mysql") throw codemodError(`${name}.db is "mysql". ViteHub does not support MySQL, so keep NuxtHub or Drizzle for this app.`)
  const object = unwrapExpression(value)
  if (object.type !== "ObjectExpression") {
    notes.push({ path: ["database"], message: `${name}.db is ${optionText(config, value)}, which the codemod cannot read. It set database: true for SQLite. Check the dialect and the connection.` })
    return "sqlite"
  }
  const dialectProperty = findProperty(object, "dialect")
  const dialect = (dialectProperty ? readDatabase(config, dialectProperty.value, notes, name, rootFeatures) : undefined) ?? inherited
  const consumed = rootFeatures ? new Set<Node>() : readDatabaseObject(object, dialect).consumed
  const migrationsDirs = dialect === "postgresql" ? findProperty(object, "migrationsDirs") : undefined
  const migrationsSchema = dialect === "postgresql" ? findProperty(object, "migrationsSchema") : undefined
  const others = object.properties.filter(property => property !== dialectProperty && property !== migrationsDirs && property !== migrationsSchema && !consumed.has(property))
  if (migrationsDirs) notes.push({ path: ["database"], message: `Check the SQL and Drizzle metadata in ${name}.db.migrationsDirs (${optionText(config, migrationsDirs)}). Preserve that history in the migrations folder of your Database Definition.` })
  if (migrationsSchema && !consumed.has(migrationsSchema)) notes.push({ path: ["database"], message: `${name}.db.migrationsSchema was ${optionText(config, migrationsSchema.value)}. Before running any migration commands or starting the app, set migrationsSchema in the Database Definition to a string literal with the name of the schema that contains _hub_migrations. Check the schema for each deployment.` })
  if (others.length) {
    notes.push({ path: ["database"], message: `${name}.db also set ${others.map(property => optionText(config, property)).join(", ")}. ViteHub reads the connection, the Cloudflare binding, and the Drizzle options from server/databases/default/index.ts${rootFeatures ? ", which is the same in every environment" : ""}. Move them there by hand. See https://vitehub.dev/docs/database/configure.` })
  }
  return dialect
}

function featureNote(config: NuxtConfigFile, feature: (typeof featureKeys)[number], value: Node, name: string): ConfigNote {
  return { path: [feature], message: `${name}.${feature} was ${optionText(config, value)}. The codemod set ${feature}: true, which uses the default driver of the host. NuxtHub and ViteHub name drivers differently, so set the driver options under vitehub.${feature} by hand. See https://vitehub.dev/docs/${feature === "cache" ? "compare/nuxthub#keep-the-cache" : feature}.` }
}

function readHubObject(config: NuxtConfigFile, hub: ObjectExpression | undefined, name: string, redisSource?: RedisKVSource, rootFeatures?: HubFeatures) {
  const features: HubFeatures = { kv: false, blob: false, cache: false }
  const bindings: FeatureBindings = { database: "DB" }
  const notes: ConfigNote[] = []
  const off: string[] = []
  let redisKV: RedisKV | undefined
  for (const property of hub?.properties ?? []) {
    if (property.type !== "ObjectProperty") {
      notes.push({ path: [], message: `${name} has ${optionText(config, property)}, which the codemod cannot read. Move what it sets under vitehub by hand.` })
      continue
    }
    const key = keyName(property.key, property.computed)
    if (key === "db" || key === "database") {
      features.database = readDatabase(config, property.value, notes, name, rootFeatures)
      if (!features.database) off.push("database")
      continue
    }
    const feature = featureKeys.find(name => name === key)
    if (feature) {
      const literal = literalValue(property.value)
      if (literal === false) {
        off.push(feature)
        continue
      }
      features[feature] = true
      const options = staticOptionsObject(property.value)
      if (literal === true) bindings[feature] = feature.toUpperCase()
      else if (options) {
        const binding = findProperty(options, "binding")
        const driver = findProperty(options, "driver")
        const expectedDriver = "cloudflare"
        if (!driver || literalValue(driver.value) === expectedDriver) {
          const value = binding ? literalValue(binding.value) : feature.toUpperCase()
          if (typeof value === "string" && value) bindings[feature] = value
        }
      }
      const kvDriver = feature === "kv" && options ? findProperty(options, "driver") : undefined
      if (!rootFeatures && options && kvDriver && literalValue(kvDriver.value) === "redis") {
        redisKV = { from: "driver", options: optionText(config, property.value), otherOptions: options.properties.length > 1 }
      }
      else if (feature === "kv" && literal === true && redisSource) redisKV = { from: "env", source: redisSource }
      else if (literal !== true) notes.push(featureNote(config, feature, property.value, name))
      continue
    }
    notes.push({ path: [], message: key && droppedKeys[key] ? `${name}${droppedKeys[key]} The codemod dropped it.` : `${name}.${key ?? optionText(config, property.key)} has no ViteHub option. The codemod dropped it.` })
  }
  return { features, notes, bindings, redisKV, off }
}

function environmentScopes(root: ObjectExpression): Array<{ scope: string[], value?: Node }> {
  return root.properties.flatMap((item) => {
    const name = item.type === "ObjectProperty" ? keyName(item.key, item.computed) : undefined
    if (item.type !== "ObjectProperty" || !name?.startsWith("$")) return []
    const object = unwrapExpression(item.value)
    if (name !== "$env" || object.type !== "ObjectExpression") return [{ scope: [name], value: object }]
    return object.properties.flatMap((entry) => {
      const key = entry.type === "ObjectProperty" ? keyName(entry.key, entry.computed) : undefined
      return entry.type === "ObjectProperty" && key !== undefined ? { scope: [name, key], value: unwrapExpression(entry.value) } : { scope: [name] }
    })
  })
}

export function hasHubSetting(root: ObjectExpression): boolean {
  return Boolean(findProperty(root, "hub")) || environmentScopes(root).some(({ value }) =>
    value?.type === "ObjectExpression" && findProperty(value, "hub") !== undefined,
  )
}

function readEnvHubs(config: NuxtConfigFile, root: HubFeatures, redisSource?: RedisKVSource): EnvHub[] {
  return environmentScopes(config.root).flatMap(({ scope, value }): EnvHub[] => {
    const scopeName = scope.join(".")
    const object = value?.type === "ObjectExpression" ? value : undefined
    const property = object && findProperty(object, "hub")
    const opaque = !object || !staticOptionsObject(object)
    if (!object || !property) {
      return opaque ? [{ scope, notes: [{ path: [], at: scope, message: `${scopeName} has settings the codemod cannot read. Check for legacy hub options and move them to vitehub by hand.` }] }] : []
    }
    const name = `${scopeName}.hub`
    const hub = unwrapExpression(property.value)
    const kept = hub.type !== "ObjectExpression" ? "it is an expression" : findProperty(object, "vitehub") ? `${scopeName} has vitehub too` : opaque ? `the codemod cannot rule out existing ${scopeName}.vitehub settings` : undefined
    if (kept || hub.type !== "ObjectExpression") {
      return [{ scope, notes: [{ path: [], at: [...scope, "hub"], message: `${name} is still in ${config.fileName}, because ${kept}. ViteHub does not read it. Move its options to ${scopeName}.vitehub by hand, as the codemod did for hub.` }] }]
    }
    const { features, notes, off, redisKV } = readHubObject(config, hub, name, redisSource, root)
    if (redisKV?.from === "env") {
      const { source } = redisKV
      const url = source.variable === "KV_URL" ? ", url: 'env:KV_URL'" : ""
      notes.push({ path: ["kv"], message: `${name}.kv was true, and ${source.file} references ${source.variable}, which NuxtHub can use to select Redis. If this environment used Redis, keep it before deploying by setting ${scopeName}.vitehub.kv to { driver: 'redis'${url} } on a host that supports Redis. See https://vitehub.dev/docs/kv/configure.` })
    }
    const options = (["database", ...featureKeys] as const).flatMap((key): Array<[string, string]> => features[key] ? [[key, "true"]] : off.includes(key) ? [[key, "false"]] : [])
    return [{ scope, moved: { features, property, hub, options }, notes: notes.map(note => ({ ...note, at: [...scope, "vitehub"] })) }]
  })
}

/** Reads `hub` into features, at the root and under Nuxt environment keys such as `$production`. Options that do not map 1:1 become notes. */
export function readHub(config: NuxtConfigFile, redisSource?: RedisKVSource): HubPlan {
  const hubProperty = findProperty(config.root, "hub")
  const value = hubProperty ? unwrapExpression(hubProperty.value) : undefined
  if (value && value.type !== "ObjectExpression") {
    throw codemodError(`${config.fileName} sets hub to an expression. Make it an object literal, then run the codemod again.`)
  }
  const { features, notes, bindings, redisKV } = readHubObject(config, value, "hub", redisSource)
  return { features, notes, bindings, redisKV, env: readEnvHubs(config, features, redisSource) }
}

export function appFeatures(plan: HubPlan): HubFeatures {
  const all = { ...plan.features }
  for (const { moved } of plan.env) {
    if (!moved) continue
    const { features } = moved
    all.database ??= features.database
    for (const feature of featureKeys) all[feature] ||= features[feature]
  }
  return all
}

/** Replaces a `hub` property with `vitehub` in place, so the options keep their place in the file. */
function replaceHub(editor: ConfigEditor, config: NuxtConfigFile, property: ObjectProperty, hub: ObjectExpression, entries: ReadonlyArray<readonly [string, string]>): void {
  const outer = indentAt(config.code, start(property))
  const inner = hub.properties[0] && config.code.slice(start(hub), start(hub.properties[0])).includes("\n") ? indentAt(config.code, start(hub.properties[0])) : `${outer}${editor.style.indent}`
  const last = hub.properties.at(-1)
  const trailingComma = last ? /^\s*,/.test(config.code.slice(end(last), end(hub) - 1)) : true
  const body = entries.map(([key, value], index) => `${inner}${key}: ${value}${index < entries.length - 1 || trailingComma ? "," : ""}`).join("\n")
  editor.output.overwrite(start(property), end(property), entries.length ? `vitehub: {\n${body}\n${outer}}` : "vitehub: {}")
}

/** The `vitehub.kv` value and its note for NuxtHub's Redis KV. ViteHub selects Redis only from an explicit driver. */
function redisKVOption(redisKV: RedisKV, style: CodeStyle): { value: string, note?: ConfigNote } {
  const variable = redisKV.from === "env" ? redisKV.source.variable : "REDIS_URL"
  const value = `{ driver: ${quoteString("redis", style)}${variable === "KV_URL" ? `, url: ${quoteString("env:KV_URL", style)}` : ""} }`
  if (redisKV.from === "driver") {
    return redisKV.otherOptions
      ? { value, note: { path: ["kv"], message: `hub.kv was ${redisKV.options}. The codemod set kv: ${value}, which reads REDIS_URL at runtime. Move the other Redis options, such as url, under vitehub.kv by hand. See https://vitehub.dev/docs/kv/configure.` } }
      : { value }
  }
  return { value, note: { path: ["kv"], message: `${redisKV.source.file} has ${variable}, so NuxtHub kept KV in Redis. ViteHub does not select Redis on its own, so the codemod set kv: ${value}. If that Redis belongs to another service, such as BullMQ, set kv: true.` } }
}

/** Chooses the deployment host: nitro.preset, then a Wrangler config, then Node. */
function chooseHost(config: NuxtConfigFile, wranglerFile: string | undefined): { add?: string, note?: string, host?: string } {
  return planHost(config, wranglerFile ? { host: "cloudflare" } : undefined)
}

export interface ConfigEditResult {
  code: string
  host?: string
  followUps: FollowUp[]
  /** The Cloudflare resources that the new options keep. */
  written: CloudflareResourceOptions
  /** `vitehub.kv` selects Redis, so no local KV data moves. */
  redisKV: boolean
}

/** Replaces `@nuxthub/core` with `vite-hub/nuxt` and `hub` with `vitehub`. */
export function editConfig(config: NuxtConfigFile, plan: HubPlan, wranglerFile: string | undefined, resources: CloudflareResourceOptions = {}): ConfigEditResult {
  const entry = findModuleEntry(config, moduleName)
  if (entry?.inlineOptions) {
    throw codemodError(`${config.fileName} passes options to ${moduleName} in modules. Move them to the hub key, then run the codemod again.`)
  }
  const editor = new ConfigEditor(config)
  const style = editor.style
  const rootEntries = useViteHubModule(editor, config, moduleName)
  const hubProperty = findProperty(config.root, "hub")
  const { features } = plan
  const hostChoice = chooseHost(config, wranglerFile)
  // On Cloudflare, keep the namespaces and the bucket that the Wrangler config names. The IDs are not secrets.
  const written: CloudflareResourceOptions = {}
  const options: Array<[string, string]> = []
  const followUps: ConfigNote[] = [...plan.notes]
  const selectedDialect = appFeatures(plan).database
  for (const { scope, notes, moved } of plan.env) {
    followUps.push(...notes)
    if (!moved) continue
    replaceHub(editor, config, moved.property, moved.hub, moved.options)
    const dialect = moved.features.database
    if (dialect && dialect !== selectedDialect) {
      const scopeName = scope.join(".")
      followUps.push({ path: ["database"], at: [...scope, "vitehub"], message: `${scopeName}.hub.db uses ${dialect}, but the codemod selected ${selectedDialect} for the shared Database Definition (server/databases/default/index.ts). Set the dialect and the connection for ${scopeName} there by hand before deploying. See https://vitehub.dev/docs/database/configure.` })
    }
  }
  // Workers have no Redis TCP client, so the Cloudflare host keeps its KV binding.
  const redisKV = plan.redisKV && hostChoice.host !== "cloudflare" ? redisKVOption(plan.redisKV, style) : undefined
  if (redisKV?.note) followUps.push(redisKV.note)
  if (!redisKV && plan.redisKV?.from === "driver") {
    followUps.push({ path: ["kv"], message: `hub.kv was ${plan.redisKV.options}. The codemod set kv: true, which uses the default driver of the host. ViteHub Redis does not run on Cloudflare Workers, so check the KV driver. See https://vitehub.dev/docs/kv.` })
  }
  if (features.database) options.push(["database", "true"])
  for (const feature of featureKeys) {
    if (!features[feature]) continue
    if (feature === "kv" && redisKV) {
      options.push([feature, redisKV.value])
      continue
    }
    const resource = hostChoice.host === "cloudflare" ? resources[feature] : undefined
    if (resource) written[feature] = resource
    options.push([feature, resource ? `{ ${Object.entries(resource).map(([key, value]) => `${key}: ${quoteString(value, style)}`).join(", ")} }` : "true"])
  }
  const existingViteHub = findProperty(config.root, "vitehub")

  const hub = hubProperty ? unwrapExpression(hubProperty.value) : undefined
  if (hubProperty && hub?.type === "ObjectExpression" && !existingViteHub) {
    replaceHub(editor, config, hubProperty, hub, [...(hostChoice.add ? [["host", quoteString(hostChoice.add, style)] as const] : []), ...options])
    if (hostChoice.note) followUps.push({ path: ["host"], message: hostChoice.note })
    if (rootEntries.length) editor.insertProperties(config.root, rootEntries, new Set())
  }
  else {
    const removed = new Set<Node>()
    if (hubProperty) {
      editor.removeItem(hubProperty)
      removed.add(hubProperty)
    }
    const defaultHost: DefaultHost | undefined = hostChoice.add ? { host: hostChoice.add, note: hostChoice.note } : undefined
    const result = addViteHubOptions(editor, config, {
      options: options.map(([key, value]) => ({ key, value: () => value, label: `the ${key} option` })),
      rootEntries,
      removedRootProperties: removed,
      defaultHost,
    })
    if (result.hostNote) followUps.push({ path: ["host"], message: result.hostNote })
  }
  const code = editor.output.toString()
  const lineOf = createLineResolver(code)
  return {
    code,
    host: hostChoice.host,
    written,
    redisKV: Boolean(redisKV),
    followUps: followUps.map(note => ({ file: config.fileName, line: lineOf([...(note.at ?? ["vitehub"]), ...note.path]) ?? (hubProperty ? line(hubProperty) : undefined), message: note.message })),
  }
}
