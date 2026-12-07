import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { promisify } from "node:util"

import { parseSchema } from "../schema.ts"
import { runtimeValueSchema, schemaModuleReference } from "./declarations.ts"
import { isRuntimeEnvEntry, isRuntimeLiteralEntry, isRuntimeProviderEntry } from "./registry.ts"
import { envValueTypeName, parseEnvValue, schemaContainsEnum } from "./values.ts"
import { isViteHubError } from "@vite-hub/runtime"
import { Diagnostic } from "nostics"
import { envSourceFailed, envVariableClash, invalidEnvDeclaration, isAbortError, missingRequiredEnv } from "./errors.ts"

import type { EnvVariableClaim } from "./errors.ts"

import type {
  EnvBuildConfigOptions,
  EnvBuildStaticValue,
  EnvDiagnosticEntry,
  EnvMode,
  EnvRuntimeConfigOptions,
  EnvRuntimeStaticValue,
  EnvRuntimeRegistry,
  EnvRuntimeRegistryValue,
  EnvSource,
  EnvSourceContext,
  EnvValueSchema,
  EnvVariableDeclaration,
  EnvOptions,
  ResolvedEnvEntry,
} from "../types.ts"
import { envErrorDiagnostics } from "../error-diagnostics.ts"

const execFileAsync = promisify(execFile)

const envOptionKeys = new Set<string>(["define", "diagnostics", "prefix", "projectRoot", "providers", "public", "runtimeImports", "server"] satisfies (keyof EnvOptions)[])

export function validateEnvConfigShape(config: EnvOptions | undefined, _target: "vite"): void {
  if (!config) {
    return
  }

  const viteConfig = config
  for (const key of Object.keys(viteConfig)) {
    if (!envOptionKeys.has(key)) {
      const path = `env.${key}`
      throw invalidEnvDeclaration(path, `Invalid declaration at ${path}. Declare Env in env.public, env.define, and env.server.`)
    }
  }

  for (const [key, declaration] of Object.entries(viteConfig.public || {})) {
    assertEnvVariableDeclaration(`env.public.${key}`, declaration)
    if (declaration.secret) {
      const path = `env.public.${key}`
      throw invalidEnvDeclaration(path, `${path} cannot be marked secret.`)
    }
  }

  validateBuildDeclarations(viteConfig.define, "env.define")
}

export function createSourceContext(input: {
  env: Record<string, string | undefined>
  mode: EnvMode
  rootDir: string
}): EnvSourceContext {
  return {
    build: {
      timestamp: () => new Date().toISOString(),
    },
    env: input.env,
    git: {
      branch: async () => {
        const branch = envValue(input.env, ["GIT_BRANCH", "GITHUB_HEAD_REF"])
        if (branch) return branch
        if (Object.hasOwn(input.env, "GITHUB_REF_TYPE") && input.env.GITHUB_REF_TYPE === "branch") {
          const refName = envValue(input.env, ["GITHUB_REF_NAME"])
          if (refName) return refName
        }
        return gitOutput(input.rootDir, ["rev-parse", "--abbrev-ref", "HEAD"])
      },
      commit: async options => {
        const value = envValue(input.env, ["GIT_SHA", "GITHUB_SHA"])
        if (value) return options?.short ? value.slice(0, 7) : value
        return gitOutput(input.rootDir, options?.short ? ["rev-parse", "--short", "HEAD"] : ["rev-parse", "HEAD"])
      },
      tag: async () => {
        const tag = envValue(input.env, ["GIT_TAG"])
        if (tag) return tag
        if (Object.hasOwn(input.env, "GITHUB_REF_TYPE") && input.env.GITHUB_REF_TYPE === "tag") {
          return envValue(input.env, ["GITHUB_REF_NAME"])
        }
        return await gitOutput(input.rootDir, ["describe", "--tags", "--exact-match", "HEAD"]).catch(() => undefined)
      },
    },
    mode: input.mode,
    packageJson: () => readPackageJson(input.rootDir),
    rootDir: input.rootDir,
  }
}

