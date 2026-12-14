import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { standardJsonSchema } from "./standard-schema.ts"
import { withValibotJsonSchema } from "./valibot.ts"
import { isRecordOrFunction as isObject } from "./object.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"

/** `read` never changes state. `write` changes state. `destructive` deletes or publishes. */
export type OperationKind = "read" | "write" | "destructive"

/** The signed-in user of a call. */
export interface OperationUser {
  id: string
  name?: string
  email?: string
  image?: string
  [key: string]: unknown
}

/** The Agent Actor when an agent calls through a capability or MCP on behalf of a user. */
export interface OperationActor {
  id: string
  kind?: string
  label?: string
  meta?: object
}

/** The checked Console access of a call. `vite-hub` issues it. `ConsoleAccess` has this shape. */
export interface OperationAccess {
  readonly mode: string
  /**
   * The sections that the call may use. `"all"` when no section filter applies. An entry is a section id (`"kv"`, every
   * operation of the section), `"<section>:read"` (only the operations that read), or `"<section>:<scope>"` (only the
   * calls of a scoped operation for that scope, such as `"blob:media"` for one Blob store). `"<section>:<scope>:read"`
   * allows only the reads of that scope.
   */
  readonly sections: "all" | readonly string[]
  readonly user?: OperationUser
  /**
   * Who signed the call: `"console"` when the ViteHub Console signed it for a person, whose `user` is then a Console
   * account and not an app user, or `"cli"` for a key. Not set for other calls.
   */
  readonly via?: "console" | "cli"
}

export interface OperationContext {
  /** The checked Console access of the call. */
  access: OperationAccess
  /** The signed-in user, or null. */
  user: OperationUser | null
  /** The Agent Actor when an agent calls on behalf of `user`. */
  actor?: OperationActor
  surface: "console" | "cli" | "mcp" | "agent"
  /** Set by the host from generated build identity, never from request input or runtime NODE_ENV. */
  development?: boolean
  /**
   * The project root of a development server, for operations that read build files, such as `bundle.report`. Hosts set
   * it only with `development`, so a deployed server never reads project files through it.
   */
  projectRoot?: string
  env?: Record<string, unknown>
  waitUntil?: (task: Promise<unknown>) => void
  request?: Request
  /**
   * The request event of the HTTP request that carries the call, when there is one: the Request of the Console route,
   * with its Standard Context. Operations hand it to app hooks that read the request's own session, such as `identify`
   * of Comments.
   */
  event?: unknown
  /** Operations set a success status here, such as 202 for an accepted call. */
  response?: { status?: number }
  /**
   * An agent or an MCP client may pass `lease: "override"` to `content.save`, `content.remove`, `content.rename`, and `content.restore`
   * only when the developer allowed it. Defaults to false, so a model cannot take over a document that a person is editing.
   */
  overrideLeases?: boolean
  /**
   * What an Agent may read of the Channel conversations, set by `operations({ conversations })`. `participant`: only the
   * threads that the Actor takes part in. `all`: every thread. Unset: none.
   */
  conversations?: "all" | "participant"
}

/** Console section that grants access: an id, `false` for any Console user, or a function that reads it from the input. */
export type OperationSection<Input> = string | false | ((input: Input) => string | undefined)

