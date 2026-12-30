import type { ViteHubCliContext } from "./cli.ts"
import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { isRecordOrFunction as isObject } from "./object.ts"
import { isOutdatedOperationRpc, operationRpcBase, operationRpcPath } from "./operation-rpc-path.ts"

import { hasOperationDefinition, invalidDefinition, isOperation, isSectionId, nameOperationFromPath, operationCallers, operationErrorOf, reservedOperationNamespaces } from "./operation-definition.ts"
import type { AnyOperation, OperationAccess, OperationActor, OperationApp, OperationKind, OperationUser } from "./operation-definition.ts"
import { createRegistry } from "whocalls"
import { createClient } from "whocalls/client"
import type { CallContext, Failure, Registry, RegistryOptions, Result, Verdict } from "whocalls"
import packageJson from "../package.json" with { type: "json" }

export * from "./operation-definition.ts"
export type { Failure, Result } from "whocalls"
export { failureStatus } from "whocalls/http"

export { operationRpcBase, operationRpcPath }
/** Header that proves the caller is not a browser page. A foreign page cannot send it without a CORS preflight. */
export const operationRpcHeader = "x-vitehub-console"
/** Response header of the local dev RPC. Its value is {@link projectRootHash} of the project that the server runs. */
export const operationRootHeader = "x-vitehub-root"
export const operationExpectedRootsHeader = "x-vitehub-expected-roots"
/** A short stable hash of a project root. The CLI uses it to see that the dev server runs its own project. */
export function projectRootHash(root: string): string {
  const normalized = root.replace(/\\/g, "/").replace(/\/+$/, "")
  let first = 0xdeadbeef
  let second = 0x41c6ce57
  for (let index = 0; index < normalized.length; index++) {
    const code = normalized.charCodeAt(index)
    first = Math.imul(first ^ code, 2654435761)
    second = Math.imul(second ^ code, 1597334677)
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507) ^ Math.imul(second ^ (second >>> 13), 3266489909)
  second = Math.imul(second ^ (second >>> 16), 2246822507) ^ Math.imul(first ^ (first >>> 13), 3266489909)
  return `${(second >>> 0).toString(16).padStart(8, "0")}${(first >>> 0).toString(16).padStart(8, "0")}`
}
/** Header that names the tool behind a call. `cli` marks `vitehub` commands. */
export const operationSurfaceHeader = "x-vitehub-surface"
/** Generated CLI commands ask the server to check confirmation after it parses the input. */
export const operationConfirmationHeader = "x-vitehub-confirmation"

/** The team that a Console call acts on, by id or slug. Only an account-wide API key may name a team other than its own. */
export const consoleTeamHeader = "x-vitehub-team"

/** A validated contribution with the plugin that added it. */
export interface CollectedOperationContribution {
  module: string
  export: string
  path?: string
  plugin: string
  load?: () => Promise<unknown>
  runtime?: false
}

/** The Vite plugin name shared by its operations and its Console sections. */
export function operationPluginName(plugin: object): string {
  const name: unknown = Reflect.get(plugin, "name")
  return String(name) === name && name ? name : "unnamed plugin"
}

/** Reads `plugin.vitehub.operations` from resolved Vite plugins. The same module and export from two plugins counts once. */
export async function collectOperationContributions(plugins: readonly unknown[]): Promise<CollectedOperationContribution[]> {
  const collected = new Map<string, CollectedOperationContribution>()
  for (const plugin of plugins) {
    if (!isObject(plugin) || !Object.hasOwn(plugin, "vitehub")) continue
    const declared: unknown = Reflect.get(Object(Reflect.get(plugin, "vitehub")), "operations")
    if (declared === undefined) continue
    const entries: unknown = declared instanceof Function ? await declared() : declared
    const owner = operationPluginName(plugin)
    if (!Array.isArray(entries)) throw internalErrorDiagnostics.INTERNAL_B0048({ message: `[vitehub] ${owner} sets vitehub.operations, which must be a list of { module, export }.` })
    for (const entry of entries as unknown[]) {
      if (!isObject(entry) || String(entry.module) !== entry.module || !entry.module) {
        throw internalErrorDiagnostics.INTERNAL_B0048({ message: `[vitehub] ${owner} contributes an operation entry without a module.` })
      }
      const exportName = String(entry.export) === entry.export && entry.export ? entry.export : "default"
      const key = `${entry.module}#${exportName}`
      if (collected.has(key)) continue
      collected.set(key, {
        module: entry.module,
        export: exportName,
        ...(String(entry.path) === entry.path && entry.path ? { path: entry.path } : {}),
        plugin: owner,
        ...(entry.load instanceof Function ? { load: entry.load as () => Promise<unknown> } : {}),
        ...(entry.runtime === false ? { runtime: false as const } : {}),
      })
    }
  }
  return [...collected.values()]
}

