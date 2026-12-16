import { readFileSync } from "node:fs"
import { createInterface } from "node:readline/promises"

import { appUrlError, findViteHubDevServerUrl } from "@vite-hub/internal/cli"
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { loadOperationContributions } from "@vite-hub/internal/operations-vite"
import { callOperation, collectOperationContributions, commandOf, createOperationRegistry, operationCall, operationCliPath, operationInputJsonSchema } from "@vite-hub/internal/operations"
import { resolve } from "pathe"

import { cliErrorDiagnostics } from "./error-diagnostics.ts"
import { interactiveTerminal } from "./interactive.ts"
import { skipRoutingUrls } from "./routing-args.ts"

import type { ViteHubCliCommandNamespace, ViteHubCliConsoleRoute, ViteHubCliContext, ViteHubCliFeature } from "@vite-hub/internal/cli"
import type { AnyOperation, OperationFailure } from "@vite-hub/internal/operations"
import type { OperationModuleResolution } from "@vite-hub/internal/operations-vite"
import { isRecordOrFunction } from "@vite-hub/internal/object"

type JsonSchema = Record<string, unknown>

type FlagType = "boolean" | "integer" | "json" | "list" | "number" | "string"

interface Flag {
  description?: string
  item?: FlagType
  nullable: boolean
  alternatives: FlagType[]
  key: string
  required: boolean
  type: FlagType
}

/**
 * Reads every contributed operation of the resolved plugins. Node imports each module first. When Node cannot load it,
 * Vite loads it with the resolution of the app, so relative imports without an extension, the aliases, and the tsconfig
 * paths of the Vite config work. A module that fails to load is reported on stderr.
 */
export async function loadCliOperations(plugins: readonly unknown[], resolution: OperationModuleResolution, stderr: ViteHubCliContext["stderr"]) {
  const contributions = await collectOperationContributions(await flattenPluginOptions(plugins))
  const loaded = await loadOperationContributions(contributions, resolution)
  const sources: Array<{ operations: AnyOperation[], plugin: string }> = []
  let complete = true
  for (const [index, contribution] of contributions.entries()) {
    const result = loaded[index]!
    if (result.status === "fulfilled") {
      sources.push({ operations: result.value, plugin: contribution.plugin })
      continue
    }
    complete = false
    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
    stderr.write(`${(await import("@vite-hub/runtime")).formatRuntimeDiagnosticError(cliErrorDiagnostics.CLI_OPERATIONS_LOAD_FAILED({ export: contribution.export, module: contribution.module, plugin: contribution.plugin, reason }))}\n`)
  }
  return { complete, operations: createOperationRegistry(sources).operations }
}

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
}

function camel(flag: string): string {
  return flag.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
}

const scalarTypes: ReadonlySet<string> = new Set(["boolean", "integer", "number", "string"])

function readType(schema: unknown): { alternatives: FlagType[], item?: FlagType, nullable: boolean, type: FlagType } {
  if (!isRecordOrFunction(schema)) return { alternatives: [], nullable: false, type: "json" }
  const options = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : undefined
  if (options) {
    const parts = options.map(readType)
    const nulls = options.filter(option => isRecordOrFunction(option) && option.type === "null").length
    const present = parts.filter((_part, index) => !(isRecordOrFunction(options[index]) && (options[index] as JsonSchema).type === "null"))
    const nullable = nulls > 0 || parts.some(part => part.nullable)
    if (present.length === 1) return { ...present[0]!, nullable }
    const scalars = present.map(part => part.type)
    if (scalars.every(type => type !== "json" && type !== "list")) {
      return { alternatives: scalars.includes("string") ? ["string"] : scalars, nullable, type: scalars.includes("string") ? "string" : scalars[0]! }
    }
    return { alternatives: [], nullable, type: "json" }
  }
  const declared = schema.type
  if (Array.isArray(declared)) {
    const kinds = declared.filter(kind => kind !== "null")
    const nullable = declared.includes("null")
    return kinds.length === 1 ? { ...readType({ ...schema, type: kinds[0] }), nullable } : { alternatives: [], nullable, type: "json" }
  }
  if (typeof declared === "string" && scalarTypes.has(declared)) return { alternatives: [], nullable: false, type: declared as FlagType }
  if (declared === "array") {
    const items = readType(schema.items)
    return items.type === "json" || items.type === "list" ? { alternatives: [], nullable: false, type: "json" } : { alternatives: [], item: items.type, nullable: false, type: "list" }
  }
  if (Array.isArray(schema.enum) && schema.enum.every(value => typeof value === "string")) return { alternatives: [], nullable: false, type: "string" }
  if (typeof schema.const === "string") return { alternatives: [], nullable: false, type: "string" }
  return { alternatives: [], nullable: false, type: "json" }
}

