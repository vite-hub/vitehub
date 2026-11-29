import { readFileSync } from "node:fs"
import { createInterface } from "node:readline/promises"

import { appUrlError, findViteHubDevServerUrl } from "@vite-hub/internal/cli"
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { callOperation, collectOperationContributions, createOperationRegistry, operationCall, operationCliOptions, operationCliPath, operationInputJsonSchema, operationsOf, parseOperationInput } from "@vite-hub/internal/operations"
import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"
import { resolve } from "pathe"

import { cliErrorDiagnostics } from "./error-diagnostics.ts"
import { consoleClient } from "./setup/console-apps.ts"
import { readConsoleCredential } from "./setup/console-auth.ts"

import type { ViteHubCliCommandNamespace, ViteHubCliContext, ViteHubCliFeature } from "@vite-hub/internal/cli"
import type { AnyOperation, CollectedOperationContribution, OperationFailure } from "@vite-hub/internal/operations"
import type { AliasOptions } from "vite"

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

/** The project that the contributed operation modules belong to. Vite resolves their imports from `root` with `alias`. */
export interface CliOperationProject {
  alias?: AliasOptions
  root: string
}

/**
 * Reads every contributed operation of the resolved plugins. Vite loads the modules, so relative imports without an
 * extension and the aliases of the Vite config work. A module that fails to load is reported on stderr.
 */
export async function loadCliOperations(plugins: readonly unknown[], project: CliOperationProject, stderr: ViteHubCliContext["stderr"]): Promise<AnyOperation[]> {
  const contributions = await collectOperationContributions(await flattenPluginOptions(plugins))
  const modules = await importOperationModules([...new Set(contributions.filter(contribution => !contribution.load).map(contribution => contribution.module))], project)
  const sources: Array<{ operations: AnyOperation[], plugin: string }> = []
  for (const contribution of contributions) {
    try {
      sources.push({ operations: operationsOf(await readContribution(contribution, modules)), plugin: contribution.plugin })
    }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      stderr.write(`${formatRuntimeDiagnosticError(cliErrorDiagnostics.CLI_OPERATIONS_LOAD_FAILED({ export: contribution.export, module: contribution.module, plugin: contribution.plugin, reason }))}\n`)
    }
  }
  return createOperationRegistry(sources).list()
}

async function readContribution(contribution: CollectedOperationContribution, modules: ReadonlyMap<string, PromiseSettledResult<unknown>>): Promise<unknown> {
  if (contribution.load) return await contribution.load()
  const loaded = modules.get(contribution.module)
  if (loaded?.status === "rejected") throw loaded.reason
  return Reflect.get(Object(loaded?.value), contribution.export)
}

async function importOperationModules(modules: readonly string[], project: CliOperationProject): Promise<Map<string, PromiseSettledResult<unknown>>> {
  if (!modules.length) return new Map()
  const entry = resolve(project.root, ".vitehub/cli/operations.mjs")
  const code = `export default await Promise.allSettled([${modules.map(module => `import(${JSON.stringify(module)})`).join(", ")}])`
  const { runnerImport } = await import("vite")
  try {
    const { module } = await runnerImport<{ default: PromiseSettledResult<unknown>[] }>(entry, {
      configFile: false,
      logLevel: "silent",
      plugins: [{
        name: "vitehub:cli-operations",
        load: id => id === entry ? code : undefined,
        resolveId: id => id === entry ? entry : undefined,
      }],
      resolve: { alias: project.alias },
      root: project.root,
    })
    return new Map(modules.map((name, index) => [name, module.default[index]!]))
  }
  catch (reason) {
    return new Map(modules.map(name => [name, { reason, status: "rejected" }]))
  }
}

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
}

function camel(flag: string): string {
  return flag.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
}

function isObject(value: unknown): value is JsonSchema {
  return value !== null && Object(value) === value && !Array.isArray(value)
}

const scalarTypes: ReadonlySet<string> = new Set(["boolean", "integer", "number", "string"])

