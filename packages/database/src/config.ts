import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, relative, resolve } from "pathe"

import {
  createDirectoryDefinitionSource,
  createGeneratedDefinitionPath,
  createSuffixDefinitionSource,
  discoverDefinitions,
  normalizeSuffixDefinitionName,
  sanitizeDefinitionFilename,
  serverDatabaseDefinitionName,
} from "@vite-hub/internal/definition-catalog"
import { argumentExpression, defaultExportExpression, findCalls, objectProperties, scanModule, staticString, staticValue, unwrapExpression } from "@vite-hub/internal/build/scan-module"
import { readProvisionStateSync } from "@vite-hub/internal/provision-state"
import { computePackageDir, resolveRuntimeModule } from "@vite-hub/internal/build/paths"

import { createRuntimeEnvConfigValue, resolveConfigValue, withConfigValueFallback } from "./config-value.ts"
import { cloudflareOptions, isRemoteLibsqlUrl, resolveCloudflareD1Binding } from "./internal/cloudflare.ts"
import { mergeCloudflareConfig, resolveCloudflareD1BindingName, resolveCloudflareHyperdriveBindingName } from "./internal/cloudflare-config.ts"

import type {
  CloudflareD1BindingConfig,
  CloudflareD1Projection,
  CloudflareD1HttpConfig,
  DatabaseConfigValue,
  DatabaseConnectionConfig,
  DatabaseDialect,
  DatabaseBuildOptions,
  DiscoveredDatabaseDefinition,
  PostgresDatabaseDriver,
  ResolvedCloudflareD1BindingConfig,
  ResolvedCloudflareHyperdriveConfig,
  ResolvedDBViteConfig,
  ResolvedDrizzleDatabaseConfig,
} from "./types.ts"

import { databaseErrorDiagnostics } from "./error-diagnostics.ts"
import { implicitDefaultDatabaseContributions, resolveDatabaseContributionTargets, resolveImplicitDefaultDialect, selectMigrationContributions } from "./contributions.ts"

import type { CollectedDatabaseContributions, CollectedDatabaseDefinitionContribution } from "./contributions.ts"
import type { Expression, ObjectExpression, ScannedModule, StaticProperty } from "@vite-hub/internal/build/scan-module"
import type { ProvisionState } from "@vite-hub/internal/provision"

export { resolveConfigValue } from "./config-value.ts"
export { parseDatabaseLocation, type DatabaseLocation } from "./database-location.ts"
export { resolveDefaultDatabase, type DefaultDatabaseResolution } from "./contributions.ts"

/** Serialize generated registries without invoking the legacy __proto__ setter. */
export function serializeGeneratedRegistry(value: unknown): string {
  return JSON.stringify(value).replace(/"__proto__":/g, '["__proto__"]:')
}

const legacyConfigFilePattern = /^config\.(?:c|m)?[jt]s$/i
const viteDatabaseSuffixPattern = /\.database\.(?:c|m)?[jt]s$/i

/** The options object of `defineDatabase({ ... })`. With `exact`, the object cannot have a type assertion. */
function readDefinitionObjectBody(file: string, exact = false): ObjectExpression | undefined {
  const module = scanModule(readFileSync(file, "utf8"), file)
  const exported = defaultExportExpression(module)
  const callsByIdentifier = new Map<string, Expression>()
  // Only module-level bindings can satisfy `export default <identifier>`.
  // Nested declarations may reuse the same name and must not overwrite it.
  for (const statement of module.program.body) {
    if (statement.type !== "VariableDeclaration") continue
    for (const declaration of statement.declarations) {
      if (declaration.id.type !== "Identifier") continue
      if (!declaration.init) continue
      const value = unwrapExpression(declaration.init)
      if (value && value.type === "CallExpression" && value.callee.type === "Identifier" && value.callee.name === "defineDatabase") {
        callsByIdentifier.set(declaration.id.name, value)
      }
    }
  }
  for (const statement of module.program.body) {
    if (statement.type !== "ExpressionStatement" || statement.expression.type !== "AssignmentExpression") continue
    const assignment = statement.expression
    if (assignment.left.type !== "Identifier") continue
    const value = unwrapExpression(assignment.right)
    if (value?.type === "CallExpression" && value.callee.type === "Identifier" && value.callee.name === "defineDatabase") {
      callsByIdentifier.set(assignment.left.name, value)
    }
  }
  let call: Expression | undefined
  let indirectExport = false
  if (exported?.type === "CallExpression" && exported.callee.type === "Identifier" && exported.callee.name === "defineDatabase") {
    call = exported
  } else if (exported?.type === "Identifier") {
    indirectExport = true
    call = callsByIdentifier.get(exported.name)
  }
  if (!call && !indirectExport) call = findCalls(module, ["defineDatabase"])[0]
  const argument = call?.type === "CallExpression" ? call.arguments[0] : undefined
  if (argument === undefined || argument.type === "SpreadElement") return
  const object = exact ? argument : argumentExpression(argument)
  return object?.type === "ObjectExpression" ? object : undefined
}

interface ObjectEntry {
  /** Undefined for a spread, a method, an accessor, or a computed key that is not a string literal. */
  key: string | undefined
  /** The value as written, with its assertions. */
  raw: Expression | undefined
  /** The value without assertions. */
  value: Expression | undefined
}

function readObjectEntries(body: ObjectExpression | undefined): ObjectEntry[] {
  if (!body) return []
  return objectProperties(body).map((property) => {
    const node = property.node
    if (node.type === "SpreadElement" || node.kind !== "init" || node.method) return { key: undefined, raw: undefined, value: undefined }
    return { key: property.key, raw: node.value, value: property.value }
  })
}

function readObjectPropertyValue(body: ObjectExpression | undefined, property: string): Expression | undefined {
  return readObjectEntries(body).find(entry => entry.key === property)?.value
}

function readObjectKeys(body: ObjectExpression | undefined) {
  return [...new Set(readObjectEntries(body).map(entry => entry.key).filter((key): key is string => Boolean(key)))]
}

function objectLiteral(value: Expression | undefined): ObjectExpression | undefined {
  return value?.type === "ObjectExpression" ? value : undefined
}

function isUndefinedIdentifier(value: Expression | undefined): boolean {
  return value?.type === "Identifier" && value.name === "undefined"
}

export interface StaticDatabaseSchema {
  /** False when the schema has entries the source cannot show, such as an imported schema or a spread. */
  complete: boolean
  tableNames: string[]
}

/** Reads the keys of a literal `schema: { ... }` without loading the Definition. */
export function readStaticDatabaseSchema(file: string): StaticDatabaseSchema {
  const body = objectLiteral(readObjectPropertyValue(readDefinitionObjectBody(file), "schema"))
  if (body === undefined) return { complete: false, tableNames: [] }
  return {
    complete: readObjectEntries(body).every(entry => entry.key !== undefined),
    tableNames: readObjectKeys(body),
  }
}

function readConfigValue(body: ObjectExpression | undefined, property: string): DatabaseConfigValue | undefined {
  return readConfigExpression(readObjectPropertyValue(body, property))
}