function envValue(env: Record<string, string | undefined>, names: string[]): string | undefined {
  for (const name of names) {
    const value = Object.hasOwn(env, name) ? env[name] : undefined
    if (value) return value
  }
}

export async function resolveBuildConfig(
  declarations: Record<string, EnvBuildConfigOptions | EnvBuildStaticValue | EnvVariableDeclaration> | undefined,
  input: {
    context: EnvSourceContext
    exposure: "compile-time replacement"
    prefix?: string | false
    section: "env.define"
    timing: string
  },
): Promise<{ diagnostics: EnvDiagnosticEntry[], values: Record<string, unknown> }> {
  assertUniqueBuildCanonicalNames(declarations, input.section, input.prefix)
  const diagnostics: EnvDiagnosticEntry[] = []
  const values: Record<string, unknown> = {}

  for (const [key, declaration] of Object.entries(declarations || {})) {
    const result = await resolveBuildConfigValue(declaration, `${input.section}.${key}`, { ...input, prefix: canonicalKey.test(key) ? input.prefix : false })
    setOwnValue(values, key, result.value)
    diagnostics.push(...result.diagnostics)
  }

  return { diagnostics, values }
}

export async function resolveEnvEntries(
  declarations: Record<string, EnvVariableDeclaration> | undefined,
  input: {
    context: EnvSourceContext
    exposure: "build public" | "compile-time replacement" | "public runtime transport" | "server only"
    prefix?: string | false
    section: "env.define" | "env.public" | "env.server"
    timing: string
  },
): Promise<{ diagnostics: EnvDiagnosticEntry[], entries: ResolvedEnvEntry[] }> {
  assertUniqueBuildCanonicalNames(declarations, input.section, input.prefix)
  const entries: ResolvedEnvEntry[] = []
  const diagnostics: EnvDiagnosticEntry[] = []

  for (const [key, declaration] of Object.entries(declarations || {})) {
    const result = await resolveBuildDeclaration(declaration, `${input.section}.${key}`, input, canonicalKey.test(key))
    entries.push({
      key,
      masked: declaration.secret,
      source: result.source,
      type: result.type ?? declaration.type ?? "undefined",
      value: result.value,
    })
    diagnostics.push({
      exposed: declaration.secret ? `${input.exposure}, masked` : input.exposure,
      key: `${input.section}.${key}`,
      masked: declaration.secret,
      mode: input.section === "env.server" ? "runtime" : "build",
      source: result.status === "defaulted" ? "default" : result.source,
      status: result.status,
      timing: input.timing,
      type: result.type ?? declaration.type ?? "undefined",
    })
  }

  return { diagnostics, entries }
}

export interface RuntimeRegistryOptions {
  path?: string
  prefix?: string | false
  /** Accept `env.schemaFrom()`. Only generated modules that import and bind the schema modules set it. */
  schemaModules?: boolean
}

export function createRuntimeRegistry(declarations: EnvRuntimeConfigOptions | undefined, options: RuntimeRegistryOptions = {}): EnvRuntimeRegistry {
  const path = options.path ?? "env"
  try {
    const registry = buildRegistry(declarations, path, options.prefix, options.schemaModules === true)
    assertUniqueCanonicalNames(registry, path)
    return registry
  }
  catch (error) {
    if (isClassifiedError(error)) throw error
    throw invalidEnvDeclaration(path, `Invalid runtime declaration at ${path}. Use env(), a serializable static value, or a nested object.`)
  }
}

const canonicalKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/

const builtInDeclarations = new WeakSet<object>()
const builtInRegistryEntries = new WeakSet<object>()
const packageDeclarations = new WeakMap<EnvVariableDeclaration, Record<string, string> | undefined>()
const packageRegistryEntries = new WeakSet<object>()