/** The fields of an operation that do not depend on where the file lives. */
export interface OperationFields<Input, Output, CallerInput = unknown> {
  /** One sentence. Becomes the CLI help line and the MCP tool description. */
  description: string
  /**
   * The part of a string `section` that one call uses, such as the Blob store that the input names. The call then needs
   * the section (every scope) or `"<section>:<scope>"` (only this scope). A scope that is empty, is `read`, or has a
   * `:` needs the whole section.
   */
  scope?: (input: Input) => string | undefined
  /** `read` never changes state. `write` changes state. `destructive` deletes or publishes; the CLI asks for `--yes`, MCP marks `destructiveHint`, agents require approval by default. */
  kind: OperationKind
  /** Standard Schema (valibot in this repo). Its Standard JSON Schema builds CLI flags and the MCP input schema. */
  input: StandardSchemaV1<CallerInput, Input>
  output?: StandardSchemaV1<unknown, Output>
  /** `false`: no `vitehub` command. The Console and MCP still call the operation. */
  cli?: false | {
    /** Defaults: namespace = section, command = verb. */
    namespace?: string
    /** A space groups commands: `jobs list` and `jobs show` run as `vitehub <namespace> jobs list` and `jobs show`. */
    command?: string
    /** Input keys read from positional arguments, in order. */
    positional?: string[]
    /** Human output, written verbatim. Without it the CLI prints JSON. `--json` always prints JSON. */
    format?: (output: Output) => string
    /** `vitehub <namespace>` runs this command when no command is named. */
    default?: boolean
    /** Skip the default 30-second CLI deadline for the app request. `--timeout <ms>` still sets a deadline, and transport and host limits still apply. */
    longRunning?: boolean
  }
  /** Largest request body in bytes. It can raise the 64 KiB default but not lower it. */
  maxRequestBytes?: number
  /**
   * Returns true when this call only reads, such as a dry run of a `destructive` operation. The CLI then skips the
   * confirmation, and agents run it without approval. Without it, every call of a `destructive` operation asks.
   */
  readOnlyWhen?: (input: Input) => boolean
  /**
   * How MCP offers the operation as a tool. `false`: MCP does not offer it, such as an editor transport that only the
   * Console uses. `title`: the short title that clients show, instead of the name in words. `format`: the text of a
   * result for the Agent, such as a list of lines. The result stays the structured content. Without `format`, the text
   * is the result as JSON.
   */
  mcp?: false | { title?: string, format?: (output: NoInfer<Output>) => string }
  /** `false`: the operation never reads `context.user`, so the Console skips the session lookup for it. */
  user?: false
  /**
   * The operation runs code of the app, such as a workflow, a job, a task, or a schedule. The Console registers it only
   * when `console.invoke` is on, which is the default in development and off in a production build.
   */
  invoke?: true
  run: (input: Input, context: OperationContext) => Output | Promise<Output>
}

export interface OperationDefinition<Input, Output, CallerInput = unknown> extends OperationFields<Input, Output, CallerInput> {
  /** `<section>.<verb>`, such as `content.publish`. Unique per app. */
  name: string
  /**
   * Console section that grants access, such as `content`. Defaults to the part of `name` before the dot. `false`: any
   * Console user. A function reads the section from the input, for operations that serve several sections. Section ids
   * cannot contain `:`; it is reserved for scope and read-only grants. A function that returns an invalid id denies the call.
   */
  section: OperationSection<Input>
}

/**
 * An operation in `server/operations/<section>/<verb>.ts`. Without `name`, the path gives `<section>.<verb>`, and
 * without `section`, the folder gives the section. The build fills both before anything calls the operation.
 */
export interface AppOperationDefinition<Input, Output, CallerInput = unknown> extends OperationFields<Input, Output, CallerInput> {
  name?: undefined
  section?: OperationSection<Input>
}

/** An operation of any input and output, as a registry holds it. */
export interface AnyOperation extends Omit<OperationDefinition<unknown, unknown>, "cli" | "input" | "mcp" | "output" | "readOnlyWhen" | "run" | "scope" | "section"> {
  readOnlyWhen?: (input: never) => boolean
  cli?: false | { namespace?: string, command?: string, default?: boolean, longRunning?: boolean, positional?: string[], format?: (output: never) => string }
  mcp?: false | { title?: string, format?: (output: never) => string }
  input: StandardSchemaV1
  output?: StandardSchemaV1
  run: (input: never, context: OperationContext) => unknown
  scope?: (input: never) => string | undefined
  section: string | false | ((input: never) => string | undefined)
}

/** The fields every surface reports for a failed call. */
export interface OperationFailure {
  code: string
  message: string
  fix?: string
  docs?: string
  details?: Record<string, unknown>
  status: number
}