function readConfigExpression(expression: Expression | undefined): DatabaseConfigValue | undefined {
  if (!expression) return
  const quoted = readStaticStringLiteral(expression)
  if (typeof quoted !== "undefined") return quoted
  const declaration = readRuntimeEnvDeclaration(expression)
  if (declaration) return declaration
  const envName = readProcessEnvName(expression)
  if (envName) return createRuntimeEnvConfigValue([envName])
  if (expression.type !== "LogicalExpression" || (expression.operator !== "||" && expression.operator !== "??")) return
  const names = readProcessEnvChain(unwrapExpression(expression.left))
  if (!names) return
  const fallback = unwrapExpression(expression.right)
  const fallbackEnvName = readProcessEnvName(fallback)
  if (fallbackEnvName) return createRuntimeEnvConfigValue([...names, fallbackEnvName])
  const staticFallback = readStaticStringLiteral(fallback)
  if (typeof staticFallback !== "undefined") return createRuntimeEnvConfigValue(names, staticFallback)
}

/** The names in `process.env.A || process.env.B || ...`, in order. */
function readProcessEnvChain(expression: Expression): string[] | undefined {
  const name = readProcessEnvName(expression)
  if (name) return [name]
  if (expression.type !== "LogicalExpression" || (expression.operator !== "||" && expression.operator !== "??")) return
  const left = readProcessEnvChain(unwrapExpression(expression.left))
  const right = readProcessEnvName(unwrapExpression(expression.right))
  return left && right ? [...left, right] : undefined
}

/** Reads `env({ source: env.source("NAME" | ["NAME", ...]), default: "value" })`. */
function readRuntimeEnvDeclaration(expression: Expression): DatabaseConfigValue | undefined {
  if (expression.type !== "CallExpression" || expression.callee.type !== "Identifier" || expression.callee.name !== "env") return
  const body = objectLiteral(argumentExpression(expression.arguments[0]))
  if (!body) return
  const source = readObjectPropertyValue(body, "source")
  if (source?.type !== "CallExpression" || source.callee.type !== "MemberExpression" || source.callee.computed
    || source.callee.object.type !== "Identifier" || source.callee.object.name !== "env"
    || source.callee.property.type !== "Identifier" || source.callee.property.name !== "source") return
  const sourceValue = argumentExpression(source.arguments[0])
  const singleName = sourceValue && readStaticStringLiteral(sourceValue)
  const names = typeof singleName !== "undefined"
    ? [singleName]
    : sourceValue?.type === "ArrayExpression"
      ? sourceValue.elements.map(element => element === null || element.type === "SpreadElement" ? undefined : readStaticStringLiteral(unwrapExpression(element)))
      : undefined
  if (!names?.length || names.some(name => typeof name === "undefined" || !name.trim())) return
  const defaultValue = readObjectPropertyValue(body, "default")
  return createRuntimeEnvConfigValue(names.filter((name): name is string => name !== undefined), defaultValue && readStaticStringLiteral(defaultValue))
}

/** A quoted string literal. Template literals do not count. */
function readStaticStringLiteral(expression: Expression): string | undefined {
  return expression.type === "Literal" ? staticString(expression) : undefined
}

/** The name in `process.env.NAME` or `process.env["NAME"]`. */
function readProcessEnvName(expression: Expression): string | undefined {
  if (expression.type !== "MemberExpression" || expression.optional) return
  const env = expression.object
  if (env.type !== "MemberExpression" || env.computed || env.object.type !== "Identifier" || env.object.name !== "process"
    || env.property.type !== "Identifier" || env.property.name !== "env") return
  const name = expression.computed
    ? expression.property.type === "Literal" ? staticString(expression.property) : undefined
    : expression.property.type === "Identifier" ? expression.property.name : undefined
  return name && /^[A-Za-z_$][\w$]*$/.test(name) ? name : undefined
}

function readStringValue(body: ObjectExpression | undefined, property: string): string | undefined {
  return readStringExpression(readObjectPropertyValue(body, property))
}

function readStringExpression(expression: Expression | undefined): string | undefined {
  const value = readConfigExpression(expression)
  const resolved = resolveConfigValue(value)
  return typeof resolved === "string" && resolved.trim() ? resolved : undefined
}

function resolveModuleExpression(value: Expression | undefined, file: string): Expression | undefined {
  const module = scanModule(readFileSync(file, "utf8"), file)
  const seen = new Set<string>()
  let expression = value && unwrapExpression(value)
  while (expression?.type === "Identifier" && expression.name !== "undefined" && !seen.has(expression.name)) {
    seen.add(expression.name)
    expression = readModuleDeclaration(module, expression.name)
  }
  return expression
}

function resolveObjectLiteral(value: Expression | undefined, file: string): ObjectExpression | undefined {
  return objectLiteral(resolveModuleExpression(value, file))
}

/** Whether a Database Definition's source sets `cloudflare.readReplication`. Undefined when it does not set it as a literal. */
export function readDatabaseDefinitionReadReplication(file: string): boolean | undefined {
  const body = resolveObjectLiteral(readObjectPropertyValue(readDefinitionObjectBody(file), "cloudflare"), file)
  const expression = readObjectPropertyValue(body, "readReplication")
  return expression?.type === "Literal" && typeof expression.value === "boolean" ? expression.value : undefined
}

/**
 * The read replicas of a Postgres Definition's `connection.replicas`: the number of entries of an array literal, or
 * `true` when the source sets it in another form, such as a spread or a variable. Undefined when it does not set it.
 */
export function readDatabaseDefinitionReplicas(file: string): number | true | undefined {
  const connection = resolveObjectLiteral(readObjectPropertyValue(readDefinitionObjectBody(file), "connection"), file)
  const replicas = resolveModuleExpression(readObjectPropertyValue(connection, "replicas"), file)
  if (replicas === undefined || (replicas.type === "Identifier" && replicas.name === "undefined")) return
  if (replicas.type !== "ArrayExpression") return true
  return replicas.elements.some(element => element === null || element.type === "SpreadElement") ? true : replicas.elements.length
}

/**
 * Whether `vite dev` queries the real D1 database: the Definition's source sets `remote: true`, or sets
 * `cloudflare.http` and not `remote: false`. Undefined when the source does not show it with literals.
 */
export function readDatabaseDefinitionRemote(file: string): boolean | undefined {
  const expression = resolveModuleExpression(readObjectPropertyValue(readDefinitionObjectBody(file), "remote"), file)
  if (expression?.type === "Literal" && typeof expression.value === "boolean") return expression.value
  return isStaticD1HttpDefinition(file) || undefined
}

type DefinitionCloudflareResource = CloudflareD1Projection["resource"]

function readDefinitionCloudflareResource(expression: Expression | undefined): DefinitionCloudflareResource {
  if (isUndefinedIdentifier(expression)) return "inherited"
  const body = objectLiteral(expression)
  if (body === undefined) return "opaque"
  let resource: DefinitionCloudflareResource = "inherited"
  for (const entry of readObjectEntries(body)) {
    if (entry.key === undefined) return "opaque"
    if (entry.key !== "databaseId" && entry.key !== "databaseName") continue
    if (isUndefinedIdentifier(entry.value)) continue
    if (readConfigValue(body, entry.key) === undefined) return "opaque"
    resource = "configured"
  }
  return resource
}

/**
 * The initializer of the first module-level `const`, `let`, or `var` declaration of `name`, without assertions.
 * Declarations without an initializer, such as `declare const name: T`, stay unresolved.
 */
