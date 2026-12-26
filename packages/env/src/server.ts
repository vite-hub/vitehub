export type { EnvAccessContext } from "./bridge.ts"
export type { ViteHubContext } from "@vite-hub/runtime"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { deriveViteHubSecret, viteHubSecretMinimumLength } from "@vite-hub/internal/secret"
import { isViteHubError } from "@vite-hub/runtime"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { standardResultIssues } from "@vite-hub/internal/standard-schema"
import { createConsoleReporter } from "nostics"

import {
  asyncServerEnvRequired,
  envSourceFailed,
  invalidEnvDeclaration,
  invalidRuntimeEnvValue,
  missingRequiredEnv,
} from "./core/errors.ts"
import { SecretEnv } from "./secret.ts"
import { formatStandardIssues, hasResultValue, readStandardValidate } from "./schema.ts"
import { cloudflareEnv, processEnv, readRuntimeEnvValue, runtimeEnv, type RuntimeEnv } from "./internal/runtime-env.ts"
import { isRecord, isRuntimeEnvEntry, isRuntimeLiteralEntry, isRuntimeProviderEntry, runtimeRegistryEntries } from "./core/registry.ts"
import type { RuntimeEnvEntry, RuntimeLiteralEntry, RuntimeProviderEntry } from "./core/registry.ts"
import { envValueTypeName, parseEnvValue, readJsonInput, stringValueSchema } from "./core/values.ts"
import type { EnvValueParseResult } from "./core/values.ts"

import type {
  EnvProvider,
  EnvProviders,
  EnvRuntimeRegistry,
  DeepReadonly,
  LoadServerEnvOptions,
  ServerEnvInspection,
  ServerEnvDescription,
  ServerEnvDescriptionEntry,
  ServerEnvInspectionEntry,
} from "./types.ts"
import { envErrorDiagnostics } from "./error-diagnostics.ts"
import type { ViteHubContext } from "@vite-hub/runtime"

export type { ServerEnvInspection, ServerEnvInspectionEntry, ServerEnvInspectionStatus } from "./types.ts"
export { createSealing, seal, unseal } from "./seal-value.ts"
export type { SealOptions, UnsealErrorCode, UnsealOptions, UnsealSchemaOptions } from "./seal-value.ts"

type ProviderValues = ReadonlyMap<string, unknown>
type ProviderLoads = Map<string, Promise<ProviderValues>>

/**
 * Run `callback` with `env` as the active Cloudflare bindings. Server Env reads them when a call gets no request
 * event, such as for the module bindings of `cloudflare:workers` outside a request.
 */
export function runWithCloudflareEnv<T>(env: RuntimeEnv, callback: () => T): T {
  return runWithActiveCloudflareEnv(env, callback)
}

let warnedGeneratedSecret = false
const maxCachedDerivedSecrets = 256
const derivedSecretCache = new Map<string, string>()

/** Options of `deriveSecret()`. */
export interface DeriveSecretOptions {
  /** The request event. On Cloudflare, ViteHub reads `VITEHUB_SECRET` from its Worker bindings. */
  event?: ViteHubContext
  /** The root secret. Without it, ViteHub reads `VITEHUB_SECRET`. */
  root?: string
}

interface DevelopmentSecret {
  envKey?: string
  generated?: boolean
}

/**
 * Derives a 32-byte hex secret for one purpose from the root app secret, `VITEHUB_SECRET`.
 * It uses HKDF-SHA256, so the result is stable while the root is unchanged and distinct for every purpose.
 * Namespace the purpose to its owner, such as `my-module:session`. ViteHub reserves the `vitehub:` prefix.
 * Throws `ENV_REQUIRED_MISSING` when no root secret is set, and `ENV_RUNTIME_VALUE_INVALID` when it is shorter than 32 characters.
 * Only the generated `#vitehub/env/server` module passes `development`, with the project's development secret.
 */