function flagsOf(operation: AnyOperation): Flag[] {
  const schema = operationInputJsonSchema(operation)
  const shapes = (Array.isArray(schema.anyOf) ? schema.anyOf : [schema]).filter(isRecordOrFunction)
  const properties = new Map(shapes.flatMap(shape => isRecordOrFunction(shape.properties) ? Object.entries(shape.properties) : []))
  return [...properties].map(([key, property]): Flag => {
    const description = isRecordOrFunction(property) ? property.description : undefined
    const required = shapes.every(shape => Array.isArray(shape.required) && shape.required.includes(key))
    return { ...readType(property), key, required, ...(typeof description === "string" ? { description } : {}) }
  })
}

function commandWords(operation: AnyOperation): string[] {
  const words = commandOf(operation)
  return words.length === 2 && words[0] === words[1] && operation.cli?.default ? words.slice(1) : words
}

function usageOf(operation: AnyOperation, flags: readonly Flag[], transport: OperationTransport): string {
  const positional = operation.cli?.positional ?? []
  const names = positional.map((key) => {
    const flag = flags.find(entry => entry.key === key)
    return flag?.required === false ? `[${kebab(key)}]` : `<${kebab(key)}>`
  })
  const options = flags.filter(flag => !positional.includes(flag.key)).map((flag) => {
    const name = `--${kebab(flag.key)}${flag.type === "boolean" ? "" : " <value>"}`
    return flag.required ? name : `[${name}]`
  })
  const [before, after] = splitTransportFlags(flags, positional, transport)
  return ["vitehub", ...before.map(flag => `[--${flag.name} ${flag.value}]`), ...commandWords(operation), ...names, ...options, "[--input <json|@file>]", "[--json]", ...(operation.kind === "destructive" ? ["[--yes]"] : []), ...after.map(flag => `[--${flag.name} ${flag.value}]`)].join(" ")
}

function shadowsTransport(flags: readonly Flag[], positional: readonly string[], name: string): boolean {
  return flags.some(flag => kebab(flag.key) === name && !positional.includes(flag.key))
}

function splitTransportFlags(flags: readonly Flag[], positional: readonly string[], transport: OperationTransport): [before: OperationTransportFlag[], after: OperationTransportFlag[]] {
  return [transport.flags.filter(flag => shadowsTransport(flags, positional, flag.name)), transport.flags.filter(flag => !shadowsTransport(flags, positional, flag.name))]
}

function shadowedFlagError(operation: AnyOperation, flag: OperationTransportFlag): Error {
  return usageError(`--${flag.name} after the command name is the ${flag.name} input of ${operation.name}. Put the CLI option before the command name: \`vitehub --${flag.name} ${flag.value} ${commandWords(operation).join(" ")}\`.`)
}

function describeFlag(flag: Flag): string {
  const base = flag.type === "json" ? "JSON" : flag.type === "list" ? "list (repeat the flag or separate with commas)" : flag.type
  return `${base}${flag.nullable ? " or null" : ""}${flag.required ? ", required" : ""}`
}

function helpOf(operation: AnyOperation, flags: readonly Flag[], transport: OperationTransport): string {
  const positional = operation.cli?.positional ?? []
  const lines = [`Usage: ${usageOf(operation, flags, transport)}`, "", operation.description, ""]
  const described = flags.map(flag => `  ${positional.includes(flag.key) ? `<${kebab(flag.key)}>` : `--${kebab(flag.key)}`}  ${describeFlag(flag)}${flag.description ? `. ${flag.description}` : ""}`)
  if (described.length) lines.push("Input:", ...described, "")
  lines.push(
    "Options:",
    "  --input <json|@file>  Pass the whole input as JSON or from a file. Flags override it.",
    "  --json         Print JSON.",
    ...(operation.kind === "destructive" ? ["  --yes          Run without asking. This operation changes or removes data."] : []),
    ...transport.flags.flatMap(flag => shadowsTransport(flags, positional, flag.name) ? [...flag.help, `                 Put --${flag.name} ${flag.value} before the command name: --${flag.name} after it is the input.`] : flag.help),
    `  --timeout <ms> Wait this long for the answer. ${transport === appTransport && operation.longRunning ? "No default CLI deadline; transport and host limits still apply." : "Default 30000."}`,
    "  -h, --help     Show this help.",
    "",
  )
  return lines.join("\n")
}