export function markPackageServerEnv(declaration: EnvVariableDeclaration, sourcePatterns?: Record<string, string>): EnvVariableDeclaration {
  packageDeclarations.set(declaration, sourcePatterns)
  return declaration
}

function isRuntimeRegistryGroup(value: EnvRuntimeRegistryValue): value is EnvRuntimeRegistry {
  return !isRuntimeEnvEntry(value) && !isRuntimeLiteralEntry(value) && !isRuntimeProviderEntry(value)
}

export function deploymentServerEnvRegistry(registry: EnvRuntimeRegistry): EnvRuntimeRegistry {
  return Object.fromEntries(Object.entries(registry).filter(([, value]) => !packageRegistryEntries.has(value)).map(([key, value]) => [
    key,
    isRuntimeRegistryGroup(value) ? deploymentServerEnvRegistry(value) : value,
  ]))
}

/**
 * Mark the Server Env declarations that ViteHub features add, such as gateway preset values. A clash between an app
 * key and one of them then names the built-in path, so the developer can remove the app key and read that path.
 */
export function markBuiltInServerEnv(declarations: unknown, seen: WeakSet<object> = new WeakSet()): void {
  if (isEnvVariableDeclaration(declarations)) {
    builtInDeclarations.add(declarations)
    return
  }
  if (!isPlainRecordSafe(declarations) || seen.has(declarations)) return
  seen.add(declarations)
  for (const value of Object.values(declarations)) markBuiltInServerEnv(value, seen)
}

function declarationDescription(declaration: EnvVariableDeclaration): { description?: string } {
  return declaration.description === undefined ? {} : { description: declaration.description }
}

function registryEntry<TEntry extends object>(declaration: EnvVariableDeclaration, entry: TEntry): TEntry {
  if (builtInDeclarations.has(declaration)) builtInRegistryEntries.add(entry)
  if (!packageDeclarations.has(declaration)) return entry
  const sourcePatterns = packageDeclarations.get(declaration)
  const configured = sourcePatterns ? { ...entry, sourcePatterns } : entry
  packageRegistryEntries.add(configured)
  return configured
}

function claimCanonicalName(owners: Map<string, EnvVariableClaim>, root: string, canonical: string | undefined, claim: EnvVariableClaim): void {
  if (canonical === undefined) return
  const owner = owners.get(canonical)
  if (owner !== undefined) throw envVariableClash(root, canonical, owner, claim)
  owners.set(canonical, claim)
}

function visitBuildEnvSources(declarations: unknown, path: string, prefix: string | false | undefined, read: (source: Extract<EnvSource, { kind: "env" }>, path: string, declaration: EnvVariableDeclaration) => void): void {
  const visit = (value: unknown, valuePath: string, valuePrefix?: string | false): void => {
    if (isEnvVariableDeclaration(value)) {
      const source = resolveEnvSource(value, valuePath, valuePrefix)
      if (source.kind === "env") read(source, valuePath, value)
      return
    }
    if (!isPlainRecordSafe(value)) return
    for (const [key, child] of Object.entries(value)) {
      visit(child, `${valuePath}.${key}`, canonicalKey.test(key) ? valuePrefix : false)
    }
  }
  visit(declarations, path, prefix)
}

function assertUniqueBuildCanonicalNames(declarations: unknown, path: string, prefix?: string | false): void {
  const owners = new Map<string, EnvVariableClaim>()
  visitBuildEnvSources(declarations, path, prefix, (source, valuePath) => {
    if (source.canonical !== false) claimCanonicalName(owners, path, source.canonical, { builtIn: false, path: valuePath })
  })
}

export function buildEnvVariableNames(options?: EnvOptions): string[] {
  const names = new Set<string>()
  const collect: Parameters<typeof visitBuildEnvSources>[3] = (source, _path, declaration) => {
    if (!declaration.secret) for (const name of source.names ?? [source.name]) names.add(name)
  }
  visitBuildEnvSources(options?.public, "env.public", options?.prefix, collect)
  visitBuildEnvSources(options?.define, "env.define", options?.prefix, collect)
  return [...names].sort()
}