export async function deriveSecret(purpose: string, options: DeriveSecretOptions = {}, development: DevelopmentSecret = {}): Promise<string> {
  const envRoot = options.root === undefined ? readRuntimeEnvValue("VITEHUB_SECRET", options.event) : undefined
  const devRoot = options.root === undefined && !(typeof envRoot === "string" && envRoot) && development.envKey
    ? readRuntimeEnvValue(development.envKey, options.event)
    : undefined
  const root = options.root ?? (typeof envRoot === "string" && envRoot ? envRoot : undefined) ?? (typeof devRoot === "string" ? devRoot : undefined)
  if (!root) throw missingRequiredEnv("env", "deriveSecret() requires VITEHUB_SECRET. Generate one with `openssl rand -base64 32`.", undefined, ["VITEHUB_SECRET"])
  if (root.length < viteHubSecretMinimumLength) {
    throw invalidRuntimeEnvValue("env", `VITEHUB_SECRET must be at least ${viteHubSecretMinimumLength} characters. Generate one with \`openssl rand -base64 32\`.`, "VITEHUB_SECRET")
  }
  if (!warnedGeneratedSecret && (development.generated || readRuntimeEnvValue("VITEHUB_SECRET_GENERATED", options.event) === "1")) {
    warnedGeneratedSecret = true
    console.warn("[vitehub] A generated development VITEHUB_SECRET is in use. Set VITEHUB_SECRET for deployments: builds never generate one.")
  }
  if (!purpose) return await deriveViteHubSecret(root, purpose)
  const cacheKey = `${root.length}:${root}\0${purpose}`
  const cached = derivedSecretCache.get(cacheKey)
  if (cached !== undefined) return cached
  const derived = await deriveViteHubSecret(root, purpose)
  if (derivedSecretCache.size >= maxCachedDerivedSecrets) {
    const oldest = derivedSecretCache.keys().next().value
    if (oldest !== undefined) derivedSecretCache.delete(oldest)
  }
  derivedSecretCache.set(cacheKey, derived)
  return derived
}

function hasRuntimeName(env: RuntimeEnv, name: string): boolean {
  return Object.hasOwn(env, name) && env[name] !== undefined && env[name] !== ""
}

function readRuntimeSource(entry: RuntimeEnvEntry, env: RuntimeEnv): { found: boolean, name?: string, value?: unknown } {
  for (const name of entry.source.names || [entry.source.name]) {
    if (!hasRuntimeName(env, name)) continue
    const value = env[name]
    const pattern = entry.sourcePatterns?.[name]
    if (!pattern) return { found: true, name, value }
    const trimmed = typeof value === "string" ? value.trim() : ""
    if (new RegExp(pattern, "i").test(trimmed)) return { found: true, name, value: trimmed }
  }
  return { found: false }
}

function runtimeSourceOrigin(entry: RuntimeEnvEntry, env: RuntimeEnv, source: { found: boolean, name?: string, value?: unknown }): Pick<ServerEnvInspectionEntry, "conflict" | "via"> {
  const canonical = entry.source.canonical
  if (!source.found || canonical === undefined || canonical === false) return {}
  if (source.name !== canonical) return { via: "conventional" }
  const conflict = (entry.source.names || [entry.source.name])
    .some(name => name !== canonical && hasRuntimeName(env, name) && env[name] !== source.value)
  return conflict ? { conflict: true, via: "canonical" } : { via: "canonical" }
}

function missingRuntimeValueMessage(entry: RuntimeEnvEntry | RuntimeProviderEntry, path: string): string {
  const supply = entry.source.kind === "env"
    ? `Set ${(entry.source.names || [entry.source.name]).join(" or ")}`
    : "Return it from the provider"
  const fix = entry.secret ? `${supply} or declare it with optional: true.` : `${supply}, give it a default, or declare it with optional: true.`
  return `${path} is required and has no value. Server Env checks every declared value together, so this fails even when code reads only another value. ${fix}`
}

const boundSchemas = new WeakMap<object, (input: unknown) => unknown>()