export type OperationResult<Output = unknown> =
  | { ok: true, value: Output }
  | ({ ok: false } & OperationFailure)

const nameFormat = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/
const kinds: ReadonlySet<string> = new Set<OperationKind>(["read", "write", "destructive"])

export function invalidDefinition(name: unknown, reason: string): Error {
  return internalErrorDiagnostics.INTERNAL_R0020({ message: `[vitehub] Operation ${JSON.stringify(name)} is invalid: ${reason}` })
}

function checkDefinition(definition: unknown, pending = false): void {
  if (!isObject(definition)) throw invalidDefinition(undefined, "defineOperation() takes an object.")
  const { name } = definition
  const unnamed = pending && name === undefined
  if (!unnamed && (String(name) !== name || !nameFormat.test(name))) throw invalidDefinition(name, "the name must look like `section.verb`, in lower case.")
  if (String(definition.description) !== definition.description || !definition.description) throw invalidDefinition(name, "add a one sentence description.")
  const { section } = definition
  if (!(unnamed && section === undefined) && section !== false && !(section instanceof Function) && !isSectionId(section)) throw invalidDefinition(name, "section must be a Console section id, a function, or false; section ids cannot contain ':'.")
  if (definition.scope !== undefined && (!(definition.scope instanceof Function) || (!unnamed && String(section) !== section))) throw invalidDefinition(name, "scope must be a function, and it needs a section id.")
  if (!kinds.has(String(definition.kind))) throw invalidDefinition(name, 'kind must be "read", "write", or "destructive".')
  const input = definition.input
  if (!isObject(input) || !isObject(input["~standard"]) || !(input["~standard"].validate instanceof Function)) throw invalidDefinition(name, "input must be a Standard Schema, such as a valibot object.")
  if (!(definition.run instanceof Function)) throw invalidDefinition(name, "run must be a function.")
  const { maxRequestBytes } = definition
  if (maxRequestBytes !== undefined && (!Number.isInteger(maxRequestBytes) || Number(maxRequestBytes) < defaultRequestBytes)) {
    throw invalidDefinition(name, `maxRequestBytes can only raise the limit above ${defaultRequestBytes} bytes (64 KiB).`)
  }
  if (definition.readOnlyWhen !== undefined && !(definition.readOnlyWhen instanceof Function)) throw invalidDefinition(name, "readOnlyWhen must be a function.")
  const { mcp } = definition
  if (mcp !== undefined && mcp !== false && (!isObject(mcp)
    || (mcp.title !== undefined && (String(mcp.title) !== mcp.title || !mcp.title))
    || (mcp.format !== undefined && !(mcp.format instanceof Function)))) {
    throw invalidDefinition(name, "mcp must be false, or an object with a title string and a format function.")
  }
}

/** The default limit of a call, in bytes. */
export const defaultRequestBytes: number = 64 * 1_024
const consoleCommandNames: readonly string[] = ["whoami", "apps", "teams", "members", "invitations", "keys", "mcp-connections", "account", "app-env", "access"]

/** The top-level setup commands of the CLI, such as `vitehub status`. They run before the project config loads. */
export const setupCommandNames: readonly string[] = ["init", "add", "remove", "status", "catalog", "link", "unlink", "deploy", "deployments", "drain", "login", "logout", "update", ...consoleCommandNames]

/** CLI namespaces owned by built-in commands. */
export const reservedOperationNamespaces: readonly string[] = ["inspect", "provision", "seed", ...setupCommandNames]

/** Input keys that the generated CLI commands read themselves. */
export const reservedOperationFlags: readonly string[] = ["input", "json", "timeout", "yes"]

type OperationOptions = { flags?: readonly string[] }