/** The arguments of one command call, after parsing. `flags` holds the value flags of the transport. */
export interface OperationCall {
  flags: Record<string, string>
  help: boolean
  input: Record<string, unknown>
  json: boolean
  timeout?: number
  yes: boolean
}

function usageError(message: string): Error {
  return cliErrorDiagnostics.CLI_R0003({ message })
}

function parseJson(raw: string, name: string): unknown {
  try {
    return JSON.parse(raw)
  }
  catch (error) {
    throw usageError(`--${name} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function convertScalar(type: FlagType, name: string, raw: string): unknown {
  switch (type) {
    case "integer":
    case "number": {
      const value = Number(raw)
      if (raw.trim() === "" || !Number.isFinite(value) || (type === "integer" && !Number.isInteger(value))) throw usageError(`--${name} must be ${type === "integer" ? "a whole number" : "a number"}.`)
      return value
    }
    case "boolean":
      if (raw !== "true" && raw !== "false") throw usageError(`--${name} must be true or false.`)
      return raw === "true"
    case "json": return parseJson(raw, name)
    default: return raw
  }
}

function convert(flag: Flag | undefined, name: string, raw: string): unknown {
  if (!flag) return raw
  if (flag.nullable && raw === "null") return null
  if (flag.alternatives.length > 1) {
    for (const type of flag.alternatives) {
      try {
        return convertScalar(type, name, raw)
      }
      catch {
        continue
      }
    }
    throw usageError(`--${name} must be one of: ${flag.alternatives.join(", ")}.`)
  }
  return convertScalar(flag.type, name, raw)
}

function assign(input: Record<string, unknown>, flag: Flag | undefined, key: string, name: string, raw: string): void {
  if (flag?.type === "list") {
    if (flag.nullable && raw === "null") {
      input[key] = null
      return
    }
    const items = raw.trim().startsWith("[") ? parseJson(raw, name) : raw.split(",").map(item => item.trim()).filter(Boolean).map(item => convertScalar(flag.item ?? "string", name, item))
    if (!Array.isArray(items)) throw usageError(`--${name} must be a list.`)
    input[key] = [...(Array.isArray(input[key]) ? input[key] : []), ...items]
    return
  }
  input[key] = convert(flag, name, raw)
}

function readWholeInput(raw: string, cwd: string): Record<string, unknown> {
  let text = raw
  if (raw.startsWith("@")) {
    try {
      text = readFileSync(resolve(cwd, raw.slice(1)), "utf8")
    }
    catch (error) {
      throw usageError(`--input could not read ${raw.slice(1)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const value = parseJson(text, "input")
  if (!isRecordOrFunction(value)) throw usageError("--input must be a JSON object.")
  return value
}

function positionalKeysSkippingLeadingOptionals(positional: readonly string[], flags: readonly Flag[], named: ReadonlySet<string>, count: number): string[] {
  const keys: string[] = []
  for (const [index, key] of positional.entries()) {
    const requiredAfter = positional.slice(index + 1).filter(next => !named.has(next) && flags.find(flag => flag.key === next)?.required !== false).length
    const optional = flags.find(flag => flag.key === key)?.required === false
    if (optional && count - keys.length <= requiredAfter) continue
    keys.push(key)
  }
  return keys
}

function parseCall(operation: AnyOperation, flags: readonly Flag[], transport: OperationTransport, args: readonly string[], cwd: string, routed = 0): OperationCall {
  const parsed: OperationCall = { flags: {}, help: false, input: {}, json: false, yes: false }
  const positional = operation.cli?.positional ?? []
  const assignments: Array<string | (() => void)> = []
  const named = new Set<string>()
  let shadowed: OperationTransportFlag | undefined
  let whole: Record<string, unknown> = {}
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "--") {
      assignments.push(...args.slice(index + 1))
      break
    }
    if (arg === "-h" || arg === "--help") parsed.help = true
    else if (arg === "--json") parsed.json = true
    else if (arg === "--yes" || arg === "-y") parsed.yes = true
    else if (arg.startsWith("--")) {
      const equals = arg.indexOf("=")
      const name = arg.slice(2, equals === -1 ? undefined : equals)
      const inline: string | undefined = equals === -1 ? undefined : arg.slice(equals + 1)
      const take = (): string => {
        if (inline !== undefined) return inline
        const next = args[index + 1]
        if (next === undefined || (next.startsWith("--") && next !== "--")) throw usageError(`Option --${name} needs a value.`)
        index++
        return next
      }
      const transportFlag = transport.flags.find(flag => flag.name === name)
      const shadowing = transportFlag && index >= routed && shadowsTransport(flags, positional, name) ? transportFlag : undefined
      if (shadowing) {
        if (named.has(camel(name)) && flags.find(flag => flag.key === camel(name))?.type !== "list") throw shadowedFlagError(operation, shadowing)
        shadowed = shadowing
      }
      if (transportFlag && !shadowing) parsed.flags[name] = take()
      else if (name === "input") whole = readWholeInput(take(), cwd)
      else if (name === "timeout") {
        const timeout = Number(take())
        if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw usageError("--timeout must be a whole number of milliseconds between 1 and 2147483647.")
        parsed.timeout = timeout
      }
      else {
        const negated = name.startsWith("no-") && flags.some(flag => flag.key === camel(name.slice(3)) && flag.type === "boolean")
        const key = camel(negated ? name.slice(3) : name)
        const flag = flags.find(entry => entry.key === key)
        if (!flag) throw usageError(`Unknown option --${name}. Run \`vitehub ${commandWords(operation).join(" ")} --help\` for the input.`)
        named.add(key)
        if (flag.type === "boolean") {
          const next = args[index + 1]
          const value = inline !== undefined ? convertScalar("boolean", name, inline) : !negated && (next === "true" || next === "false") ? (index++, next === "true") : true
          assignments.push(() => { parsed.input[key] = negated ? false : value })
        }
        else {
          const raw = take()
          assignments.push(() => assign(parsed.input, flag, key, name, raw))
        }
      }
    }
    else assignments.push(arg)
  }
  for (const key of Object.keys(whole)) named.add(key)
  const count = assignments.filter(value => typeof value === "string").length
  const keys = positionalKeysSkippingLeadingOptionals(positional, flags, named, count)
  if (shadowed && Object.hasOwn(whole, camel(shadowed.name))) throw shadowedFlagError(operation, shadowed)
  let position = 0
  for (const assignment of assignments) {
    if (typeof assignment !== "string") assignment()
    else {
      const key = keys[position++]
      if (key === undefined) throw usageError(`Unexpected argument ${JSON.stringify(assignment)}.`)
      assign(parsed.input, flags.find(flag => flag.key === key), key, kebab(key), assignment)
    }
  }
  parsed.input = { ...whole, ...parsed.input }
  return parsed
}

function writeFailure(failure: OperationFailure, parsed: Pick<OperationCall, "json">, context: ViteHubCliContext): number {
  if (parsed.json) {
    context.stdout.write(`${JSON.stringify({ error: { code: failure.code, ...(failure.details ? { details: failure.details } : {}), ...(failure.docs ? { docs: failure.docs } : {}), ...(failure.fix ? { fix: failure.fix } : {}), message: failure.message } }, null, 2)}\n`)
    return 1
  }
  context.stderr.write([`${failure.code}: ${failure.message}`, ...(failure.fix ? [`Fix: ${failure.fix}`] : []), ...(failure.docs ? [`Docs: ${failure.docs}`] : []), ""].join("\n"))
  return 1
}

function failureOf(error: unknown, status = 400): OperationFailure {
  const code = Reflect.get(Object(error), "code")
  const fix = Reflect.get(Object(error), "fix")
  return {
    code: typeof code === "string" && code ? code : "CLI_R0003",
    ...(typeof fix === "string" && fix ? { fix } : {}),
    message: error instanceof Error ? error.message : String(error),
    status,
  }
}

async function confirm(operation: AnyOperation, target: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = await terminal.question(`${operation.description} This changes data at ${target}. Continue? [y/N] `)
    return /^y(es)?$/i.test(answer.trim())
  }
  finally {
    terminal.close()
  }
}