/**
 * Attach the schemas that `env.schemaFrom()` declarations name. The generated `#vitehub/env/server` module imports
 * each schema module and calls this once, so a missing or wrong export fails when the server starts.
 */
export function bindServerEnvSchemas(registry: EnvRuntimeRegistry, modules: Readonly<Record<string, Readonly<Record<string, unknown>>>>): void {
  for (const { entry, path } of runtimeRegistryEntries(registry)) {
    if (!(isRuntimeEnvEntry(entry) || isRuntimeProviderEntry(entry)) || !entry.schemaModule) continue
    const reference = entry.schemaModule
    const module = Object.hasOwn(modules, reference.module) ? modules[reference.module] : undefined
    const schema = module && Object.hasOwn(module, reference.export) ? module[reference.export] : undefined
    const validate = readStandardValidate(schema, path)
    if (!validate) {
      throw invalidEnvDeclaration(path, `${path} uses env.schemaFrom(${JSON.stringify(reference.module)}, ${JSON.stringify(reference.export)}), but that export is not a Standard Schema.`)
    }
    boundSchemas.set(entry, validate)
  }
}

function parseRuntimeValue(entry: RuntimeEnvEntry | RuntimeProviderEntry, value: unknown, path: string): EnvValueParseResult {
  if (!entry.schemaModule) return parseEnvValue(entry.schema ?? stringValueSchema, value)
  const validate = boundSchemas.get(entry)
  if (!validate) {
    throw invalidEnvDeclaration(path, `${path} uses env.schemaFrom(), but no schema module was loaded for it. Only env.server declarations of hubEnv() support env.schemaFrom().`)
  }
  let input = value
  if (entry.schemaModule.input === "json") {
    const json = readJsonInput(value)
    if (!json.success) return json
    input = json.data
  }
  let result: unknown
  try {
    result = validate(input)
  }
  catch (error) {
    return { message: `The schema threw: ${error instanceof Error ? error.message : String(error)}`, success: false }
  }
  if ((typeof result === "object" || typeof result === "function") && result !== null && typeof Reflect.get(result, "then") === "function") {
    Promise.resolve(result).catch(() => undefined)
    return { message: "The schema is async. Server Env runs schemas synchronously.", success: false }
  }
  const issues = standardResultIssues(result)
  if (issues) return { message: formatStandardIssues(issues), success: false }
  if (!hasResultValue(result)) return { message: "The schema returned no value.", success: false }
  return { data: result.value, success: true }
}

function resolvedRuntimeValue(entry: RuntimeEnvEntry | RuntimeProviderEntry, value: unknown, found: boolean, path: string, snapshot = false): unknown {
  const resolved = found ? value : entry.default
  if (typeof resolved === "undefined") {
    if (entry.required) {
      throw missingRequiredEnv(entry.source.kind, missingRuntimeValueMessage(entry, path), path, entry.source.kind === "env" ? entry.source.names || [entry.source.name] : [])
    }
    return undefined
  }
  const parsed = parseRuntimeValue(entry, resolved, path)
  if (!parsed.success) {
    const message = entry.secret
      ? entry.schemaModule ? "The value does not match its schema." : "The value does not match its declared type."
      : parsed.message
    throw invalidRuntimeEnvValue(entry.source.kind, `Invalid ${path} from ${entry.source.kind}. ${message}`, path)
  }
  const data = snapshot ? snapshotValue(parsed.data) : parsed.data
  return entry.secret ? new SecretEnv(data) : data
}