function assertUniqueCanonicalNames(registry: EnvRuntimeRegistry, path: string): void {
  const owners = new Map<string, EnvVariableClaim>()
  const visit = (value: unknown, valuePath: string): void => {
    if (!isPlainRecordSafe(value)) return
    const source = value.source
    if (isPlainRecordSafe(source) && source.kind === "env") {
      if (typeof source.canonical !== "string") return
      claimCanonicalName(owners, path, source.canonical, { builtIn: builtInRegistryEntries.has(value), path: valuePath })
      return
    }
    if (value.kind === "literal" || isPlainRecordSafe(source)) return
    for (const [key, child] of Object.entries(value)) visit(child, `${valuePath}.${key}`)
  }
  visit(registry, path)
}

async function resolveBuildConfigValue(
  declaration: EnvBuildConfigOptions | EnvBuildStaticValue | EnvVariableDeclaration,
  path: string,
  input: {
    context: EnvSourceContext
    exposure: "compile-time replacement"
    prefix?: string | false
    timing: string
  },
): Promise<{ diagnostics: EnvDiagnosticEntry[], value: unknown }> {
  if (isEnvVariableDeclaration(declaration)) {
    const result = await resolveBuildDeclaration(declaration, path, input)
    return {
      diagnostics: [{
        exposed: input.exposure,
        key: path,
        masked: false,
        mode: "build",
        source: result.status === "defaulted" ? "default" : result.source,
        status: result.status,
        timing: input.timing,
        type: result.type ?? declaration.type ?? "undefined",
      }],
      value: result.value,
    }
  }

  if (isBuildStaticValue(declaration)) {
    return { diagnostics: [], value: declaration }
  }

  if (!isPlainRecordSafe(declaration)) {
    throw invalidEnvDeclaration(path, `Invalid build declaration at ${path}. Use env(), a serializable static value, or a nested object.`)
  }

  const value: Record<string, unknown> = {}
  const diagnostics: EnvDiagnosticEntry[] = []
  for (const [key, child] of Object.entries(declaration)) {
    const result = await resolveBuildConfigValue(child, `${path}.${key}`, { ...input, prefix: canonicalKey.test(key) ? input.prefix : false })
    setOwnValue(value, key, result.value)
    diagnostics.push(...result.diagnostics)
  }

  return { diagnostics, value }
}

async function resolveBuildDeclaration(
  declaration: EnvVariableDeclaration,
  path: string,
  input: { context: EnvSourceContext, prefix?: string | false },
  canonical = true,
) {
  if (schemaModuleReference(declaration.schema)) {
    throw invalidEnvDeclaration(path, `${path} uses env.schemaFrom(), which only env.server supports. Build-time values run the schema object itself.`)
  }
  const defaultValue = parseDeclarationDefault(declaration, path)
  const source = resolveEnvSource(declaration, path, canonical ? input.prefix : false)
  const resolvedSource = await resolveSourceValue(source, input.context)
  const defaulted = typeof resolvedSource.value === "undefined"
  const valueForSchema = defaulted ? defaultValue : resolvedSource.value
  if (typeof valueForSchema === "undefined") {
    if (declaration.required) {
      throw missingRequiredEnv(source.kind === "custom" ? "custom" : source.label, `Missing ${path} from ${source.label}.`, path, source.kind === "env" ? source.names || [source.name] : [])
    }
    return { source: resolvedSource.label, status: "missing" as const, value: undefined }
  }

  const value = parseSchema(declaration.schema, valueForSchema, path)
  const type = declaration.type ?? inferTypeName(value)
  return { source: resolvedSource.label, status: defaulted ? "defaulted" as const : "valid" as const, type, value }
}