function readModuleDeclaration(module: ScannedModule, name: string): Expression | undefined {
  for (const statement of module.program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type !== "VariableDeclaration") continue
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === "Identifier" && declarator.id.name === name && declarator.init) return unwrapExpression(declarator.init)
    }
  }
}

/** The static key of a computed property, following module-level constants such as `const key = 1`. */
function readComputedPropertyKey(module: ScannedModule, expression: Expression, seen = new Set<string>()): string | undefined {
  const value = unwrapExpression(expression)
  if (value.type === "Identifier" && value.name !== "undefined") {
    if (seen.has(value.name)) return
    const declaration = readModuleDeclaration(module, value.name)
    return declaration && readComputedPropertyKey(module, declaration, new Set([...seen, value.name]))
  }
  const key = staticValue(value)
  return typeof key === "string" || typeof key === "number" || typeof key === "bigint" ? String(key) : undefined
}

/** The static key of an object member. Undefined for a spread or a key that the source cannot show. */
function readMemberKey(module: ScannedModule, property: StaticProperty): string | undefined {
  if (property.node.type === "SpreadElement") return
  if (property.key !== undefined) return property.key
  return property.computed ? readComputedPropertyKey(module, property.node.key as Expression) : undefined
}

function isStaticUndefined(expression: Expression | undefined): boolean {
  return expression !== undefined && isUndefinedIdentifier(unwrapExpression(expression))
}

/** The object literal of an opaque value, following module-level identifiers. */
function resolveOpaqueObject(module: ScannedModule, expression: Expression | undefined, seen: Set<string>): ObjectExpression | undefined {
  const value = expression && unwrapExpression(expression)
  if (value?.type === "ObjectExpression") return value
  if (value?.type !== "Identifier" || seen.has(value.name)) return
  seen.add(value.name)
  return resolveOpaqueObject(module, readModuleDeclaration(module, value.name), seen)
}

/**
 * Whether an opaque object has `key` after its spreads. Undefined when a spread or computed key cannot be read, so
 * the absence of the key cannot be proven.
 */
function opaqueObjectContainsKey(module: ScannedModule, expression: Expression | undefined, key: string, seen = new Set<string>()): boolean | undefined {
  const body = resolveOpaqueObject(module, expression, seen)
  if (!body) return
  let unresolved = false
  let found = false
  for (const property of objectProperties(body)) {
    if (property.node.type === "SpreadElement") {
      const result = opaqueObjectContainsKey(module, property.node.argument, key, new Set(seen))
      if (result === true) found = true
      if (result === undefined) unresolved = true
      continue
    }
    const memberKey = readMemberKey(module, property)
    if (memberKey === undefined) unresolved = true
    else if (memberKey === key) found = true
  }
  return unresolved ? undefined : found
}

/**
 * The effective value of `key` in an opaque object, or undefined when the key is absent or a later spread may
 * replace it with a value that the source cannot show. A shorthand property gives its identifier.
 */
function readOpaquePropertyExpression(module: ScannedModule, expression: Expression | undefined, key: string, seen = new Set<string>()): Expression | undefined {
  const body = resolveOpaqueObject(module, expression, seen)
  if (!body) return
  let value: Expression | undefined
  let found = false
  let unresolvedOverride = false
  for (const property of objectProperties(body)) {
    if (property.node.type === "SpreadElement") {
      const spread = property.node.argument
      const hasKey = opaqueObjectContainsKey(module, spread, key, new Set(seen))
      if (hasKey === undefined) {
        // A later explicit property overrides an uncertain spread. An uncertain spread after the last known property
        // makes the effective value unknown.
        unresolvedOverride = true
        continue
      }
      if (hasKey) {
        const spreadValue = readOpaquePropertyExpression(module, spread, key, new Set(seen))
        if (spreadValue === undefined) {
          unresolvedOverride = true
          continue
        }
        value = spreadValue
        found = true
        unresolvedOverride = false
      }
      continue
    }
    if (readMemberKey(module, property) !== key) continue
    found = true
    value = property.value
    unresolvedOverride = false
  }
  return found && !unresolvedOverride ? value : undefined
}

/** Follows module-level identifiers to the value they hold. `null` stands for a static `undefined`. */
function resolveOpaqueValue(module: ScannedModule, expression: Expression | undefined, seen = new Set<string>()): Expression | null | undefined {
  if (expression === undefined) return
  if (isStaticUndefined(expression)) return null
  const value = unwrapExpression(expression)
  if (value.type !== "Identifier") return value
  if (seen.has(value.name)) return
  return resolveOpaqueValue(module, readModuleDeclaration(module, value.name), new Set([...seen, value.name]))
}

/**
 * Whether an opaque Cloudflare value sets its own D1 resource (`databaseId` or `databaseName`). Undefined when the
 * source cannot prove it either way.
 */
function readOpaqueResourceOwnership(module: ScannedModule, expression: Expression | undefined, seen = new Set<string>()): boolean | undefined {
  const value = expression && unwrapExpression(expression)
  if (value?.type === "Identifier") {
    if (seen.has(value.name)) return
    seen.add(value.name)
    return readOpaqueResourceOwnership(module, readModuleDeclaration(module, value.name), seen)
  }
  if (value?.type !== "ObjectExpression") return
  const hasId = opaqueObjectContainsKey(module, value, "databaseId")
  const hasName = opaqueObjectContainsKey(module, value, "databaseName")
  // An unresolved spread may provide either resource key at runtime. Keep ownership unknown until every spread path
  // is proven key-free.
  if (hasId === undefined || hasName === undefined) return
  if (!hasId && !hasName) return false
  const id = resolveOpaqueValue(module, readOpaquePropertyExpression(module, value, "databaseId", new Set(seen)))
  const name = resolveOpaqueValue(module, readOpaquePropertyExpression(module, value, "databaseName", new Set(seen)))
  if ((hasId && id === undefined) || (hasName && name === undefined)) return
  return Boolean(id) || Boolean(name)
}

/** Whether an opaque Cloudflare value selects D1 HTTP. Undefined when the source cannot prove it either way. */
function readOpaqueHttpOnly(module: ScannedModule, expression: Expression | undefined, seen = new Set<string>()): boolean | undefined {
  const value = expression && unwrapExpression(expression)
  if (value?.type === "Identifier") {
    if (seen.has(value.name)) return
    seen.add(value.name)
    return readOpaqueHttpOnly(module, readModuleDeclaration(module, value.name), seen)
  }
  if (value?.type !== "ObjectExpression") return
  let httpOnly: boolean | undefined = false
  for (const property of objectProperties(value)) {
    if (property.node.type === "SpreadElement") {
      const spread = property.node.argument
      // Each sibling spread is an independent traversal. Sharing the visited set would turn a proven HTTP-only value
      // into an unresolved one when two spreads reference the same object.
      const spreadHttpOnly = readOpaqueHttpOnly(module, spread, new Set(seen))
      const hasHttp = opaqueObjectContainsKey(module, spread, "http")
      if (hasHttp === undefined) httpOnly = undefined
      else if (hasHttp) httpOnly = spreadHttpOnly
      continue
    }
    if (readMemberKey(module, property) !== "http") continue
    const http = property.node.shorthand ? readModuleDeclaration(module, "http") : property.value
    if (http?.type === "Literal" && http.value === true) httpOnly = true
    else if (http?.type === "ObjectExpression") httpOnly = true
    else if (http?.type === "Literal" && http.value === false) httpOnly = false
    else httpOnly = undefined
  }
  return httpOnly
}