function resolveRegistryValue(value: unknown, env: RuntimeEnv, path: string): unknown {
  if (isRuntimeLiteralEntry(value)) return value.value
  if (isRuntimeEnvEntry(value)) {
    const source = readRuntimeSource(value, env)
    return resolvedRuntimeValue(value, source.value, source.found, path)
  }
  if (isRuntimeProviderEntry(value)) throw asyncServerEnvRequired(path)
  if (!isRecord(value)) return undefined
  const output: Record<string, unknown> = Object.create(null)
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`
    if (isRuntimeProviderEntry(child)) {
      Object.defineProperty(output, key, {
        enumerable: true,
        get() {
          throw asyncServerEnvRequired(childPath)
        },
      })
    }
    else {
      output[key] = resolveRegistryValue(child, env, childPath)
    }
  }
  return output
}

function cloneStructuredValue(value: unknown): unknown {
  if (value instanceof SecretEnv) {
    const inner = value.unseal()
    return typeof inner === "object" && inner !== null ? new SecretEnv(cloneStructuredValue(inner)) : value
  }
  if (Array.isArray(value)) return value.map(cloneStructuredValue)
  if (typeof value === "object" && value !== null) {
    const prototype: unknown = Object.getPrototypeOf(value)
    if (prototype !== null && Object.getPrototypeOf(prototype) === null) {
      const copy: Record<string, unknown> = {}
      for (const key of Object.keys(value)) {
        copy[key] = cloneStructuredValue(Reflect.get(value, key))
      }
      return copy
    }
  }
  return value
}

function copyPlainNamespaces(value: object, cloneValues: boolean): object {
  const output: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(value)) {
    const item: unknown = Reflect.get(value, key)
    output[key] = isNamespace(item)
      ? copyPlainNamespaces(item, cloneValues)
      : cloneValues
        ? cloneStructuredValue(item)
        : item
  }
  return output
}

function copyNamespaces(value: object, cloneValues: boolean): object {
  const descriptors = Object.getOwnPropertyDescriptors(value)
  for (const descriptor of Object.values(descriptors)) {
    if (!("value" in descriptor)) continue
    if (isNamespace(descriptor.value)) descriptor.value = copyNamespaces(descriptor.value, cloneValues)
    else if (cloneValues) descriptor.value = cloneStructuredValue(descriptor.value)
  }
  return Object.create(null, descriptors)
}

function isNamespace(value: unknown): value is object {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === null
}

function providerFor(name: string, providers: EnvProviders | undefined): EnvProvider {
  let provider: EnvProvider | undefined
  try {
    const configured = providers && Object.hasOwn(providers, name)
      ? providers[name]
      : undefined
    if (configured && typeof configured === "object" && typeof configured.read === "function") {
      const read = configured.read
      provider = { read: input => read.call(configured, input) }
    }
  }
  catch (cause) {
    throw envSourceFailed("provider", cause)
  }
  if (!provider) {
    throw envErrorDiagnostics.ENV_R0019({ message: "The configured Server Env provider is unavailable or invalid." })
  }
  return provider
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason === undefined
    ? Object.assign(envErrorDiagnostics.ENV_R0020({ message: "Server Env loading was aborted." }), { name: "AbortError" })
    : signal.reason
}

async function withAbort<T>(operation: () => Promise<T> | T, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return await operation()
  if (signal.aborted) throw abortReason(signal)
  return await new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortReason(signal))
    signal.addEventListener("abort", abort, { once: true })
    const pending = Promise.resolve().then(() => {
      if (signal.aborted) throw abortReason(signal)
      return operation()
    })
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

function isCancellation(error: unknown, signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted && error === abortReason(signal))
}

async function readProvider(
  provider: EnvProvider,
  input: Parameters<EnvProvider["read"]>[0],
  signal: AbortSignal | undefined,
): Promise<unknown> {
  try {
    return await withAbort(() => provider.read(input), signal)
  }
  catch (cause) {
    if (isCancellation(cause, signal)) throw cause
    throw envSourceFailed("provider", cause)
  }
}

function collectProviderKeys(value: unknown): Map<string, Set<string>> {
  const requests = new Map<string, Set<string>>()
  for (const { entry } of runtimeRegistryEntries(value)) {
    if (!isRuntimeProviderEntry(entry)) continue
    let keys = requests.get(entry.source.provider)
    if (!keys) {
      keys = new Set()
      requests.set(entry.source.provider, keys)
    }
    keys.add(entry.source.key)
  }
  return requests
}

function normalizeProviderValues(value: unknown, keys: readonly string[]): ProviderValues {
  let record: Record<string, unknown> | undefined
  try {
    if (isRecord(value)) record = value
  }
  catch (cause) {
    throw envSourceFailed("provider", cause)
  }
  if (!record) {
    throw invalidRuntimeEnvValue("provider", "A Server Env provider must return a plain record.")
  }
  let prototype: object | null
  try {
    prototype = Object.getPrototypeOf(record)
  }
  catch (cause) {
    throw envSourceFailed("provider", cause)
  }
  if (prototype !== null && prototype !== Object.prototype) {
    throw invalidRuntimeEnvValue("provider", "A Server Env provider must return a plain record.")
  }
  const output = new Map<string, unknown>()
  for (const key of keys) {
    let descriptor: PropertyDescriptor | undefined
    try {
      descriptor = Object.getOwnPropertyDescriptor(record, key)
    }
    catch (cause) {
      throw envSourceFailed("provider", cause)
    }
    if (!descriptor) {
      output.set(key, undefined)
      continue
    }
    if (!("value" in descriptor)) {
      throw invalidRuntimeEnvValue("provider", "A Server Env provider returned an accessor instead of a value.")
    }
    output.set(key, descriptor.value)
  }
  return output
}

function createProviderLoads(
  registry: EnvRuntimeRegistry<never>,
  localEnv: Readonly<Record<string, unknown>>,
  options: LoadServerEnvOptions,
): ProviderLoads {
  if (options.signal?.aborted) throw abortReason(options.signal)
  const loads: ProviderLoads = new Map()
  for (const [name, requested] of collectProviderKeys(registry)) {
    const keys = Object.freeze([...requested])
    const load = Promise.resolve()
      .then(() => providerFor(name, options.providers))
      .then(provider => readProvider(provider, { env: localEnv, keys, signal: options.signal, ...(options.access ? { access: options.access } : {}) }, options.signal))
      .then(value => normalizeProviderValues(value, keys))
      .catch((cause) => {
        if (options.signal?.aborted) throw abortReason(options.signal)
        if (isCancellation(cause, options.signal) || isViteHubError(cause)) throw cause
        throw envSourceFailed("provider", cause)
      })
    loads.set(name, load)
  }
  return loads
}

async function providerValue(entry: RuntimeProviderEntry, loads: ProviderLoads): Promise<unknown> {
  const load = loads.get(entry.source.provider)
  if (!load) throw envSourceFailed("provider", envErrorDiagnostics.ENV_R0021({ message: "The Server Env provider was not loaded." }))
  return (await load).get(entry.source.key)
}

const skipProviderValue = Symbol("vitehub.env.skip-provider")

function localRegistryValue(value: unknown, env: RuntimeEnv, tolerateInvalid: boolean, path: string): unknown {
  if (isRuntimeLiteralEntry(value)) return snapshotValue(value.value)
  if (isRuntimeProviderEntry(value)) return skipProviderValue
  if (isRuntimeEnvEntry(value)) {
    try {
      const source = readRuntimeSource(value, env)
      return resolvedRuntimeValue(value, source.value, source.found, path, true)
    }
    catch (error) {
      if (!tolerateInvalid) throw error
      return skipProviderValue
    }
  }
  if (!isRecord(value)) return skipProviderValue
  const output: Record<string, unknown> = Object.create(null)
  for (const [key, child] of Object.entries(value)) {
    const resolved = localRegistryValue(child, env, tolerateInvalid, `${path}.${key}`)
    if (resolved !== skipProviderValue) output[key] = resolved
  }
  return Object.freeze(output)
}

function createLocalEnv(
  registry: EnvRuntimeRegistry<never>,
  env: RuntimeEnv,
  tolerateInvalid: boolean,
): Readonly<Record<string, unknown>> {
  return localRegistryValue(registry, env, tolerateInvalid, "env.server") as Readonly<Record<string, unknown>>
}

async function loadRegistryValue(
  value: unknown,
  env: RuntimeEnv,
  loads: ProviderLoads,
  path: string,
): Promise<unknown> {
  if (isRuntimeLiteralEntry(value)) return snapshotValue(value.value)
  if (isRuntimeEnvEntry(value)) {
    const source = readRuntimeSource(value, env)
    return resolvedRuntimeValue(value, source.value, source.found, path, true)
  }
  if (isRuntimeProviderEntry(value)) {
    const resolved = await providerValue(value, loads)
    return resolvedRuntimeValue(value, resolved, typeof resolved !== "undefined", path, true)
  }
  if (!isRecord(value)) return undefined

  const output: Record<string, unknown> = Object.create(null)
  for (const [key, child] of Object.entries(value)) {
    output[key] = await loadRegistryValue(child, env, loads, `${path}.${key}`)
  }
  return Object.freeze(output)
}

function snapshotValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(snapshotValue))
  if (isRecord(value) && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotValue(item)])))
  }
  return value
}

function inspectionStatus(
  entry: RuntimeEnvEntry | RuntimeProviderEntry,
  value: unknown,
  found: boolean,
  path: string,
): ServerEnvInspectionEntry["status"] {
  if (!found && typeof entry.default !== "undefined") {
    return !entry.schemaModule || parseRuntimeValue(entry, entry.default, path).success ? "defaulted" : "invalid"
  }
  if (!found || typeof value === "undefined") return "missing"
  return parseRuntimeValue(entry, value, path).success ? "available" : "invalid"
}

function inspectionPath(path: string): { path?: string } {
  if (path.length > 256) return {}
  return /^(?:env|runtime)(?:\.[A-Za-z_$][A-Za-z0-9_$-]{0,63}){0,8}$/.test(path) ? { path } : {}
}

const hostVariableName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

async function inspectRegistryEntry(
  value: unknown,
  env: RuntimeEnv,
  options: LoadServerEnvOptions,
  loads: ProviderLoads,
  path: string,
  entries: ServerEnvInspectionEntry[],
): Promise<void> {
  if (isRuntimeLiteralEntry(value)) {
    entries.push({ ...describeRegistryEntry(value, path), status: "available" })
    return
  }
  if (isRuntimeEnvEntry(value)) {
    const source = readRuntimeSource(value, env)
    const name = source.name !== undefined && hostVariableName.test(source.name) ? { name: source.name } : {}
    entries.push({ ...name, ...describeRegistryEntry(value, path), status: inspectionStatus(value, source.value, source.found, path), ...runtimeSourceOrigin(value, env, source) })
    return
  }
  if (isRuntimeProviderEntry(value)) {
    try {
      const resolved = await providerValue(value, loads)
      entries.push({ ...describeRegistryEntry(value, path), status: inspectionStatus(value, resolved, typeof resolved !== "undefined", path) })
    }
    catch (error) {
      if (isCancellation(error, options.signal)) throw error
      entries.push({ ...describeRegistryEntry(value, path), status: "error" })
    }
    return
  }
}

interface ServerEnvCacheMeta {
  readonly names: readonly string[]
  readonly hasProviders: boolean
  readonly hasStructured: boolean
}

const registryCacheMetas = new WeakMap<EnvRuntimeRegistry<never>, ServerEnvCacheMeta | null>()
const resolvedServerEnvs = new WeakMap<EnvRuntimeRegistry<never>, { values: readonly unknown[], value: unknown }>()

function registryCacheMeta(registry: EnvRuntimeRegistry<never>): ServerEnvCacheMeta | null {
  const known = registryCacheMetas.get(registry)
  if (known !== undefined) return known
  const seen = new Set<string>()
  const names: string[] = []
  let hasProviders = false
  let hasStructured = false
  for (const { entry } of runtimeRegistryEntries(registry)) {
    if (isRuntimeProviderEntry(entry)) {
      hasProviders = true
      continue
    }
    if (!isRuntimeEnvEntry(entry)) continue
    if (entry.schemaModule) {
      registryCacheMetas.set(registry, null)
      return null
    }
    const kind = entry.schema?.kind
    if (kind === "array" || kind === "json" || kind === "list" || kind === "object") {
      hasStructured = true
    }
    for (const name of entry.source.names || [entry.source.name]) {
      if (seen.has(name)) continue
      seen.add(name)
      names.push(name)
    }
  }
  const meta: ServerEnvCacheMeta = { names, hasProviders, hasStructured }
  registryCacheMetas.set(registry, meta)
  return meta
}

function isCacheableEnvValue(value: unknown): boolean {
  return value === undefined || typeof value === "string" || typeof value === "number" || typeof value === "boolean"
}

function resolveServerEnvValue(
  registry: EnvRuntimeRegistry<never>,
  event: ViteHubContext | undefined,
): unknown {
  const meta = registryCacheMeta(registry)
  if (!meta || getViteHubTestMode()) return resolveRegistryValue(registry, runtimeEnv(event), "env.server")
  const host = processEnv()
  const cloudflare = cloudflareEnv(event)
  const { names, hasProviders, hasStructured } = meta
  let cached = resolvedServerEnvs.get(registry)
  let hit = cached !== undefined
  if (hit && cached) {
    for (let index = 0; index < names.length; index++) {
      const name = names[index]!
      const current = cloudflare && Object.hasOwn(cloudflare, name)
        ? cloudflare[name]
        : Object.hasOwn(host, name)
          ? host[name]
          : undefined
      if (!Object.is(current, cached.values[index])) {
        hit = false
        break
      }
    }
  }
  if (!hit || !cached) {
    const values: unknown[] = []
    let cacheable = true
    for (let index = 0; index < names.length; index++) {
      const name = names[index]!
      const current = cloudflare && Object.hasOwn(cloudflare, name)
        ? cloudflare[name]
        : Object.hasOwn(host, name)
          ? host[name]
          : undefined
      if (!isCacheableEnvValue(current)) {
        cacheable = false
        break
      }
      values.push(current)
    }
    if (!cacheable) return resolveRegistryValue(registry, runtimeEnv(event), "env.server")
    cached = { values, value: resolveRegistryValue(registry, runtimeEnv(event), "env.server") }
    resolvedServerEnvs.set(registry, cached)
  }
  const value = cached.value
  if (!isNamespace(value)) return hasStructured ? cloneStructuredValue(value) : value
  return hasProviders ? copyNamespaces(value, hasStructured) : copyPlainNamespaces(value, hasStructured)
}

/**
 * Apps call `useServerEnv()` on hot paths, often once per listed row. The result is reused while every name the
 * registry reads holds the same value, so a call does not copy the whole env and parse each declaration again. Each
 * call still gets its own records.
 */
export function resolveServerEnv<TServerEnv extends Record<string, unknown> = Record<string, unknown>>(
  registry: EnvRuntimeRegistry<TServerEnv>,
  event?: ViteHubContext,
): TServerEnv {
  // SAFETY: resolveRegistryValue builds the record matching the declarations in `registry`.
  return resolveServerEnvValue(registry, event) as TServerEnv
}

export async function loadServerEnv<TServerEnv extends Record<string, unknown> = Record<string, unknown>>(
  registry: EnvRuntimeRegistry<TServerEnv>,
  event?: ViteHubContext,
  options: LoadServerEnvOptions = {},
): Promise<DeepReadonly<TServerEnv>> {
  if (options.signal?.aborted) throw abortReason(options.signal)
  const env = runtimeEnv(event)
  const localEnv = createLocalEnv(registry, env, false)
  const loads = createProviderLoads(registry, localEnv, options)
  await Promise.all(loads.values())
  if (options.signal?.aborted) throw abortReason(options.signal)
  const value = await loadRegistryValue(registry, env, loads, "env.server")
  if (options.signal?.aborted) throw abortReason(options.signal)
  return value as DeepReadonly<TServerEnv>
}

/** Describe declarations without loading host values or calling providers. */
export function describeServerEnv(registry: EnvRuntimeRegistry): ServerEnvDescription {
  const entries: ServerEnvDescriptionEntry[] = []
  for (const { entry: value, path } of runtimeRegistryEntries(registry)) {
    if (isRuntimeLiteralEntry(value) || isRuntimeEnvEntry(value) || isRuntimeProviderEntry(value)) entries.push(describeRegistryEntry(value, path))
  }
  return { entries }
}

function describeRegistryEntry(value: RuntimeEnvEntry | RuntimeProviderEntry | RuntimeLiteralEntry, path: string): ServerEnvDescriptionEntry {
  if (isRuntimeLiteralEntry(value)) return { ...inspectionPath(path), source: "literal", secret: false, required: false, hasDefault: false }
  const names = isRuntimeEnvEntry(value) ? (value.source.names || [value.source.name]).filter(name => hostVariableName.test(name)) : []
  return {
    ...inspectionPath(path),
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(names.length ? { names } : {}),
    source: value.source.kind,
    ...(isRuntimeProviderEntry(value) && /^[A-Za-z0-9_-]{1,64}$/.test(value.source.provider) ? { provider: value.source.provider } : {}),
    secret: value.secret,
    required: value.required,
    hasDefault: value.default !== undefined,
    type: value.schemaModule ? "unknown" : value.secret && value.schema?.kind === "enum" ? "enum" : envValueTypeName(value.schema ?? stringValueSchema),
  }
}

/** A required Server Env value that the host does not set. */
export interface MissingServerEnvValue {
  /** The host variables that can supply the value. */
  names: readonly string[]
  path: string
}

const reportDiagnostic = createConsoleReporter()

/**
 * Logs one `ENV_SERVER_VALUES_MISSING` warning that names each required env-backed Server Env value without a value or
 * a default, so a server says so when it starts and not on the first request that reads Server Env. Provider values are
 * not read: `loadServerEnv()` reports them. Returns the values that the warning names.
 */
export function warnMissingServerEnv(registry: EnvRuntimeRegistry, event?: ViteHubContext): MissingServerEnvValue[] {
  const env = runtimeEnv(event)
  const missing: MissingServerEnvValue[] = []
  for (const { entry, path } of runtimeRegistryEntries(registry)) {
    if (!isRuntimeEnvEntry(entry) || !entry.required || entry.default !== undefined) continue
    if (readRuntimeSource(entry, env).found) continue
    missing.push({ names: entry.source.names || [entry.source.name], path })
  }
  if (missing.length === 0) return missing
  const values = missing.map(({ path, names }) => `${path} (set ${names.map(name => hostVariableName.test(name) ? name : JSON.stringify(name)).join(" or ")})`).join(", ")
  reportDiagnostic(envErrorDiagnostics.ENV_SERVER_VALUES_MISSING({ values }), {})
  return missing
}

/** Returns whether an inspection entry makes `loadServerEnv()` fail: invalid, provider error, or required and missing. */
export function isBlockingServerEnvEntry(entry: ServerEnvInspectionEntry): boolean {
  return entry.status === "invalid" || entry.status === "error" || (entry.required && entry.status === "missing")
}

export async function inspectServerEnv(
  registry: EnvRuntimeRegistry,
  event?: ViteHubContext,
  options: LoadServerEnvOptions = {},
): Promise<ServerEnvInspection> {
  if (options.signal?.aborted) throw abortReason(options.signal)
  const env = runtimeEnv(event)
  const localEnv = createLocalEnv(registry, env, true)
  const loads = createProviderLoads(registry, localEnv, options)
  await Promise.allSettled(loads.values())
  if (options.signal?.aborted) throw abortReason(options.signal)
  const entries: ServerEnvInspectionEntry[] = []
  for (const { entry, path } of runtimeRegistryEntries(registry)) {
    await inspectRegistryEntry(entry, env, options, loads, path, entries)
  }
  if (options.signal?.aborted) throw abortReason(options.signal)
  return Object.freeze({ entries: Object.freeze(entries.map(entry => Object.freeze(entry))) })
}