function acceptedRoots(rootDir: string): string[] {
  return [...new Set([rootDir, resolveViteHubProjectRoot(rootDir)])]
}

/** The Console route for a call on `url` after `vitehub login`, or nothing when the CLI calls the app directly. Never throws. */
export async function throughConsole(url: string, context: Pick<ViteHubCliContext, "cwd" | "env" | "fetch" | "stderr">, signal: AbortSignal): Promise<ViteHubCliConsoleRoute | undefined> {
  if (Object.keys(context.env).some(name => name.startsWith("VITEHUB_CONSOLE_PRIVATE_KEY_") && context.env[name])) return
  const warnDiscoveryFailed = () => {
    context.stderr.write("Warning: Console discovery failed. The CLI will call the app directly if time remains.\n")
  }
  try {
    const [{ consoleTeamVariable, selectConsole }, { consoleClient }] = await Promise.all([import("./setup/console-auth.ts"), import("./setup/console-apps.ts")])
    const { credential } = await selectConsole(context, undefined, signal)
    if (!credential) return
    const { body } = await consoleClient(context, credential, signal).request("/api/projects")
    signal.throwIfAborted()
    if (!Array.isArray(body.projects)) {
      warnDiscoveryFailed()
      return
    }
    if (body.cliForwarding !== true) return
    const projects: unknown[] = body.projects
    for (const project of projects) {
      if (project === null || typeof project !== "object") continue
      const { id, publicKey, url: linked } = project as Record<string, unknown>
      if (typeof id === "string" && id && typeof publicKey === "string" && publicKey && typeof linked === "string" && sameApp(linked, url)) {
        const team = context.env[consoleTeamVariable]?.trim()
        return { authorization: `Bearer ${credential.token}`, target: `${credential.origin}/p/${encodeURIComponent(id)}`, ...(team ? { team } : {}) }
      }
    }
  }
  catch {
    warnDiscoveryFailed()
  }
}