/**
 * Operations of one module export, flat. A single operation or an array both work. `path` names an operation without a
 * name, as {@link nameOperationFromPath} does. A file in a section folder without operations is a helper.
 */
export function operationsOf(value: unknown, path?: string): AnyOperation[] {
  const listed = Array.isArray(value)
  const list: unknown[] = listed ? value : [value]
  if (path?.includes("/") && !list.some(item => hasOperationDefinition(item, true))) return []
  const operations: AnyOperation[] = []
  for (const entry of list) {
    const item = nameOperationFromPath(entry, path, listed)
    if (!isOperation(item)) {
      throw invalidDefinition(isObject(item) ? item.name : undefined, "a contributed export must hold defineOperation() results.")
    }
    operations.push(item)
  }
  return operations
}

export type OperationRegistry = Registry<OperationApp, readonly AnyOperation[]>

/** The CLI namespace and command of an operation: the first word of its whocalls command, and the rest. */
export function operationCliPath(operation: Pick<AnyOperation, "cli" | "name">): { command: string, namespace: string } {
  const [namespace = "", ...command] = commandOf(operation)
  return { command: command.join(" "), namespace }
}

/** The command words of an operation. Defaults to the segments of its name: `app-env.set` is `app-env set`. */
export function commandOf(operation: Pick<AnyOperation, "cli" | "name">): string[] {
  return operation.cli?.command ?? operation.name.split(".")
}

/**
 * Build the whocalls registry. Each operation gets its Console section access as `allow`. A name that two plugins
 * contribute fails with `INTERNAL_B0048`, a reserved CLI namespace with `INTERNAL_R0020`; whocalls checks the rest.
 * The registry turns thrown errors into an `OperationError`, since each built package has its own copy of that class.
 */
export function createOperationRegistry(sources: Iterable<{ operations: readonly AnyOperation[], plugin?: string }>, options: Pick<RegistryOptions<OperationApp>, "unknown"> = {}): OperationRegistry {
  const byName = new Map<string, { operation: AnyOperation, plugin?: string }>()
  for (const source of sources) {
    for (const operation of source.operations) {
      const existing = byName.get(operation.name)
      if (existing && existing.operation !== operation) {
        const owners = [existing.plugin, source.plugin].filter(Boolean).join(" and ")
        throw internalErrorDiagnostics.INTERNAL_B0048({ message: `[vitehub] Two operations are named ${JSON.stringify(operation.name)}${owners ? ` (${owners})` : ""}.` })
      }
      byName.set(operation.name, { operation, ...(source.plugin ? { plugin: source.plugin } : {}) })
    }
  }
  const operations = [...byName.values()].map(entry => entry.operation).sort((left, right) => left.name.localeCompare(right.name))
  for (const operation of operations) {
    if (operation.exclude?.cli !== undefined) continue
    const { namespace } = operationCliPath(operation)
    if (reservedOperationNamespaces.includes(namespace)) {
      throw invalidDefinition(operation.name, `the CLI namespace ${JSON.stringify(namespace)} is reserved for built-in commands. Set cli.command to other words.`)
    }
  }
  return createRegistry(operations.map(operation => ({ ...operation, allow: sectionAllow(operation), run: registryRun(operation) })), { ...options, name: "vitehub", version: packageJson.version, callers: [...operationCallers] })
}

function registryRun(operation: AnyOperation): AnyOperation["run"] {
  return async (input, ctx) => {
    try {
      return await operation.run(input, ctx)
    }
    catch (error) {
      throw operationErrorOf(error)
    }
  }
}

function sectionAllow(operation: AnyOperation): (ctx: CallContext<OperationApp>, input?: unknown) => Verdict {
  return (ctx, input) => {
    const { access } = ctx.app
    if (input === undefined) return operationListed(access, operation) ? true : operationAccessDenial(operation.name, operationSection(operation, undefined))
    const section = operationSection(operation, input)
    if (!operationAccessAllows(access, section)) return operationAccessDenial(operation.name, section)
    if (!operationAccessAllows(access, section, operationCall(operation, input))) return { needs: `the ${JSON.stringify(section)} section without ":read" in console.authorize, since ${operation.name} is a ${operation.kind} operation` }
    return true
  }
}