/** A string literal, or a module-level identifier that holds one. */
function readStaticStringReference(module: ScannedModule, expression: Expression | undefined): string | undefined {
  const value = resolveOpaqueValue(module, expression)
  return value ? staticString(value) : undefined
}

interface DefinitionCloudflareConfig {
  resource: DefinitionCloudflareResource
  readReplication?: "opaque"
  /** The Definition sets `cloudflare` to something other than `undefined`. */
  configured: boolean
  /** For an opaque value: whether it sets its own D1 resource. Undefined when the source cannot tell. */
  ownsOpaqueResource?: boolean
  /** For an opaque value: whether it selects D1 HTTP. Undefined when the source cannot tell. */
  opaqueHttpOnly?: boolean
  /** For an opaque value: the binding that the source shows. */
  opaqueBinding?: string
  opaqueHttp?: boolean
  value?: CloudflareD1BindingConfig
}

export function definitionMayUseUnreadD1Http(file: string): boolean {
  if (!existsSync(file)) return false
  const cloudflare = readDefinitionCloudflareConfig(file)
  return cloudflare.resource === "opaque" ? cloudflare.opaqueHttpOnly !== false : cloudflare.opaqueHttp === true
}

function readDefinitionCloudflareConfig(file: string): DefinitionCloudflareConfig {
  const module = scanModule(readFileSync(file, "utf8"), file)
  const definitionBody = readDefinitionObjectBody(file)
  const definitionProperties = definitionBody ? objectProperties(definitionBody) : []
  const definitionEntries = readObjectEntries(definitionBody)
  const cloudflareIndex = definitionEntries.findLastIndex(entry => entry.key === "cloudflare")
  const cloudflareEntries = definitionEntries.filter(entry => entry.key === "cloudflare")
  // A later Definition-level spread can replace the whole Cloudflare value. Keep the effective value unresolved
  // rather than read the earlier property and report a binding that the runtime may not emit.
  const trailingDefinitionSpread = cloudflareIndex !== -1 && definitionProperties.slice(cloudflareIndex + 1).some(property =>
    property.node.type === "SpreadElement" && opaqueObjectContainsKey(module, property.node.argument, "cloudflare") !== false)
  const expression = cloudflareIndex !== -1 && !trailingDefinitionSpread ? definitionEntries[cloudflareIndex]!.value : undefined
  const configured = cloudflareEntries.length > 0 && !isUndefinedIdentifier(expression)
  let resource: DefinitionCloudflareResource = definitionBody === undefined ? "opaque" : "inherited"
  for (const entry of definitionEntries) {
    if (entry.key === undefined) {
      resource = "opaque"
    }
    else if (entry.key === "cloudflare") {
      resource = readDefinitionCloudflareResource(entry.value)
    }
  }
  const body = objectLiteral(expression)
  if (resource === "opaque") {
    const ownsOpaqueResource = readOpaqueResourceOwnership(module, expression)
    const opaqueHttpOnly = readOpaqueHttpOnly(module, expression)
    const opaqueBinding = readStaticStringReference(module, readOpaquePropertyExpression(module, expression, "binding"))
    const opaqueReadReplication = readOpaquePropertyExpression(module, expression, "readReplication")
    const opaqueReadReplicationProjection = opaqueReadReplication !== undefined
      && !(opaqueReadReplication.type === "Literal" && typeof opaqueReadReplication.value === "boolean")
      ? "opaque" as const
      : undefined
    const opaque = { resource, ownsOpaqueResource, opaqueHttpOnly, ...(opaqueBinding ? { opaqueBinding } : {}), ...(opaqueReadReplicationProjection ? { readReplication: opaqueReadReplicationProjection } : {}) }
    return cloudflareEntries.length && !isUndefinedIdentifier(expression)
      ? { ...opaque, configured: true, value: {} }
      : { ...opaque, configured: false }
  }
  if (body === undefined) return { resource, configured, ownsOpaqueResource: false }
  // Follow a property that names a module-level constant, such as `binding: BINDING`.
  const property = (key: string) => {
    const value = readObjectPropertyValue(body, key)
    return value?.type === "Identifier" && value.name !== "undefined" ? readModuleDeclaration(module, value.name) ?? value : value
  }
  const httpExpression = property("http")
  const httpBody = objectLiteral(httpExpression)
  const http = httpExpression?.type === "Literal" && httpExpression.value === true
    ? true
    : httpBody
      ? {
          authToken: readConfigValue(httpBody, "authToken"),
          url: readConfigValue(httpBody, "url"),
        } satisfies CloudflareD1HttpConfig
      : undefined
  const opaqueHttp = httpExpression !== undefined && !isUndefinedIdentifier(httpExpression) && httpExpression.type !== "Literal" && !httpBody
  const readReplicationExpression = property("readReplication")
  const value: CloudflareD1BindingConfig = {
    binding: readStringExpression(property("binding")),
    databaseId: readConfigExpression(property("databaseId")),
    databaseName: readConfigExpression(property("databaseName")),
    migrationsTable: readStringExpression(property("migrationsTable")),
    previewDatabaseId: readConfigExpression(property("previewDatabaseId")),
    readReplication: readReplicationExpression?.type === "Literal" && typeof readReplicationExpression.value === "boolean"
      ? readReplicationExpression.value
      : undefined,
  }
  const readReplicationProjection = readReplicationExpression !== undefined
    && !(readReplicationExpression.type === "Literal" && typeof readReplicationExpression.value === "boolean")
    ? "opaque" as const
    : undefined
  if (http && (http === true || http.authToken || http.url)) value.http = http
  return {
    resource,
    configured,
    ownsOpaqueResource: false,
    ...(opaqueHttp ? { opaqueHttp } : {}),
    ...(readReplicationProjection ? { readReplication: readReplicationProjection } : {}),
    ...(Object.values(value).some(item => typeof item !== "undefined") ? { value } : {}),
  }
}

// Partial scanner results cannot prove HTTP stays enabled after runtime spreads.
export function isStaticD1HttpDefinition(file: string) {
  if (!existsSync(file)) return false
  const definitionBody = readDefinitionObjectBody(file, true)
  if (definitionBody === undefined) return false
  const definitionEntries = readObjectEntries(definitionBody)
  if (definitionEntries.some(entry => entry.key === undefined)) return false
  const cloudflareEntries = definitionEntries.filter(entry => entry.key === "cloudflare")
  if (cloudflareEntries.length !== 1) return false
  const body = cloudflareEntries[0]!.raw
  if (body?.type !== "ObjectExpression") return false
  const entries = readObjectEntries(body)
  if (entries.some(entry => entry.key === undefined)) return false
  const httpEntries = entries.filter(entry => entry.key === "http")
  if (httpEntries.length !== 1) return false
  const http = httpEntries[0]!.raw
  return (http?.type === "Literal" && http.value === true) || http?.type === "ObjectExpression"
}

/**
 * Reports whether a SQLite Database can query a libSQL server at runtime: its `connection.url` is remote, comes from
 * the environment, or cannot be read at build time. A static D1 HTTP Definition never uses libSQL.
 */