function parseDeclarationDefault(declaration: EnvVariableDeclaration, path: string): unknown {
  const schema = runtimeValueSchema(declaration)
  return schema && declaration.default !== undefined
    ? parseRuntimeDefault(schema, declaration.default, path)
    : declaration.default
}

function buildRegistry(declarations: EnvRuntimeConfigOptions | undefined, path: string, prefix: string | false | undefined, schemaModules: boolean): EnvRuntimeRegistry {
  if (typeof declarations === "undefined") {
    return {}
  }
  if (!isPlainRecordSafe(declarations)) {
    throw invalidEnvDeclaration(path, `Invalid runtime declaration at ${path}. Use env(), a serializable static value, or a nested object.`)
  }
  try {
    return Object.fromEntries(Object.entries(declarations).map(([key, value]) => {
    const valuePath = `${path}.${key}`
    if (!isEnvVariableDeclaration(value)) {
      if (isRuntimeStaticValue(value)) {
        return [key, { kind: "literal", value }]
      }
      if (!isPlainRecordSafe(value)) {
        throw invalidEnvDeclaration(valuePath, `Invalid runtime declaration at ${valuePath}. Use env(), a serializable static value, or a nested object.`)
      }
      return [key, buildRegistry(value as EnvRuntimeConfigOptions, valuePath, canonicalKey.test(key) ? prefix : false, schemaModules)]
    }
    const source = resolveEnvSource(value, valuePath, canonicalKey.test(key) ? prefix : false)
    if (source.kind !== "env" && source.kind !== "provider") {
      throw invalidEnvDeclaration(valuePath, `Runtime declaration ${valuePath} must use env.source() or env.provider().`)
    }
    const schemaModule = schemaModuleReference(value.schema)
    if (schemaModule) {
      if (!schemaModules) {
        throw invalidEnvDeclaration(valuePath, `Runtime declaration ${valuePath} uses env.schemaFrom(), which only env.server supports.`)
      }
      if (value.type) {
        throw invalidEnvDeclaration(valuePath, `Runtime declaration ${valuePath} uses env.schemaFrom(), so its type comes from the schema. Remove the type option.`)
      }
      return [key, registryEntry(value, {
        default: value.default,
        ...declarationDescription(value),
        required: value.required,
        schemaModule,
        secret: value.secret,
        source,
      })]
    }
    const schema = runtimeValueSchema(value)
    if (!schema) {
      throw invalidEnvDeclaration(valuePath, `Runtime declaration ${valuePath} uses a custom schema object. Server Env runs in the server build, so export the schema from a module and use env.schemaFrom(), or use env(), env.boolean(), env.number(), env.enum(), env.list(), or env.json().`)
    }
    if (schemaContainsEnum(schema) && value.secret) {
      throw invalidEnvDeclaration(valuePath, `Runtime declaration ${valuePath} cannot be a secret enum: generated types, the Console, and errors show its allowed values. Use env({ secret: true }) and check the value in server code.`)
    }
    const type = envValueTypeName(schema)
    if (value.type && value.type !== type) {
      throw invalidEnvDeclaration(valuePath, `Runtime declaration ${valuePath} uses type ${JSON.stringify(value.type)}, but its parser produces ${type}. Use env.boolean(), env.number(), env.enum(), env.list(), or env.json() to parse other types.`)
    }
    return [key, registryEntry(value, {
      default: typeof value.default === "undefined"
        ? undefined
        : parseRuntimeDefault(schema, value.default, valuePath),
      ...declarationDescription(value),
      required: value.required,
      schema,
      secret: value.secret,
      source,
    })]
    }))
  }
  catch (error) {
    if (isClassifiedError(error)) {
      throw error
    }
    throw invalidEnvDeclaration(path, `Invalid runtime declaration at ${path}. Use env(), a serializable static value, or a nested object.`)
  }
}

function isClassifiedError(error: unknown): boolean {
  return isViteHubError(error) || error instanceof Diagnostic
}

function setOwnValue(record: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(record, key, { configurable: true, enumerable: true, value, writable: true })
}