function sameApp(linked: string, url: string): boolean {
  const key = (value: string) => {
    const parsed = new URL(value)
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`
  }
  try {
    return key(linked) === key(url)
  }
  catch {
    return false
  }
}

function resolveTarget(parsed: OperationCall, context: ViteHubCliContext): { target: string, roots?: string[] } | { failure: OperationFailure } {
  const url = parsed.flags.url
  if (url) {
    const message = appUrlError(url)
    if (message) return { failure: failureOf(cliErrorDiagnostics.CLI_R0003({ message })) }
    return { target: url }
  }
  try {
    const roots = acceptedRoots(context.rootDir)
    const found = findViteHubDevServerUrl(roots, context.env)
    if (found) return { target: found, roots }
    const error = cliErrorDiagnostics.CLI_R0005({ message: `No dev server is running for ${roots.at(-1)}.` })
    return { failure: failureOf(error, 503) }
  }
  catch (error) {
    return { failure: failureOf(error) }
  }
}

/** A connected call. `target` names where the call changes data. `run` makes the call and reports the result. */
export interface OperationConnection {
  run: (confirmed: boolean) => Promise<number>
  target: string
}

/** A value flag that a transport adds to every command, such as `--url <origin>`, with its help lines. */
export interface OperationTransportFlag {
  help: readonly string[]
  name: string
  value: string
}

/**
 * Where the commands send a call and how they report its failure. The default transport calls the app. A transport
 * that returns a number from `connect` has reported a failure and gives the exit code.
 */
export interface OperationTransport {
  /** Opens the target of the call, before the CLI asks the person to confirm a destructive call. */
  connect: (operation: AnyOperation, call: OperationCall, context: ViteHubCliContext) => Promise<OperationConnection | number>
  /** The input key that confirms a destructive operation when it is `true`. Passing it counts as `--yes`. */
  confirmKey?: (operation: AnyOperation) => string | undefined
  /** Reports an error and returns the exit code. `usage` is set for an error in the arguments of the command. */
  fail: (error: unknown, call: { json: boolean, usage?: string }, context: ViteHubCliContext) => number
  flags: readonly OperationTransportFlag[]
}

const appTransport: OperationTransport = {
  async connect(operation, call, context) {
    const resolved = resolveTarget(call, context)
    if ("failure" in resolved) return writeFailure(resolved.failure, call, context)
    const { target } = resolved
    const { command, namespace } = operationCliPath(operation)
    return {
      async run(confirmed) {
        const skipDeadline = call.timeout === undefined && operation.longRunning === true
        const signal = skipDeadline ? new AbortController().signal : AbortSignal.timeout(call.timeout ?? 30_000)
        const url = call.flags.url
        const proxy = url ? await throughConsole(url, context, skipDeadline ? AbortSignal.timeout(30_000) : signal) : undefined
        const rpcTarget = {
          ...(proxy ? { authorization: proxy.authorization } : {}),
          confirmed,
          env: context.env,
          ...(context.fetch ? { fetch: context.fetch } : {}),
          ...(resolved.roots ? { roots: resolved.roots } : {}),
          signal,
          ...(proxy?.team ? { team: proxy.team } : {}),
          url: proxy?.target ?? target,
        }
        let result = await callOperation(rpcTarget, operation.name, call.input)
        if (!result.ok && result.status === 404 && result.code === "CONSOLE_NOT_FOUND"
          && operation.name === "invocations.usage" && operation.kind === "read" && namespace === "agent" && command === "usage") {
          result = await callOperation(rpcTarget, "usage.get", call.input)
        }
        if (!result.ok) return writeFailure(result, call, context)
        const format = operation.cli?.format as ((output: unknown) => string) | undefined
        const output = !call.json && format ? format(result.value) : `${JSON.stringify(result.value ?? null, null, 2)}\n`
        context.stdout.write(output)
        return 0
      },
      target,
    }
  },
  fail(error, call, context) {
    const failure = failureOf(error)
    if (call.json || call.usage === undefined) return writeFailure(failure, call, context)
    context.stderr.write(`${failure.message}\nUsage: ${call.usage}\n`)
    return 1
  },
  flags: [{
    help: [
      "  --url <origin> The app URL, such as https://app.example.com. Without it the command calls the running dev server.",
      "                 After `vitehub login`, the call to an app of the Console goes through the Console.",
    ],
    name: "url",
    value: "<origin>",
  }],
}

function featureNameOf(operation: AnyOperation): string {
  const { command, namespace } = operationCliPath(operation)
  return command || namespace
}

async function callOnlyReads(operation: AnyOperation, input: unknown): Promise<boolean> {
  const result = await operation.input["~standard"].validate(input)
  if (!result.issues) return operationCall(operation, result.value).readOnly === true
  const issues = result.issues.map(({ message, path = [] }) => {
    const key = path.map(segment => String(typeof segment === "object" ? segment.key : segment)).join(".")
    return key ? `${key}: ${message}` : message
  })
  const why = `${operation.name} rejected its input: ${issues.join("; ")}.`
  throw Object.assign(new Error(why), { code: "WHOCALLS_INVALID_INPUT", fix: `Run \`vitehub ${commandWords(operation).join(" ")} --help\` for the input.`, why })
}