/**
 * What `console.authorize` allows for a person. Agents and MCP have no browser request, so the Console installs this
 * resolver, and it calls `authorize` with a request that carries no headers. Without `console.authorize` it returns
 * `"all"`, and the `include` list of the agent is the only gate.
 */
export type OperationSectionResolver = (call: { actor?: OperationActor, user: OperationUser | null }) => Promise<"all" | readonly string[]>

export { installOperationRegistry, installOperationRegistryLoader, installOperationSectionResolver, installedOperationRegistry, installedOperationSectionResolver } from "./operation-registry.ts"

/**
 * The section that grants a call, or `false` for any Console user. `undefined` means the input names no valid section.
 * A scoped operation answers `"<section>:<scope>"`, such as `"blob:media"`.
 */
export function operationSection(operation: Pick<AnyOperation, "scope" | "section">, input: unknown): string | false | undefined {
  if (operation.section === false) return false
  // SAFETY: Callers pass input that the operation schema accepted.
  const section = operation.section instanceof Function ? (operation.section as (value: unknown) => string | undefined)(input) : operation.section
  if (!isSectionId(section)) return undefined
  if (!operation.scope) return section
  // SAFETY: operation.scope receives input already validated by the operation schema.
  const scope = (operation.scope as (value: unknown) => string | undefined)(input)
  return isSectionScope(scope) ? `${section}:${scope}` : section
}

/** The suffix of a section grant that allows only reads, such as `"kv:read"`. */
export const readOnlySectionSuffix = ":read"


function isSectionScope(scope: unknown): scope is string {
  return isSectionId(scope) && scope !== "read"
}

function grantsFor(section: string): string[] {
  const separator = section.indexOf(":")
  return separator === -1 ? [section] : [section, section.slice(0, separator)]
}

/** What one call does, for the read-only check of a section grant. */
export interface OperationCallKind {
  kind: OperationKind
  /** The call only reads, such as a dry run (`readOnlyWhen`). */
  readOnly?: boolean
}

/**
 * Whether the checked access covers the section. Without `call`, a read-only grant (`"kv:read"`) counts, so the answer
 * is whether the section is visible. With `call`, a read-only grant allows only a `read` operation or a call that only
 * reads. Every surface (RPC, CLI, agents, MCP) checks access here.
 */
export function operationAccessAllows(access: OperationAccess, section: string | false | undefined, call?: OperationCallKind): boolean {
  if (section === undefined) return false
  if (section === false || access.sections === "all") return true
  const { sections } = access
  return grantsAllow(section, call, grant => sections.includes(grant))
}

function grantsAllow(section: string, call: OperationCallKind | undefined, has: (grant: string) => boolean): boolean {
  const grants = grantsFor(section)
  if (grants.some(has)) return true
  if (!grants.some(grant => has(`${grant}${readOnlySectionSuffix}`))) return false
  return call === undefined || call.kind === "read" || call.readOnly === true
}

/**
 * Whether a tool list shows the operation to this access. An operation that reads its section from the input always
 * shows. A scoped operation also shows when the access grants one scope of its section, such as `"blob:media"`. Each
 * call checks its own section again.
 */
export function operationListed(access: OperationAccess, operation: Pick<AnyOperation, "scope" | "section">, call?: OperationCallKind): boolean {
  const { section } = operation
  if (section instanceof Function || operationAccessAllows(access, section, call)) return true
  if (section === false || !operation.scope || access.sections === "all") return false
  const { sections } = access
  let index: Set<string> | undefined
  const has = (name: string) => index ? index.has(name) : sections.includes(name)
  return sections.some((grant) => {
    if (!grant.startsWith(`${section}:`)) return false
    const scoped = grant.endsWith(readOnlySectionSuffix) ? grant.slice(0, -readOnlySectionSuffix.length) : grant
    if (scoped === section) return false
    if (grantsAllow(scoped, call, has)) return true
    index ??= new Set(sections)
    return false
  })
}

/**
 * Why the access refuses a call to a section, with the `console.authorize` grant that would allow it. A scoped section,
 * such as `"blob:default"`, names the scope and the whole section.
 */