export function mayUseRemoteLibsql(file: string, database: ResolvedDrizzleDatabaseConfig): boolean {
  if (database.cloudflare?.http && isStaticD1HttpDefinition(file)) return false
  const keys = existsSync(file) ? readDefinitionOptionKeys(file) : undefined
  if (!keys || (keys.has("connection") && typeof readDefinitionConnectionConfig(file)?.url !== "string")) return true
  const url = database.connection?.url
  return typeof url !== "string" || /^(?:libsql|https?|wss?):/i.test(url)
}

function readDefinitionConnectionConfig(file: string) {
  const body = resolveObjectLiteral(readObjectPropertyValue(readDefinitionObjectBody(file), "connection"), file)
  if (!body) return
  const value = {
    authToken: readConfigExpression(resolveModuleExpression(readObjectPropertyValue(body, "authToken"), file)),
    url: readConfigExpression(resolveModuleExpression(readObjectPropertyValue(body, "url"), file)),
  }
  return Object.values(value).some(item => typeof item !== "undefined") ? value : undefined
}

/**
 * Whether the build can read the whole `connection` of a Database Definition. False when the Definition is not an
 * object literal, has a spread, repeats `connection` or `connection.url`, or sets them with an expression that the
 * build cannot read. The runtime can then get any URL.
 */
export function readDatabaseDefinitionConnectionIsStatic(file: string): boolean {
  const body = readDefinitionObjectBody(file)
  if (!body) return false
  const entries = readObjectEntries(body)
  if (entries.some(entry => entry.key === undefined)) return false
  const connections = entries.filter(entry => entry.key === "connection")
  if (!connections.length) return true
  if (connections.length !== 1) return false
  const connection = resolveObjectLiteral(connections[0]!.raw, file)
  if (!connection) return false
  const properties = readObjectEntries(connection)
  if (properties.some(entry => entry.key === undefined)) return false
  const urls = properties.filter(entry => entry.key === "url")
  if (urls.length > 1) return false
  const url = urls[0]?.raw
  return url === undefined || readConfigExpression(resolveModuleExpression(url, file)) !== undefined
}

/** Reads the static `dialect` of a Database Definition. A Definition without one uses SQLite. */
export function readDatabaseDefinitionDialect(file: string): DatabaseDialect {
  const expression = readObjectPropertyValue(readDefinitionObjectBody(file), "dialect")
  if (expression === undefined) return "sqlite"
  const dialect = readStaticStringLiteral(expression)
  if (dialect === "sqlite" || dialect === "postgresql") return dialect
  throw databaseErrorDiagnostics.DATABASE_INVALID_DIALECT({ file })
}

/** Reads the static `driver` of a Postgres Database Definition. */
export function readDatabaseDefinitionDriver(file: string): PostgresDatabaseDriver | undefined {
  const expression = readObjectPropertyValue(readDefinitionObjectBody(file), "driver")
  if (expression === undefined) return
  const driver = readStaticStringLiteral(expression)
  if (driver === "pglite" || driver === "node-postgres" || driver === "drizzle-postgres") return driver
  throw databaseErrorDiagnostics.DATABASE_INVALID_DRIVER({ file })
}

/** Reads the static `migrationsSchema` of a Postgres Database Definition. */
export function readDatabaseDefinitionMigrationsSchema(file: string): string | undefined {
  const expression = readObjectPropertyValue(readDefinitionObjectBody(file), "migrationsSchema")
  if (expression === undefined) return
  const schema = readStaticStringLiteral(expression)
  if (typeof schema === "string" && schema.trim()) return schema
  throw databaseErrorDiagnostics.DATABASE_INVALID_MIGRATIONS_SCHEMA({ file })
}

function readDefinitionHyperdriveConfig(file: string, name: string): ResolvedCloudflareHyperdriveConfig {
  const body = objectLiteral(readObjectPropertyValue(readDefinitionObjectBody(file), "cloudflare"))
  const config: ResolvedCloudflareHyperdriveConfig = { binding: resolveCloudflareHyperdriveBindingName(name, readStringValue(body, "binding")) }
  const hyperdriveId = readConfigValue(body, "hyperdriveId")
  if (hyperdriveId !== undefined) config.hyperdriveId = hyperdriveId
  return config
}

type FoundDatabaseDefinition = Omit<DiscoveredDatabaseDefinition, "schemaSources">

function createDatabaseDefinition(source: string, file: string, name: string, mode: "default" | "named"): FoundDatabaseDefinition {
  const configuredName = readStringValue(readDefinitionObjectBody(file), "name")?.trim() || "default"
  if (configuredName !== name) {
    throw databaseErrorDiagnostics.DATABASE_NAME_MISMATCH({ file, name })
  }
  return {
    handler: file,
    mode,
    name,
    source,
    tableNames: readStaticDatabaseSchema(file).tableNames,
  }
}

/**
 * The Database name of a file in `server/databases/`: `<name>.ts` or `<name>/index.ts`. A folder with an `index.ts` is
 * one Database, so its other files, such as schema modules and migrations, are not Definitions. Returns undefined for
 * those files. Throws for the `config.ts` files of the former layout.
 */
export function serverDatabaseName(directory: string, file: string): string | undefined {
  const name = serverDatabaseDefinitionName(directory, file)
  if (name && legacyConfigFilePattern.test(basename(file))) {
    throw databaseErrorDiagnostics.DATABASE_LEGACY_CONFIG_FILE({ file, name: name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "default" })
  }
  return name
}

function discoverServerDatabases(serverDir: string) {
  return discoverDefinitions<FoundDatabaseDefinition>("database", [
    createDirectoryDefinitionSource("server-databases", [serverDir], "databases", {
      normalizeName: serverDatabaseName,
      createDefinition: ({ file, name }) => createDatabaseDefinition("server-databases", file, name, name === "default" ? "default" : "named"),
    }),
  ])
}

function discoverViteDatabases(rootDir: string) {
  const defaultFile = resolve(rootDir, "src", "database.ts")
  const defaultDefinitions = existsSync(defaultFile)
    ? [createDatabaseDefinition("vite-database-default", defaultFile, "default", "default")]
    : []
  const suffixDefinitions = discoverDefinitions<FoundDatabaseDefinition>("database", [
    createSuffixDefinitionSource("vite-database-suffix", [rootDir], viteDatabaseSuffixPattern, (root, file) => {
      const name = normalizeSuffixDefinitionName(root, file, viteDatabaseSuffixPattern, { stripPrefix: "src/" })
      return name === "database" ? undefined : name
    }, {
      createDefinition: ({ file, name }) => createDatabaseDefinition("vite-database-suffix", file, name, "named"),
    }),
  ])
  return [...defaultDefinitions, ...suffixDefinitions]
}

// Relations merge across layers like the schema, so they are not database options.
const schemaOnlyDefinitionKeys = new Set(["name", "relations", "schema"])

/** Lists the database options that a Definition sets, or returns `undefined` when ViteHub cannot read them. */
function readDefinitionOptionKeys(file: string): Set<string> | undefined {
  const body = readDefinitionObjectBody(file)
  if (body === undefined) return
  const keys = new Set<string>()
  for (const entry of readObjectEntries(body)) {
    if (entry.key === undefined) return
    if (!schemaOnlyDefinitionKeys.has(entry.key)) keys.add(entry.key)
  }
  return keys
}