function featureOf(operation: AnyOperation, transport: OperationTransport): ViteHubCliFeature {
  const flags = flagsOf(operation)
  const usage = usageOf(operation, flags, transport)
  return {
    description: operation.description,
    name: featureNameOf(operation),
    async run(args, context) {
      let parsed: OperationCall
      try {
        parsed = parseCall(operation, flags, transport, args, context.cwd, context.routedArgs)
      }
      catch (error) {
        return transport.fail(error, { json: args.includes("--json"), usage }, context)
      }
      if (parsed.help) {
        context.stdout.write(helpOf(operation, flags, transport))
        return 0
      }
      let reads: boolean
      try {
        reads = await callOnlyReads(operation, parsed.input)
      }
      catch (error) {
        return transport.fail(error, parsed, context)
      }
      const connection = await transport.connect(operation, parsed, context)
      if (typeof connection === "number") return connection
      const confirmKey = transport.confirmKey?.(operation)
      let confirmed = parsed.yes || (confirmKey !== undefined && parsed.input[confirmKey] === true)
      if (operation.kind === "destructive" && !confirmed && !reads) {
        if (!interactiveTerminal(context.env) || !await confirm(operation, connection.target)) {
          return transport.fail(cliErrorDiagnostics.CLI_R0004({ message: `${operation.name} changes or removes data and was not confirmed.` }), parsed, context)
        }
        confirmed = true
      }
      return await connection.run(confirmed)
    },
    usage,
  }
}