function readType(schema: unknown): { alternatives: FlagType[], item?: FlagType, nullable: boolean, type: FlagType } {
  if (!isObject(schema)) return { alternatives: [], nullable: false, type: "json" }
  const options = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : undefined
  if (options) {
    const parts = options.map(readType)
    const nulls = options.filter(option => isObject(option) && option.type === "null").length
    const present = parts.filter((_part, index) => !(isObject(options[index]) && (options[index] as JsonSchema).type === "null"))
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
  const shapes = (Array.isArray(schema.anyOf) ? schema.anyOf : [schema]).filter(isObject)
  const properties = new Map(shapes.flatMap(shape => isObject(shape.properties) ? Object.entries(shape.properties) : []))
  return [...properties].map(([key, property]): Flag => {
    const description = isObject(property) ? property.description : undefined
    const required = shapes.every(shape => Array.isArray(shape.required) && shape.required.includes(key))
    return { ...readType(property), key, required, ...(typeof description === "string" ? { description } : {}) }
  })
}

function usageOf(operation: AnyOperation, flags: readonly Flag[]): string {
  const { command, namespace } = operationCliPath(operation)
  const positional = operationCliOptions(operation)?.positional ?? []
  const names = positional.map((key) => {
    const flag = flags.find(entry => entry.key === key)
    return flag?.required === false ? `[${kebab(key)}]` : `<${kebab(key)}>`
  })
  const options = flags.filter(flag => !positional.includes(flag.key)).map((flag) => {
    const name = `--${kebab(flag.key)}${flag.type === "boolean" ? "" : " <value>"}`
    return flag.required ? name : `[${name}]`
  })
  return ["vitehub", namespace, command, ...names, ...options, "[--input <json|@file>]", "[--json]", ...(operation.kind === "destructive" ? ["[--yes]"] : []), "[--url <origin>]"].join(" ")
}

function describeFlag(flag: Flag): string {
  const base = flag.type === "json" ? "JSON" : flag.type === "list" ? "list (repeat the flag or separate with commas)" : flag.type
  return `${base}${flag.nullable ? " or null" : ""}${flag.required ? ", required" : ""}`
}

function helpOf(operation: AnyOperation, flags: readonly Flag[]): string {
  const positional = operationCliOptions(operation)?.positional ?? []
  const lines = [`Usage: ${usageOf(operation, flags)}`, "", operation.description, ""]
  const described = flags.map(flag => `  ${positional.includes(flag.key) ? `<${kebab(flag.key)}>` : `--${kebab(flag.key)}`}  ${describeFlag(flag)}${flag.description ? `. ${flag.description}` : ""}`)
  if (described.length) lines.push("Input:", ...described, "")
  lines.push(
    "Options:",
    "  --input <json|@file>  Pass the whole input as JSON or from a file. Flags override it.",
    "  --json         Print JSON.",
    ...(operation.kind === "destructive" ? ["  --yes          Run without asking. This operation changes or removes data."] : []),
    "  --url <origin> The app URL, such as https://app.example.com. Without it the command calls the running dev server.",
    "                 After `vitehub login`, the call to an app of the Console goes through the Console.",
    "  --timeout <ms> Wait this long for the answer. Default 30000.",
    "  -h, --help     Show this help.",
    "",
  )
  return lines.join("\n")
}

interface ParsedCall {
  help: boolean
  input: Record<string, unknown>
  json: boolean
  timeout?: number
  url?: string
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
  if (!isObject(value)) throw usageError("--input must be a JSON object.")
  return value
}

function parseCall(operation: AnyOperation, flags: readonly Flag[], args: readonly string[], cwd: string): ParsedCall {
  const parsed: ParsedCall = { help: false, input: {}, json: false, yes: false }
  const positional = [...(operationCliOptions(operation)?.positional ?? [])]
  const { command, namespace } = operationCliPath(operation)
  let whole: Record<string, unknown> = {}
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "--") {
      for (const rest of args.slice(index + 1)) {
        const key = positional.shift()
        if (!key) throw usageError(`Unexpected argument ${JSON.stringify(rest)}.`)
        assign(parsed.input, flags.find(flag => flag.key === key), key, kebab(key), rest)
      }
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
      if (name === "url") parsed.url = take()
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
        if (!flag) throw usageError(`Unknown option --${name}. Run \`vitehub ${namespace} ${command} --help\` for the input.`)
        if (flag.type === "boolean") {
          const next = args[index + 1]
          const value = inline !== undefined ? convertScalar("boolean", name, inline) : !negated && (next === "true" || next === "false") ? (index++, next === "true") : true
          parsed.input[key] = negated ? false : value
        }
        else assign(parsed.input, flag, key, name, take())
      }
    }
    else {
      const key = positional.shift()
      if (!key) throw usageError(`Unexpected argument ${JSON.stringify(arg)}.`)
      assign(parsed.input, flags.find(flag => flag.key === key), key, kebab(key), arg)
    }
  }
  parsed.input = { ...whole, ...parsed.input }
  return parsed
}