/** Reports whether a Definition can set database options. Opaque Definitions count because ViteHub cannot read them. */
function configuresDatabase(file: string) {
  const keys = readDefinitionOptionKeys(file)
  return keys === undefined || keys.size > 0
}

function definitionFiles(definitions: Array<{ handler: string }>) {
  return definitions.map(definition => definition.handler)
}

/**
 * Merges the Definitions of one database. Layer 0 is the application. Higher layers are Nuxt layers in priority order.
 * Options come from the application when it sets them, and otherwise from the one layer that sets them.
 * An application table replaces a layer table with the same key. Two layers cannot declare the same table.
 */
function mergeLayerDefinitions(name: string, entries: Array<{ definition: FoundDatabaseDefinition, layer: number }>): DiscoveredDatabaseDefinition {
  const ordered = [...entries].sort((left, right) => left.layer - right.layer)
  const sameLayer = ordered.find((entry, index) => index > 0 && entry.layer === ordered[index - 1]!.layer)
  if (sameLayer) {
    const duplicates = ordered.filter(entry => entry.layer === sameLayer.layer).map(entry => entry.definition)
    throw databaseErrorDiagnostics.DATABASE_DUPLICATE_DEFINITION({ database: name, files: definitionFiles(duplicates) })
  }

  const app = ordered[0]!.layer === 0 ? ordered[0]!.definition : undefined
  const appConfigures = app !== undefined && configuresDatabase(app.handler)
  const layers = ordered.filter(entry => entry.layer > 0).map(entry => entry.definition)
  const configuringLayers = layers.filter(definition => configuresDatabase(definition.handler))
  // The application Definition supplies every option when it sets one, so a layer option that it does not repeat would be lost.
  if (app && appConfigures) {
    const appOptions = readDefinitionOptionKeys(app.handler)
    for (const layer of configuringLayers) {
      const layerOptions = readDefinitionOptionKeys(layer.handler)
      if (!appOptions || !layerOptions) {
        throw databaseErrorDiagnostics.DATABASE_LAYER_OPTIONS_CONFLICT({ database: name, files: definitionFiles([app, layer]), reason: "unreadable" })
      }
      const missing = [...layerOptions].filter(key => !appOptions.has(key))
      if (!missing.length) continue
      const options = missing.map(key => `\`${key}\``).join(", ")
      throw databaseErrorDiagnostics.DATABASE_LAYER_OPTIONS_CONFLICT({ database: name, files: definitionFiles([app, layer]), options, reason: "missing" })
    }
  }
  if (!appConfigures && configuringLayers.length > 1) {
    throw databaseErrorDiagnostics.DATABASE_LAYER_OPTIONS_CONFLICT({ database: name, files: definitionFiles(configuringLayers), reason: "layers" })
  }

  const appTables = new Set(app?.tableNames)
  const tableOwners = new Map<string, FoundDatabaseDefinition>()
  for (const definition of layers) {
    for (const tableName of definition.tableNames ?? []) {
      const owner = tableOwners.get(tableName)
      if (owner && !appTables.has(tableName)) {
        throw databaseErrorDiagnostics.DATABASE_LAYER_TABLE_CONFLICT({ database: name, files: definitionFiles([owner, definition]), table: tableName })
      }
      tableOwners.set(tableName, definition)
    }
  }

  const owner = (appConfigures ? app : configuringLayers[0]) ?? app ?? layers[0]!
  // Later sources take precedence, so the application comes last.
  const schemaSources = [...ordered].reverse().map(({ definition }) => ({ handler: definition.handler, tableNames: (definition.tableNames ?? []) }))
  return {
    ...owner,
    schemaSources,
    tableNames: [...new Set(ordered.flatMap(({ definition }) => (definition.tableNames ?? [])))],
  }
}

const implicitDefaultSource = "implicit-default"

/**
 * The empty default Database of an app that enables `database` without a Database Definition, for example for the
 * tables of Comments or the data of Connections. It is `defineDatabase({ schema: {} })` from a module that this
 * package ships, with the dialect that the contributions for it need.
 */
function implicitDefaultDatabase(dialect: DatabaseDialect): DiscoveredDatabaseDefinition {
  const handler = resolveRuntimeModule(computePackageDir(import.meta.url), dialect === "postgresql" ? "runtime/default-database-postgresql" : "runtime/default-database")
  return { handler, mode: "default", name: "default", schemaSources: [{ handler, tableNames: [] }], source: implicitDefaultSource, tableNames: [] }
}

/** Reports whether a discovered Definition is the implicit default Database, which the app does not own. */
export function isImplicitDefaultDatabase(definition: Pick<DiscoveredDatabaseDefinition, "source">): boolean {
  return definition.source === implicitDefaultSource
}

export interface DatabaseDiscoveryOptions {
  /**
   * What Vite plugins contribute. See `collectDatabaseContributions()`. Contributed Definitions are discovered. Without
   * a Database Definition, tables and uses for the default Database get the implicit default Database, with their
   * dialect.
   */
  contributions?: Partial<CollectedDatabaseContributions>
  /**
   * Without a Database Definition, return the implicit default Database also when no contribution needs it. The Vite
   * plugin sets it, because an enabled database always has a default Database.
   */
  implicitDefault?: boolean
  serverDirs?: string[]
}

/** Source of Database Definitions that Vite plugins contribute. */
export const contributedDatabaseSource = "vite-plugin-contribution"

function createContributedDatabaseDefinition(
  contribution: CollectedDatabaseDefinitionContribution,
  rootDir: string,
  serverDirs: readonly string[] | undefined,
  existing: FoundDatabaseDefinition | undefined,
): FoundDatabaseDefinition {
  const description = `${contribution.definition} (contributed by plugin ${JSON.stringify(contribution.plugin)})`
  if (existing) throw databaseErrorDiagnostics.DATABASE_DUPLICATE_DEFINITION({ database: contribution.name, files: [existing.handler, description] })
  if (!existsSync(contribution.definition)) {
    throw databaseErrorDiagnostics.DATABASE_INVALID_CONTRIBUTION({ problem: `[vitehub] Plugin ${JSON.stringify(contribution.plugin)} contributed Database ${JSON.stringify(contribution.name)} from ${contribution.definition}, which does not exist.` })
  }
  const mode = contribution.name === "default" ? "default" : "named"
  const definition = createDatabaseDefinition(contributedDatabaseSource, contribution.definition, contribution.name, mode)
  // Migrations go where an app Definition with this name would keep them, so adding one later keeps the history.
  definition.migrationsDir = resolve(serverDirs?.[0] ?? resolve(rootDir, "server"), "databases", contribution.name, "migrations")
  definition.contributor = contribution.plugin
  if (contribution.reason) definition.reason = contribution.reason
  return definition
}

export function discoverDatabaseDefinitions(rootDir: string, options: DatabaseDiscoveryOptions = {}): DiscoveredDatabaseDefinition[] {
  const definitions = discoverAppDatabaseDefinitions(rootDir, options)
  if (definitions.length) return definitions
  // The Database primitive adds the default Database once, for every contribution that needs it.
  const implicit = options.implicitDefault || implicitDefaultDatabaseContributions(options.contributions).length > 0
  return implicit ? [implicitDefaultDatabase(resolveImplicitDefaultDialect(options.contributions))] : []
}