/**
 * Define one operation. The Console, the CLI, MCP, and agent tools call the same definition. Contribute it with
 * `vitehub: { operations: [{ module, export }] }` on a Vite plugin. `flags` are the CLI flags that an input key cannot
 * use; they default to `reservedOperationFlags`. A positional key, such as `json` in `cli: { positional: ['json'] }`,
 * is not a flag, so it may have one of these names. If `url` is not positional, `--url` after the command name is
 * the input. Otherwise `--url` always names the app. An operation with `cli: false` has no flags.
 */
export function defineOperation<Input, Output, CallerInput = unknown>(definition: OperationFields<Input, Output, CallerInput> & { name: string, section?: OperationSection<Input> }, options?: OperationOptions): OperationDefinition<Input, Output, CallerInput>
/** An operation in `server/operations/<section>/<verb>.ts` takes its name and section from the path. */
export function defineOperation<Input, Output, CallerInput = unknown>(definition: AppOperationDefinition<Input, Output, CallerInput>, options?: OperationOptions): AppOperationDefinition<Input, Output, CallerInput>
export function defineOperation<Input, Output, CallerInput>(definition: OperationFields<Input, Output, CallerInput> & { name?: string, section?: OperationSection<Input> }, options: OperationOptions = {}) {
  const { flags = reservedOperationFlags } = options
  const named = typeof definition.name === "string" && definition.section === undefined ? { ...definition, section: definition.name.split(".")[0] } : definition
  checkDefinition(named, true)
  const defined = { ...named, input: withValibotJsonSchema(definition.input) }
  const properties = operationInputJsonSchema(defined as unknown as AnyOperation).properties
  const positional = definition.cli === false ? undefined : definition.cli?.positional ?? []
  const clashes = isObject(properties) && positional ? Object.keys(properties).filter(key => flags.includes(key) && !positional.includes(key)) : []
  if (clashes.length) {
    throw invalidDefinition(definition.name, `the input key ${clashes.map(key => JSON.stringify(key)).join(", ")} is a CLI flag of every command (${flags.join(", ")}). Rename it, add it to \`cli.positional\`, or set \`cli: false\`.`)
  }
  return defined
}

/**
 * Gives an operation without a name its name and section from its file, `path` relative to `operations/` without the
 * extension: `reports/list` is `reports.list` in the section `reports`. An explicit `name` or `section` wins, so the
 * path is not checked against them. A file that holds a list names each operation itself.
 */
export function nameOperationFromPath(item: unknown, path: string | undefined, listed: boolean): unknown {
  if (!isObject(item) || item.name !== undefined) return item
  const [folder, file] = path?.split("/") ?? []
  if (listed || !file) {
    throw invalidDefinition(undefined, listed
      ? "an operation in a list needs a `name`."
      : "add a `name`, or put the file in `server/operations/<section>/<verb>.ts`, where the path gives the name.")
  }
  const name = `${folder}.${file}`
  if (!nameFormat.test(name)) throw invalidDefinition(name, "the folder and the file must be lower case words, such as `reports/list-all.ts`, or set `name`.")
  return { ...item, name, section: item.section ?? folder }
}

export function isOperation(value: unknown): value is AnyOperation {
  return hasOperationDefinition(value, false)
}

export function hasOperationDefinition(value: unknown, pending: boolean): boolean {
  try {
    checkDefinition(value, pending)
    return true
  }
  catch {
    return false
  }
}

/** The contribution of one plugin: operations, or a module that exports them. */
export interface OperationContributionEntry {
  /** The absolute path of the module that generated code imports, such as `ownModule(import.meta.url, "operations")`. */
  module: string
  /** Named export that holds an operation or an array of operations. Defaults to `default`. */
  export?: string
  /** For a file in `server/operations/`: its path inside that folder without the extension, such as `reports/list`. It names an operation that has no `name`. */
  path?: string
  /** Loads the export in the tool process, for a module that the tool cannot resolve by name. */
  load?: () => Promise<unknown>
  /** `false`: the app already has these operations at runtime. Only tools such as the CLI and `vitehub inspect` read the entry. */
  runtime?: false
}