function parseRuntimeDefault(schema: EnvValueSchema, value: unknown, path: string): unknown {
  const typed = schema.kind === "boolean" || schema.kind === "number" ? typeof value === schema.kind : schema.kind === "list" ? Array.isArray(value) : true
  const result = typed ? parseEnvValue(schema, value) : { message: `Expected a ${schema.kind === "list" ? "array" : schema.kind} default.`, success: false as const }
  if (!result.success) {
    throw envErrorDiagnostics.ENV_R0023({ message: `[vitehub] Invalid default for ${path}: ${result.message}` })
  }
  return schema.kind === "json" ? value : result.data
}

const defaultEnvPrefix = "VITEHUB_"

function canonicalEnvName(path: string, prefix: string | false = defaultEnvPrefix): string | undefined {
  return prefix === false ? undefined : `${prefix}${pathToEnvName(path)}`
}

/**
 * Resolve the source of a declaration. An env source reads the canonical name first, then its
 * conventional names: the explicit `env.source()` names, or the unprefixed path name.
 */
export function resolveEnvSource(declaration: EnvVariableDeclaration, path: string, prefix: string | false = defaultEnvPrefix): EnvSource {
  const source = declaration.source ?? inferEnvSource(path)
  const canonical = canonicalEnvName(path, prefix)
  if (source.kind !== "env" || canonical === undefined || source.canonical === false) return source
  if (canonical === "VITEHUB_HOST") {
    throw invalidEnvDeclaration(path, 'VITEHUB_HOST is reserved for deployment host selection. Use env.source("APP_HOST", { canonical: false }) for an application host value, or change the Env prefix.')
  }
  const names = [...new Set([canonical, ...(source.names ?? [source.name])])]
  return names.length === 1
    ? { ...source, canonical }
    : { ...source, canonical, label: `env:${names.join("|")}`, names }
}

function inferTypeName(value: unknown): string {
  if (Array.isArray(value)) {
    return "unknown[]"
  }
  switch (typeof value) {
    case "boolean":
    case "number":
    case "string":
      return typeof value
    case "object":
      return value === null ? "null" : "Record<string, unknown>"
    case "undefined":
      return "undefined"
    default:
      return "unknown"
  }
}

async function resolveSourceValue(source: EnvSource, context: EnvSourceContext): Promise<{ label: string, value: unknown }> {
  switch (source.kind) {
    case "custom":
      return { label: source.label, value: await source.resolver(context) }
    case "env":
      for (const name of source.names || [source.name]) {
        const value = Object.hasOwn(context.env, name) ? context.env[name] : undefined
        if (typeof value !== "undefined" && value !== "") {
          return { label: `env:${name}`, value }
        }
      }
      return { label: source.label, value: undefined }
    case "git-branch":
      return { label: source.label, value: await resolveBuiltInSource(source.label, () => context.git.branch()) }
    case "git-commit":
      return { label: source.label, value: await resolveBuiltInSource(source.label, () => context.git.commit({ short: source.short })) }
    case "git-tag":
      return { label: source.label, value: await resolveBuiltInSource(source.label, () => context.git.tag()) }
    case "build-timestamp":
      return { label: source.label, value: context.build.timestamp() }
    case "package-json":
      return { label: source.label, value: readPath(await resolveBuiltInSource(source.label, () => context.packageJson()), source.path) }
    case "provider":
      throw invalidEnvDeclaration("env", "env.provider() is available only to Server Env at runtime.")
  }
}

async function resolveBuiltInSource<T>(source: string, resolveSource: () => T | Promise<T>): Promise<T> {
  try {
    return await resolveSource()
  }
  catch (cause) {
    if (isAbortError(cause) || isViteHubError(cause)) throw cause
    throw envSourceFailed(source, cause)
  }
}