function discoverAppDatabaseDefinitions(rootDir: string, options: DatabaseDiscoveryOptions): DiscoveredDatabaseDefinition[] {
  const serverDirs = options.serverDirs ?? [resolve(rootDir, "server")]
  const found = [
    ...serverDirs.flatMap((serverDir, layer) => discoverServerDatabases(serverDir).map(definition => ({ definition, layer }))),
    ...discoverViteDatabases(rootDir).map(definition => ({ definition, layer: 0 })),
  ].filter((entry, index, all) => all.findIndex(item => item.definition.handler === entry.definition.handler) === index)
  for (const contribution of options.contributions?.definitions ?? []) {
    const existing = found.find(entry => entry.definition.name === contribution.name)?.definition
    found.push({ definition: createContributedDatabaseDefinition(contribution, rootDir, serverDirs, existing), layer: 0 })
  }
  // `src/database.ts` keeps its migrations beside it, where Vite suffix Definitions can keep theirs, so it stays alone.
  const viteDefaults = found.filter(entry => entry.definition.source === "vite-database-default")
  const named = found.filter(entry => entry.definition.name !== "default")
  if (viteDefaults.length && named.length) {
    throw databaseErrorDiagnostics.DATABASE_MIXED_DEFINITIONS({ files: definitionFiles(found.map(entry => entry.definition)) })
  }
  const byName = new Map<string, typeof found>()
  for (const entry of found) {
    const entries = byName.get(entry.definition.name) ?? []
    entries.push(entry)
    byName.set(entry.definition.name, entries)
  }
  return [...byName].map(([name, entries]) => mergeLayerDefinitions(name, entries))
    .sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * Database `<name>` keeps its migrations in `server/databases/<name>/migrations/` of the application, also when a Nuxt
 * layer owns the database options. The implicit default Database uses the folder of `server/databases/default.ts`.
 * The Vite forms keep their migrations beside the Definition file.
 */
export function getDefaultMigrationsDir(rootDir: string, definition: DiscoveredDatabaseDefinition, serverDirs: string[] | undefined) {
  const appServerDir = serverDirs?.[0] ?? resolve(rootDir, "server")
  const serverMigrations = resolve(appServerDir, "databases", definition.name, "migrations")
  if (definition.migrationsDir) return relative(rootDir, definition.migrationsDir)
  if (isImplicitDefaultDatabase(definition) || definition.source === "server-databases") return relative(rootDir, serverMigrations)
  return relative(rootDir, resolve(dirname(definition.handler), "migrations"))
}

function normalizeCloudflareConfig(
  value: CloudflareD1BindingConfig | undefined,
  name: string,
  migrationsDir: string,
): ResolvedCloudflareD1BindingConfig | undefined {
  if (!value) return
  return {
    binding: resolveCloudflareD1BindingName(name, value.binding),
    ...(typeof value.databaseId !== "undefined" ? { databaseId: value.databaseId } : {}),
    ...(typeof value.http !== "undefined" ? { http: value.http } : {}),
    ...(typeof value.previewDatabaseId !== "undefined" ? { previewDatabaseId: value.previewDatabaseId } : {}),
    ...(typeof value.databaseName !== "undefined" ? { databaseName: value.databaseName } : {}),
    ...(typeof value.readReplication === "boolean" ? { readReplication: value.readReplication } : {}),
    migrationsDir,
    ...(typeof value.migrationsTable === "string" && value.migrationsTable.trim() ? { migrationsTable: value.migrationsTable.trim() } : {}),
  }
}

function getDefaultConnection(name: string) {
  return {
    authToken: undefined,
    url: name === "default" ? "file:.vitehub/data/database/sqlite.db" : `file:.vitehub/data/database/${name}.sqlite.db`,
  }
}

function hasConnectionValue(value: DatabaseConfigValue | undefined) {
  return typeof value === "string" ? Boolean(value.trim()) : typeof value !== "undefined"
}

function selectConnectionValue(value: DatabaseConfigValue | undefined, fallback: DatabaseConfigValue | undefined) {
  const resolved = resolveConfigValue(value)
  if (typeof resolved === "string" && resolved.trim()) return value
  return typeof value === "object" ? value : fallback
}

function resolveDefinitionConnection(file: string, name: string, fallback?: DatabaseConnectionConfig) {
  const definition = readDefinitionConnectionConfig(file)
  const url = withConfigValueFallback(selectConnectionValue(definition?.url, fallback?.url), getDefaultConnection(name).url)
  if (!hasConnectionValue(url)) return getDefaultConnection(name)
  return {
    authToken: hasConnectionValue(definition?.authToken) ? definition?.authToken : fallback?.authToken,
    url,
  }
}

function createGeneratedSchemaFile(rootDir: string, name: string) {
  return createGeneratedDefinitionPath(rootDir, {
    fileName: `schema/${sanitizeDefinitionFilename(name)}.ts`,
    productName: "database",
  })
}

function createGeneratedDrizzleConfigFile(rootDir: string, name: string) {
  return createGeneratedDefinitionPath(rootDir, {
    fileName: `drizzle/${sanitizeDefinitionFilename(name)}.config.ts`,
    productName: "database",
  })
}

/** Fails for a `database.driver` other than "cloudflare", such as the former "d1", which ViteHub would ignore. */
export function assertDatabaseOptionsDriver(options: { driver?: unknown } | false | undefined): void {
  if (!options || options.driver === undefined || options.driver === "cloudflare") return
  throw databaseErrorDiagnostics.DATABASE_UNKNOWN_DRIVER({ driver: JSON.stringify(options.driver) ?? String(options.driver) })
}

export function resolveDBViteConfig(
  options?: DatabaseBuildOptions,
  rootDir = process.cwd(),
  context: {
    /** Tables that Vite plugins contribute. See `collectDatabaseContributions()`. */
    contributions?: Partial<CollectedDatabaseContributions>
    /** Without a Database Definition, resolve the implicit default Database. See `discoverDatabaseDefinitions()`. */
    implicitDefault?: boolean
    /** Replaces the Provision State read from `provisionRoot`. Inspection passes `{}` to see configured ids only. */
    provisionState?: ProvisionState
    provisionRoot?: string
    serverDirs?: string[]
  } = {},
): ResolvedDBViteConfig | undefined {
  if (options === false) return
  assertDatabaseOptionsDriver(options)

  const definitions = discoverDatabaseDefinitions(rootDir, {
    contributions: context.contributions,
    implicitDefault: context.implicitDefault,
    serverDirs: context.serverDirs,
  })
  if (!definitions.length) {
    // Contributed tables and uses need a Database, so this fails when a plugin contributes one.
    resolveDatabaseContributionTargets([], [...context.contributions?.tables ?? [], ...context.contributions?.uses ?? []])
    return
  }

  const databases: Record<string, ResolvedDrizzleDatabaseConfig> = Object.create(null)
  const cloudflareProjections: Record<string, CloudflareD1Projection> = Object.create(null)
  const generatedDrizzleConfigFilesByDatabase: Record<string, string> = Object.create(null)
  const generatedSchemaFilesByDatabase: Record<string, string> = Object.create(null)
  const provisionState = context.provisionState ?? readProvisionStateSync(context.provisionRoot ?? rootDir)
  const definitionCloudflareByName = new Map<string, DefinitionCloudflareConfig>()
  for (const definition of definitions) {
    const migrationsDir = getDefaultMigrationsDir(rootDir, definition, context.serverDirs)
    const generatedSchemaFile = createGeneratedSchemaFile(rootDir, definition.name)
    generatedDrizzleConfigFilesByDatabase[definition.name] = createGeneratedDrizzleConfigFile(rootDir, definition.name)
    generatedSchemaFilesByDatabase[definition.name] = generatedSchemaFile
    // Postgres Definitions own their connection. SQLite, libSQL, and D1 integration defaults do not apply.
    if (readDatabaseDefinitionDialect(definition.handler) === "postgresql") {
      const url = readDefinitionConnectionConfig(definition.handler)?.url
      const driver = readDatabaseDefinitionDriver(definition.handler)
      const migrationsSchema = readDatabaseDefinitionMigrationsSchema(definition.handler)
      databases[definition.name] = {
        connection: url === undefined ? {} : { url },
        dialect: "postgresql",
        ...driver ? { driver } : {},
        generatedSchemaFile,
        hyperdrive: readDefinitionHyperdriveConfig(definition.handler, definition.name),
        migrationsDir,
        ...migrationsSchema === undefined ? {} : { migrationsSchema },
        mode: definition.mode,
        name: definition.name,
        orm: "drizzle",
      }
      continue
    }
    const definitionCloudflare = readDefinitionCloudflareConfig(definition.handler)
    definitionCloudflareByName.set(definition.name, definitionCloudflare)
    const projection: CloudflareD1Projection = {
      resource: definitionCloudflare.resource,
      ...(definitionCloudflare.readReplication ? { readReplication: definitionCloudflare.readReplication } : {}),
    }
    cloudflareProjections[definition.name] = projection
    const connection = resolveDefinitionConnection(definition.handler, definition.name, options?.connection)
    const defaults = cloudflareOptions(options)
    const effective = mergeCloudflareConfig(defaults, definitionCloudflare.value)
    const defaultD1 = options?.defaultD1
    const binding = resolveCloudflareD1BindingName(definition.name, definitionCloudflare.value?.binding ?? (definition.name === "default" ? defaults?.binding : undefined))
    let cloudflare = normalizeCloudflareConfig(effective, definition.name, migrationsDir)
    if (defaultD1 && definitionCloudflare.resource === "inherited" && !effective?.http) {
      const remoteLibsql = isRemoteLibsqlUrl(connection?.url)
      if (defaultD1.externalBindings.includes(binding) && (!remoteLibsql || effective?.binding)) {
        projection.binding = binding
        projection.externalBinding = true
        cloudflare = normalizeCloudflareConfig({ ...effective, binding }, definition.name, migrationsDir)
      }
      else if (!remoteLibsql) {
        projection.defaultDatabaseName = defaultD1.name
        const migrationsTable = definition.name === "default" ? effective?.migrationsTable
          : definitionCloudflare.value?.migrationsTable ?? `${defaults?.migrationsTable ?? "d1_migrations"}_${Buffer.from(definition.name).toString("hex")}`
        cloudflare = normalizeCloudflareConfig({
          ...effective,
          binding,
          databaseName: defaultD1.name,
          migrationsTable,
        }, definition.name, migrationsDir)
      }
      else cloudflare = undefined
    }
    if (cloudflare) {
      if (definitionCloudflare.resource !== "opaque" && definition.name !== "default" && !definitionCloudflare.value?.binding) {
        cloudflare.binding = resolveCloudflareD1BindingName(definition.name, undefined)
      }
      if (!projection.externalBinding) projection.provisionedId = provisionState.cloudflare?.d1?.[definition.name]
      // HTTP-backed D1 Definitions are served through the HTTP runtime and do
      // not emit native Wrangler `d1_databases` entries. Keep them out of the
      // native projection so their binding names may be reused safely.
      if (definitionCloudflare.resource !== "opaque" && !cloudflare.http && !projection.externalBinding) {
        cloudflare.databaseId = withConfigValueFallback(cloudflare.databaseId, projection.provisionedId)
        const native = resolveCloudflareD1Binding({ ...cloudflare, connectionUrl: connection?.url, database: definition.name }, { provisionState })
        if (native.d1Database) projection.binding = native.bindingName
      }
    }
    databases[definition.name] = {
      cloudflare,
      connection,
      dialect: "sqlite",
      generatedSchemaFile,
      migrationsDir,
      mode: definition.mode,
      name: definition.name,
      orm: "drizzle",
    }
  }

  const dialects = Object.fromEntries(definitions.map(definition => [definition.name, databases[definition.name]!.dialect]))
  const tableContributionsByDatabase = resolveDatabaseContributionTargets(definitions.map(definition => definition.name), context.contributions?.tables ?? [], dialects)
  // Uses add no tables, but their target must exist and have their dialect, as for tables.
  const usesByDatabase = resolveDatabaseContributionTargets(definitions.map(definition => definition.name), context.contributions?.uses ?? [], dialects)
  const migrationContributionsByDatabase = selectMigrationContributions(tableContributionsByDatabase, usesByDatabase)
  const definitionDefaults: ResolvedDBViteConfig["definitionDefaults"] = { cloudflareProjections }
  if (options && options.driver === "cloudflare") definitionDefaults.cloudflare = cloudflareOptions(options) ?? (options.defaultD1 ? undefined : {})
  if (options && options.connection) definitionDefaults.connection = options.connection
  const bindingOwners = new Map<string, string>()
  for (const definition of definitions) {
    // PostgreSQL Definitions never emit native D1 bindings: their `cloudflare` holds Hyperdrive settings.
    const definitionCloudflare = definitionCloudflareByName.get(definition.name)
    if (!definitionCloudflare) continue
    // Opaque Definitions that prove they own their D1 resource, or use D1 HTTP, emit no native D1 binding.
    if (definitionCloudflare.resource === "opaque" && (definitionCloudflare.ownsOpaqueResource === true || definitionCloudflare.opaqueHttpOnly === true)) continue
    const effectiveCloudflare = databases[definition.name]?.cloudflare
    if (effectiveCloudflare?.http) continue
    const canSynthesizeOpaqueBinding = definitionCloudflare.resource !== "opaque"
      || (definitionCloudflare.ownsOpaqueResource === false && definitionCloudflare.opaqueHttpOnly === false)
    const binding = (definitionCloudflare.resource !== "opaque" ? effectiveCloudflare?.binding : undefined)
      ?? definitionCloudflare.opaqueBinding
      ?? (canSynthesizeOpaqueBinding && definitionCloudflare.configured ? resolveCloudflareD1BindingName(definition.name, undefined) : undefined)
    if (!binding) continue
    const previous = bindingOwners.get(binding)
    if (previous && previous !== definition.name) {
      throw databaseErrorDiagnostics.DATABASE_BINDING_CONFLICT({ binding, first: `The Database Definitions "${previous}"`, kind: "D1", second: `"${definition.name}"` })
    }
    bindingOwners.set(binding, definition.name)
  }
  return {
    databaseNames: definitions.map(definition => definition.name),
    databases,
    definitionDefaults,
    definitions,
    generatedDrizzleConfigFile: createGeneratedDefinitionPath(rootDir, {
      fileName: "drizzle.config.ts",
      productName: "database",
    }),
    generatedDrizzleConfigFilesByDatabase,
    generatedSchemaFilesByDatabase,
    migrationContributionsByDatabase,
    rootDir,
    tableContributionsByDatabase,
  }
}