/** The contribution of a plugin: a list, or a function that returns it, for a plugin that reads the project first. */
export type OperationContributions = readonly OperationContributionEntry[] | (() => readonly OperationContributionEntry[] | Promise<readonly OperationContributionEntry[]>)

/** A column of a Console section that a Vite plugin declares. */
export interface OperationConsoleColumn {
  /** Dot path into each item of the list result, such as `author.name`. */
  key: string
  label: string
  /** `datetime` shows milliseconds since the epoch as a relative date. `excerpt` cuts a long text. `status` shows a colored dot. */
  format?: "datetime" | "excerpt" | "status"
  /** The color of each value of a `status` column, such as `{ failed: "error" }`. Other values are neutral. */
  tones?: Readonly<Record<string, "error" | "info" | "neutral" | "success" | "warning">>
}

/** One element of a row detail spec. */
export interface OperationConsoleDetailElement {
  type: "KeyValue" | "Section" | "Stack" | "Text"
  /** `Section` reads `title`, `Text` reads `text`, `KeyValue` reads `label` and `value`. A value can be `{ $state: "/path" }` or `{ $item: "/path" }`. */
  props: Readonly<Record<string, unknown>>
  children?: readonly string[]
  /** Renders the children once per item of the array at `statePath`. */
  repeat?: { statePath: string, key?: string }
}

/**
 * The panel that opens when a person selects a row. The Console calls `operation` with `{ id }` of the row and renders
 * `spec` with the result as its state. The spec is the read-only JSON Render subset: `Stack`, `Section`, `Text`, and
 * `KeyValue`, with `$state`, `$item`, and `repeat`.
 */
export interface OperationConsoleDetail {
  kind: "spec"
  /** The version of the spec format. The Console keeps the table when it does not know the version. */
  version: 1
  /** A `read` operation of the same plugin, such as `reports.get`. */
  operation: string
  spec: { root: string, elements: Readonly<Record<string, OperationConsoleDetailElement>> }
}

/**
 * A read-only Console section that a Vite plugin declares next to its operations. The section lists the items that
 * `view.operation` returns, called with the signed-in Console user, and opens `view.detail` for a row.
 *
 * - `id` is a new lowercase route segment, such as `reports`. It cannot be the id of a ViteHub section.
 * - `view.operation` and `view.detail.operation` are `read` operations of the same plugin, named `<id>.<verb>`, with
 *   `section: <id>`. So `console.authorize` grants the section and its operations together.
 */
export interface OperationConsoleSection {
  id: string
  label: string
  description: string
  /** ViteHub or Lucide class name, such as `i-vitehub-bundle` or `i-lucide-file-text`. */
  icon: string
  view: {
    kind: "operation-view"
    /** Browser entry bundled by the project. Console renders the columns until the viewer is trusted. */
    component?: string
    columns: readonly OperationConsoleColumn[]
    /** Show the first column as a heading and the other fields below it. Omit for a table. */
    layout?: "entries"
    /** States the source and limits of the items. */
    notice: string
    /** A `read` operation that returns an array of objects with an `id`, such as `reports.list`. */
    operation: string
    detail?: OperationConsoleDetail
  }
}

/** The Console sections of a plugin: a list, or a function that returns it, for a plugin that reads the project first. */
export type OperationConsoleSections = readonly OperationConsoleSection[] | (() => readonly OperationConsoleSection[] | undefined | Promise<readonly OperationConsoleSection[] | undefined>)

export interface OperationContributingPlugin {
  name?: string
  vitehub?: { operations?: OperationContributions, consoleSections?: OperationConsoleSections }
}


export function isSectionId(section: unknown): section is string {
  return typeof section === "string" && section !== "" && !section.includes(":")
}

/** JSON Schema of the input, for CLI flags and MCP tool schemas. Falls back to an open object. */
export function operationInputJsonSchema(operation: AnyOperation): Record<string, unknown> {
  return standardJsonSchema(operation.input, "input") ?? { type: "object" }
}