function validateBuildDeclarations(
  declarations: EnvBuildConfigOptions | undefined,
  path: string,
  ancestors: Set<object> = new Set(),
): void {
  if (typeof declarations === "undefined") return
  if (!isPlainRecordSafe(declarations)) {
    throw invalidEnvDeclaration(path, `Invalid declaration at ${path}. Use env(), a serializable static value, or a nested object.`)
  }
  if (ancestors.has(declarations)) {
    throw invalidEnvDeclaration(path, `Invalid declaration at ${path}. Nested environment declarations cannot contain cycles.`)
  }
  ancestors.add(declarations)
  try {
    for (const [key, declaration] of Object.entries(declarations)) {
      const valuePath = `${path}.${key}`
      if (isEnvVariableDeclaration(declaration)) {
        if (declaration.secret) {
          throw invalidEnvDeclaration(valuePath, `${valuePath} cannot be marked secret because Vite define values are bundled.`)
        }
        continue
      }
      if (isBuildStaticValue(declaration)) continue
      validateBuildDeclarations(declaration as EnvBuildConfigOptions, valuePath, ancestors)
    }
  }
  finally {
    ancestors.delete(declarations)
  }
}

function assertEnvVariableDeclaration(path: string, declaration: unknown): asserts declaration is EnvVariableDeclaration {
  if (!isEnvVariableDeclaration(declaration)) {
    throw invalidEnvDeclaration(path, `Invalid declaration at ${path}. Use env().`)
  }
}

function inferEnvSource(path: string): EnvSource {
  const name = pathToEnvName(path)
  return {
    kind: "env",
    label: `env:${name}`,
    name,
    serializable: true,
  }
}

function pathToEnvName(path: string): string {
  return path
    .split(".")
    .slice(1)
    .flatMap(segment => segmentToEnvParts(segment))
    .filter(Boolean)
    .join("_")
}

function segmentToEnvParts(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .split("_")
    .map(part => part.toUpperCase())
    .filter(Boolean)
}

function isEnvVariableDeclaration(value: unknown): value is EnvVariableDeclaration {
  try {
    return isPlainRecordSafe(value) && value.kind === "env-variable"
  }
  catch {
    return false
  }
}

function isPlainRecordSafe(value: unknown): value is Record<string, unknown> {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return false
    }
    const prototype = Object.getPrototypeOf(value)
    return prototype === null || prototype === Object.prototype
  }
  catch {
    return false
  }
}

function isRuntimeStaticValue(value: unknown): value is EnvRuntimeStaticValue {
  return isBuildStaticValue(value)
}

function isBuildStaticValue(value: unknown, ancestors: Set<object> = new Set()): value is EnvBuildStaticValue {
  try {
    if (value === null) {
      return true
    }
    switch (typeof value) {
      case "boolean":
      case "string":
        return true
      case "number":
        return Number.isFinite(value)
      case "object":
        if (!Array.isArray(value)) {
          return false
        }
        if (ancestors.has(value)) return false
        ancestors.add(value)
        try {
          for (let index = 0; index < value.length; index += 1) {
            if (!Object.hasOwn(value, index) || !isBuildStaticValue(value[index], ancestors)) {
              return false
            }
          }
          return true
        }
        finally {
          ancestors.delete(value)
        }
      default:
        return false
    }
  }
  catch {
    return false
  }
}

async function readPackageJson(rootDir: string): Promise<Record<string, unknown>> {
  const value: unknown = JSON.parse(await readFile(resolve(rootDir, "package.json"), "utf8"))
  if (!isPlainRecordSafe(value)) {
    throw envErrorDiagnostics.ENV_R0012({ message: "package.json must contain an object." })
  }
  return value
}

async function gitOutput(rootDir: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd: rootDir })
  return stdout.trim()
}

function readPath(value: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((current, segment) => {
    if (typeof current !== "object" || current === null) {
      return undefined
    }
    if (!Object.hasOwn(current, segment)) return undefined
    return (current as Record<string, unknown>)[segment]
  }, value)
}