function writeFailure(failure: OperationFailure, parsed: Pick<ParsedCall, "json">, context: ViteHubCliContext): number {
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

async function throughConsole(url: string, context: ViteHubCliContext, signal: AbortSignal): Promise<{ target: string, authorization: string } | undefined> {
  if (Object.keys(context.env).some(name => name.startsWith("VITEHUB_CONSOLE_PRIVATE_KEY_") && context.env[name])) return
  const warnDiscoveryFailed = () => {
    context.stderr.write("Warning: Console discovery failed. The CLI will call the app directly if time remains.\n")
  }
  try {
    const credential = await readConsoleCredential(context.env, undefined, signal)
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
        return { authorization: `Bearer ${credential.token}`, target: `${credential.origin}/p/${encodeURIComponent(id)}` }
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

function resolveTarget(parsed: ParsedCall, context: ViteHubCliContext): { target: string, roots?: string[] } | { failure: OperationFailure } {
  if (parsed.url) {
    const message = appUrlError(parsed.url)
    if (message) return { failure: failureOf(cliErrorDiagnostics.CLI_R0003({ message })) }
    return { target: parsed.url }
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

function featureOf(operation: AnyOperation): ViteHubCliFeature {
  const flags = flagsOf(operation)
  const { command, namespace } = operationCliPath(operation)
  return {
    description: operation.description,
    name: command,
    async run(args, context) {
      let parsed: ParsedCall
      try {
        parsed = parseCall(operation, flags, args, context.cwd)
      }
      catch (error) {
        const failure = failureOf(error)
        if (args.includes("--json")) return writeFailure(failure, { json: true }, context)
        context.stderr.write(`${failure.message}\nUsage: ${usageOf(operation, flags)}\n`)
        return 1
      }
      if (parsed.help) {
        context.stdout.write(helpOf(operation, flags))
        return 0
      }
      let reads: boolean
      try {
        reads = operationCall(operation, await parseOperationInput(operation, parsed.input)).readOnly === true
      }
      catch (error) {
        return writeFailure(failureOf(error), parsed, context)
      }
      const resolved = resolveTarget(parsed, context)
      if ("failure" in resolved) return writeFailure(resolved.failure, parsed, context)
      const target = resolved.target
      let confirmed = parsed.yes
      if (operation.kind === "destructive" && !parsed.yes && !reads) {
        if (!(process.stdin.isTTY && process.stderr.isTTY) || !await confirm(operation, target)) {
          return writeFailure(failureOf(cliErrorDiagnostics.CLI_R0004({ message: `${operation.name} changes or removes data and was not confirmed.` })), parsed, context)
        }
        confirmed = true
      }
      const signal = AbortSignal.timeout(parsed.timeout ?? 30_000)
      const proxy = parsed.url ? await throughConsole(parsed.url, context, signal) : undefined
      const rpcTarget = {
        ...(proxy ? { authorization: proxy.authorization } : {}),
        confirmed,
        env: context.env,
        ...(context.fetch ? { fetch: context.fetch } : {}),
        ...(resolved.roots ? { roots: resolved.roots } : {}),
        signal,
        url: proxy?.target ?? target,
      }
      let result = await callOperation(rpcTarget, operation.name, parsed.input)
      if (!result.ok && result.status === 404 && result.code === "CONSOLE_NOT_FOUND"
        && operation.name === "invocations.usage" && operation.kind === "read" && namespace === "agent" && command === "usage") {
        result = await callOperation(rpcTarget, "usage.get", parsed.input)
      }
      if (!result.ok) return writeFailure(result, parsed, context)
      const format = operationCliOptions(operation)?.format as ((output: unknown) => string) | undefined
      const output = !parsed.json && format ? format(result.value) : `${JSON.stringify(result.value ?? null, null, 2)}\n`
      context.stdout.write(output)
      return 0
    },
    usage: usageOf(operation, flags),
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
      const [commandName, ...rest] = args
      if (commandName === "-h" || commandName === "--help") {
        context.stdout.write(help())
        return 0
      }
      const command = commands.find(candidate => candidate.name === commandName)
      if (!command) {
        context.stderr.write(`${commandName ? `Unknown ViteHub CLI command: ${namespace} ${name} ${commandName}\n` : ""}${help()}`)
        return 1
      }
      return await command.run(rest, context) ?? 0
    },
    usage,
  }
}

/**
 * One namespace per operation namespace, with a command for each operation. A command name with a space, such as
 * `jobs list`, becomes `list` in the `jobs` group: `vitehub queue jobs list`.
 */
export function createOperationNamespaces(operations: readonly AnyOperation[]): ViteHubCliCommandNamespace[] {
  const namespaces = new Map<string, ViteHubCliCommandNamespace>()
  const groups = new Map<string, { commands: ViteHubCliFeature[], name: string, namespace: string }>()
  for (const operation of operations) {
    if (operation.cli === false) continue
    const { command, namespace: name } = operationCliPath(operation)
    const namespace = namespaces.get(name) ?? { description: `Run the ${name} operations of the app.`, features: [], name }
    const space = command.indexOf(" ")
    if (space < 0) namespace.features.push(featureOf(operation))
    else {
      const groupName = command.slice(0, space)
      const key = `${name} ${groupName}`
      const group = groups.get(key) ?? { commands: [], name: groupName, namespace: name }
      group.commands.push({ ...featureOf(operation), name: command.slice(space + 1) })
      groups.set(key, group)
    }
    if (operationCliOptions(operation)?.default) namespace.defaultFeature = command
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