export function operationAccessDenial(operationName: string, section: string | false | undefined): { fix: string, message: string, needs: string } {
  if (!section) return { fix: "Check the input of the call.", message: `The input of ${operationName} names no section that this access can check.`, needs: "an input that names a section this access can check" }
  const separator = section.indexOf(":")
  if (separator === -1) {
    const needs = `${JSON.stringify(section)} in the sections of console.authorize`
    return { fix: `Return ${needs}.`, message: `This access does not include the ${JSON.stringify(section)} section, which ${operationName} needs.`, needs }
  }
  const parent = section.slice(0, separator)
  const needs = `${JSON.stringify(section)} (only this scope) or ${JSON.stringify(parent)} (every scope) in the sections of console.authorize`
  return {
    fix: `Return ${needs}.`,
    needs,
    message: `This access does not include ${JSON.stringify(section)}. ${operationName} needs it for the ${JSON.stringify(section.slice(separator + 1))} scope of the ${JSON.stringify(parent)} section.`,
  }
}

/** The kind of one call of an operation: a `readOnlyWhen` match makes a write operation a read. */
export function operationCall(operation: Pick<AnyOperation, "kind" | "readOnlyWhen">, input: unknown): OperationCallKind {
  // SAFETY: operation.readOnlyWhen receives input already validated by the operation schema.
  return { kind: operation.kind, readOnly: operation.readOnlyWhen?.(input as never) === true }
}

/**
 * The writes that MCP runs without a confirmation. Comment replies and resolves only touch Console comments. A Content
 * save only writes the draft, never the published version, and `content.save` requires `ifDigest` on MCP, so a stale
 * write fails. `content.restore` is not here: its `ifDigest` is optional.
 */
export const promptFreeMcpWrites: readonly string[] = ["comments.reply", "comments.resolve", "content.save"]

export function isPromptFreeMcpWrite(name: string): boolean {
  return promptFreeMcpWrites.includes(name)
}

export const promptFreeMcpWriteList: string = promptFreeMcpWrites.join(", ").replace(/, ([^,]+)$/, " or $1")

/** Operation names that other packages call by name, such as the Agent Invocations CLI. */
export const invocationOperationNames = {
  cancel: "invocations.cancel",
  get: "invocations.get",
  list: "invocations.list",
} as const

/** Where a tool sends operation calls. */
export interface OperationTarget {
  /** Origin of the dev server or deployed app. A path prefix is kept, so an app mount works. */
  url: string
  env: Record<string, string | undefined>
  fetch?: typeof fetch
  /** Milliseconds. Defaults to 30 seconds. */
  timeout?: number
  signal?: AbortSignal
  /** Generated commands set this after --yes or a prompt. False requires confirmation if the server parses a destructive call. */
  confirmed?: boolean
  /**
   * Project roots that the caller accepts. The server checks their hashes before dispatch and rejects a mismatch
   * with `INTERNAL_R0025`. The response identity is also checked. These discovered development targets never receive
   * deployment credentials; pass an explicit URL without roots to use them.
   */
  roots?: readonly string[]
  /**
   * The `authorization` header of a call through the Console, such as `Bearer <key>` to `<console>/p/<app id>`. The
   * Console signs the call for the person of the key, so the call sends no signature of its own.
   */
  authorization?: string
  /** The team of a call through the Console, sent with `authorization`. Without it the call acts on the default team of the key. */
  team?: string
}

export const operationCredentialHint = "Set VITEHUB_CONSOLE_PRIVATE_KEY_<NAME> to a private key that `vitehub secret console-key` printed, and its public key in VITEHUB_CONSOLE_KEY_<NAME> on the app."

/** Headers of an operation call, without a signature. */
export function operationHeaders(): Headers {
  const headers = new Headers()
  headers.set("accept", "application/json")
  headers.set("content-type", "application/json")
  headers.set(operationRpcHeader, "1")
  headers.set(operationSurfaceHeader, "cli")
  return headers
}

/**
 * The headers of one operation call to a deployed app: {@link operationHeaders}, and the signature of `body` when the
 * env has a `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`. The CLI signs as itself, `via: "cli"`. Throws a `TypeError` for a
 * malformed private key.
 */
export async function signedOperationHeaders(env: Record<string, string | undefined>, url: string | URL, body: string): Promise<Headers> {
  const headers = operationHeaders()
  const { readConsoleSigningKey, signConsoleRequest } = await import("./console-signature.ts")
  const key = readConsoleSigningKey(env)
  if (key) {
    const signed = await signConsoleRequest({ body, caller: { via: "cli" }, key, method: "POST", url })
    for (const [name, value] of Object.entries(signed)) headers.set(name, value)
  }
  return headers
}