function groupOf(namespace: string, name: string, commands: readonly ViteHubCliFeature[]): ViteHubCliFeature {
  const usage = `vitehub ${namespace} ${name} <${commands.map(command => command.name).join("|")}> [args...]`
  const help = () => {
    const width = Math.max(...commands.map(command => command.name.length))
    return [
      `Usage: ${usage}`,
      "",
      "Commands:",
      ...commands.map(command => `  ${command.name.padEnd(width)}  ${command.description ?? ""}`.trimEnd()),
      "",
      `Run \`vitehub ${namespace} ${name} <command> --help\` for the options of one command.`,
      "",
    ].join("\n")
  }
  return {
    description: `${commands.map(command => command.name).join(", ")}.`,
    name,
    async run(args, context) {
      const commandIndex = skipRoutingUrls(args)
      const commandName = args[commandIndex]
      if (commandName === "-h" || commandName === "--help") {
        context.stdout.write(help())
        return 0
      }
      const command = commands.find(candidate => candidate.name === commandName)
      if (!command) {
        context.stderr.write(`${commandName ? `Unknown ViteHub CLI command: ${namespace} ${name} ${commandName}\n` : ""}${help()}`)
        return 1
      }
      return await command.run([...args.slice(0, commandIndex), ...args.slice(commandIndex + 1)], { ...context, routedArgs: commandIndex }) ?? 0
    },
    usage,
  }
}

/**
 * One namespace per operation namespace, with a command for each operation. A command name with a space, such as
 * `jobs list`, becomes `list` in the `jobs` group: `vitehub queue jobs list`. The commands call the app, or the
 * `transport` that you pass.
 */
export function createOperationNamespaces(operations: readonly AnyOperation[], transport: OperationTransport = appTransport): ViteHubCliCommandNamespace[] {
  const namespaces = new Map<string, ViteHubCliCommandNamespace>()
  const groups = new Map<string, { commands: ViteHubCliFeature[], name: string, namespace: string }>()
  for (const operation of operations) {
    if (operation.exclude?.cli !== undefined) continue
    const { namespace: name } = operationCliPath(operation)
    const command = featureNameOf(operation)
    const namespace = namespaces.get(name) ?? { description: `Run the ${name} operations of the app.`, features: [], name }
    const space = command.indexOf(" ")
    if (space < 0) namespace.features.push(featureOf(operation, transport))
    else {
      const groupName = command.slice(0, space)
      const key = `${name} ${groupName}`
      const group = groups.get(key) ?? { commands: [], name: groupName, namespace: name }
      group.commands.push({ ...featureOf(operation, transport), name: command.slice(space + 1) })
      groups.set(key, group)
    }
    if (operation.cli?.default || command === name) namespace.defaultFeature = command
    namespaces.set(name, namespace)
  }
  for (const group of groups.values()) {
    const namespace = namespaces.get(group.namespace)!
    if (!namespace.features.some(feature => feature.name === group.name)) namespace.features.push(groupOf(group.namespace, group.name, group.commands))
  }
  return [...namespaces.values()]
}

/**
 * Adds the generated namespaces to the ones that packages wrote by hand. A hand-written command with the same name wins,
 * since it can offer more than the generated one, such as an editor.
 */
export function mergeOperationNamespaces(written: readonly ViteHubCliCommandNamespace[], generated: readonly ViteHubCliCommandNamespace[]): ViteHubCliCommandNamespace[] {
  const merged = written.map(namespace => ({ ...namespace, features: [...namespace.features] }))
  for (const namespace of generated) {
    const existing = merged.find(candidate => candidate.name === namespace.name)
    if (!existing) {
      merged.push(namespace)
      continue
    }
    for (const feature of namespace.features) if (!existing.features.some(candidate => candidate.name === feature.name)) existing.features.push(feature)
    if (namespace.defaultFeature && !existing.defaultFeature) existing.defaultFeature = namespace.defaultFeature
  }
  return merged
}