function unreachable(operation: string, why: string, status = 503, changed: Result["changed"] = "no"): Result {
  const error = internalErrorDiagnostics.INTERNAL_R0024({ message: why })
  return failed(operation, changed, { code: error.code, fix: error.fix, status, why })
}

function failed(operation: string, changed: Result["changed"], failure: Failure): Result {
  return { changed: changed === "yes" ? "unknown" : changed, durationMs: 0, failure, ok: false, operation }
}

function hasCredentials(env: Record<string, string | undefined>): boolean {
  return Object.keys(env).some(name => name.startsWith("VITEHUB_CONSOLE_PRIVATE_KEY_") && Boolean(env[name]))
}

/** Refuse a stale local discovery target before dispatching any operation. */
export function assertOperationProject(request: Request, root: string | undefined): void {
  const expected = request.headers.get(operationExpectedRootsHeader)
  if (expected === null) return
  if (root && expected.split(",").includes(projectRootHash(root))) return
  throw Object.assign(internalErrorDiagnostics.INTERNAL_R0025({ message: "The server runs another project than the command expects." }), { status: 409 })
}

/**
 * Check a call that asks for confirmation against the same classification that the server will execute. Generated CLI
 * commands and the Console MCP send `x-vitehub-confirmation: required` until a person confirms.
 */
export function assertOperationConfirmation(request: Request, call: OperationCallKind): void {
  if (request.headers.get(operationConfirmationHeader) !== "required") return
  assertOperationConfirmed(call, false)
}

/** Refuse a destructive call that the caller did not confirm with `409` `INTERNAL_R0026`. Reads and writes pass. */
export function assertOperationConfirmed(call: OperationCallKind, confirmed: boolean): void {
  if (confirmed || call.kind !== "destructive" || call.readOnly) return
  throw Object.assign(internalErrorDiagnostics.INTERNAL_R0026(), { status: 409 })
}

/** Call one operation over the RPC of a dev server or a deployed app with the whocalls client. Never throws. */
export async function callOperation(target: OperationTarget, name: string, input: unknown): Promise<Result> {
  let origin = "the ViteHub app"
  let answer: Response | undefined
  let outdated = false
  try {
    const base = new URL(target.url)
    if (!base.pathname.endsWith("/")) base.pathname = `${base.pathname}/`
    const rpc = new URL(operationRpcPath.slice(1), base)
    origin = rpc.origin
    const env = target.roots?.length ? {} : target.env
    if (!target.authorization) {
      try {
        const { readConsoleSigningKey } = await import("./console-signature.ts")
        readConsoleSigningKey(env)
      }
      catch (error) {
        return failed(name, "no", { code: "INTERNAL_R0024", fix: "Run `vitehub secret console-key` for a new key pair. Set its private key here and its public key on the app.", status: 401, why: error instanceof Error ? error.message : String(error) })
      }
    }
    const client = createClient<OperationRegistry>({
      baseUrl: rpc.href,
      fetch: async (url, init) => {
        const headers = target.authorization ? operationHeaders() : await signedOperationHeaders(env, String(url), String(init?.body))
        if (target.authorization) headers.set("authorization", target.authorization)
        if (target.authorization && target.team) headers.set(consoleTeamHeader, target.team)
        if (target.confirmed !== undefined) headers.set(operationConfirmationHeader, target.confirmed ? "confirmed" : "required")
        if (target.roots?.length) headers.set(operationExpectedRootsHeader, target.roots.map(projectRootHash).join(","))
        init?.signal?.throwIfAborted()
        answer = await (target.fetch ?? fetch)(url, { ...init, headers, redirect: "manual" })
        outdated = await isOutdatedOperationRpc(answer)
        return answer
      },
    })
    const result = await client.call(name, input ?? {}, { signal: target.signal ?? AbortSignal.timeout(target.timeout ?? 30_000) })
    const served = answer?.headers.get(operationRootHeader)
    if (served && target.roots?.length && !target.roots.some(root => projectRootHash(root) === served)) {
      const error = internalErrorDiagnostics.INTERNAL_R0025({ message: `The server at ${origin} runs another project than ${target.roots[0]}.` })
      return failed(name, result.changed, { code: error.code, fix: error.fix, status: 409, why: error.message })
    }
    if (outdated) return failed(name, "no", { code: "INTERNAL_R0024", fix: "Upgrade vite-hub in the app and deploy it again, or use the CLI version that the app has.", status: 502, why: `${origin} runs an older vite-hub than this command, so it did not run ${name}.` })
    if (result.ok) return result
    if (!("failure" in result) || result.failure.code === "WHOCALLS_BAD_RESPONSE") {
      const status = answer?.status ?? 502
      if (status === 401 || (status >= 300 && status < 400)) return unreachable(name, `${origin} asked for authentication (HTTP ${status}).`, 401)
      return unreachable(name, `${origin} did not answer as a ViteHub app (HTTP ${status}). ${status === 404 && !target.roots?.length ? "A production build answers ViteHub operations only when `vitehub()` sets `console`. Set it, deploy again, and pass the origin of that app." : "Pass the origin of an app that runs ViteHub."}`, status)
    }
    const status = result.failure.status ?? answer?.status ?? 500
    const failure = { ...result.failure, status }
    if (target.roots?.length && status === 401) failure.fix = `Pass --url ${base.href.slice(0, -1)} to send credentials. A command sends none to the dev server that it finds. ${failure.fix ?? operationCredentialHint}`
    if ((status === 401 || status === 403) && !target.authorization && !hasCredentials(env) && !failure.fix) failure.fix = target.roots?.length ? `Pass --url <origin> to send deployment credentials. ${operationCredentialHint}` : operationCredentialHint
    return { ...result, failure }
  }
  catch (error) {
    return unreachable(name, `The request to ${origin} failed: ${error instanceof Error ? error.message : String(error)}`, 503, answer ? "unknown" : "no")
  }
}

/** What a command-line tool passes to {@link callOperationFromCli}. */
export interface CliOperationCall {
  /** Whether the command confirmed a destructive call. */
  confirmed?: boolean
  /** Sends a call on `url` through the Console after `vitehub login`, as generated operation commands do. */
  consoleRoute?: ViteHubCliContext["consoleRoute"]
  /** Environment of the command, with the credentials. */
  env: NodeJS.ProcessEnv
  /** Replaces `fetch`, so tests need no server. */
  fetch?: typeof fetch
  /** The project root of the command. */
  rootDir: string
  /** Request timeout in milliseconds. */
  timeout?: number
  /** `--url`: a deployed app. Without it the command finds the dev server of its project. */
  url?: string
}

/**
 * Call one operation from a `vitehub` command: on `--url` when it is set, else on the dev server that the project
 * started. A call on `--url` goes through the Console when `consoleRoute` finds the app there. Never throws. Without a
 * dev server the result is an `INTERNAL_R0024` failure that says to start one.
 */
export async function callOperationFromCli(call: CliOperationCall, name: string, input: unknown): Promise<Result> {
  const [{ resolveViteHubProjectRoot }, { findViteHubDevServerUrl }] = await Promise.all([
    import("./build/vite.ts"),
    import("./cli.ts"),
  ])
  let roots: string[]
  try {
    roots = [...new Set([call.rootDir, resolveViteHubProjectRoot(call.rootDir)])]
  }
  catch {
    roots = [call.rootDir]
  }
  const target = { ...(call.confirmed !== undefined ? { confirmed: call.confirmed } : {}), env: call.env, ...(call.fetch ? { fetch: call.fetch } : {}) }
  if (call.url && call.consoleRoute && !hasCredentials(call.env)) {
    const signal = AbortSignal.timeout(call.timeout ?? 30_000)
    const route = await call.consoleRoute(call.url, signal)
    return await callOperation({ ...target, ...(route ? { authorization: route.authorization, ...(route.team ? { team: route.team } : {}) } : {}), signal, url: route?.target ?? call.url }, name, input)
  }
  const url = call.url ?? findViteHubDevServerUrl(roots, call.env)
  if (!url) return unreachable(name, `No dev server is running for ${roots.at(-1)}.`)
  return await callOperation({ ...target, ...(call.url ? {} : { roots }), ...(call.timeout ? { timeout: call.timeout } : {}), url }, name, input)
}

/** Align rows of text cells in columns for CLI output. The last column is not padded. */
export function table(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map(row => row[column]!.length)))
  return rows.map(row => row.map((cell, column) => column === row.length - 1 ? cell : cell.padEnd(widths[column]!)).join("  ")).join("\n")
}
