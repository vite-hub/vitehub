import { defineOperation as defineWhocallsOperation, OperationError } from "whocalls"

import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { standardJsonSchema } from "./standard-schema.ts"
import { withValibotJsonSchema } from "./valibot.ts"
import { isRecordOrFunction as isObject } from "./object.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { Failure, Operation, OperationDefinition as WhocallsDefinition, RunContext } from "whocalls"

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

/** What ViteHub gives each operation as `ctx.app`. The caller (`cli`, `mcp`, `http`, `ui`, `agent`) is `ctx.caller`. */
export interface OperationApp {
  /** The checked Console access of the call. */
  access: OperationAccess
  /**
   * The tool behind a call over the app RPC: the Console page, the `vitehub` CLI, or an MCP client of the Console. A
   * `vitehub` command runs as the `http` caller, so this is the only place that says it came from the CLI.
   */
  surface?: "cli" | "console" | "mcp"
  /** The signed-in user, or null. */
  user: OperationUser | null
  /** The Agent Actor when an agent calls on behalf of `user`. */
  actor?: OperationActor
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
  /**
   * An agent or an MCP client may pass `lease: "override"` to `content.save`, `content.remove`, `content.rename`, `content.restore`, `content.revert`, and `content.rebase`
   * only when the developer allowed it. Defaults to false, so a model cannot take over a document that a person is editing.
   */
  overrideLeases?: boolean
  /**
   * What an Agent may read of the Channel conversations, set by `operations({ conversations })`. `participant`: only the
   * threads that the Actor takes part in. `all`: every thread. Unset: none.
   */
  conversations?: "all" | "participant"
}

/** The context of a ViteHub operation handler. */
export type OperationRunContext = RunContext<OperationApp>

/**
 * The callers of the ViteHub registry. The Console page is `ui`. A tool that calls the app over HTTP, such as the
 * `vitehub` CLI, is `http`, so `exclude.cli` only removes the generated command.
 */
export const operationCallers = ["cli", "mcp", "http", "ui", "agent"] as const

export type OperationCaller = (typeof operationCallers)[number]

/** Console section that grants access: an id, `false` for any Console user, or a function that reads it from the input. */
export type OperationSection<Input> = string | false | ((input: Input) => string | undefined)

/** What ViteHub adds to a whocalls operation. */
export interface OperationFields<Input> {
  /**
   * Console section that grants access, such as `content`. Defaults to the part of `name` before the dot. `false`: any
   * Console user. A function reads the section from the input, for operations that serve several sections. Section ids
   * cannot contain `:`; it is reserved for scope and read-only grants. A function that returns an invalid id denies the call.
   */
  section?: OperationSection<Input>
  /**
   * The part of the resolved `section` that one call uses, such as the Blob store that the input names. The call then needs
   * the section (every scope) or `"<section>:<scope>"` (only this scope). A scope that is empty, is `read`, or has a
   * `:` needs the whole section.
   */
  scope?(input: Input): string | undefined
  /** `false`: the operation never reads `ctx.app.user`, so the Console skips the session lookup for it. */
  user?: false
  /**
   * The operation runs code of the app, such as a workflow, a job, a task, or a schedule. The Console registers it only
   * when `console.invoke` is on, which is the default in development and off in a production build.
   */
  invoke?: true
  /**
   * The operation does a part of its work in each call. While work remains, its output has `next`. The CLI and a Console
   * action with `resume` call it again with the input `cursor` set to `next` until the output has no `next`.
   */
  resume?: true
}

type WhocallsFields<Input, Output, Accepts> = Omit<WhocallsDefinition<OperationApp, Input, Output, Accepts>, "allow" | "input" | "name" | "output">

/** The definition that `defineOperation` takes. `input` and `output` are Standard Schemas; a valibot schema gets its JSON Schema here. `http.maxBytes` can raise the 64 KiB default but not lower it. */
export type OperationInit<Input, Output, Accepts = Input> = WhocallsFields<Input, Output, Accepts> & OperationFields<Input> & {
  input: StandardSchemaV1<Accepts, Input>
  output?: StandardSchemaV1<unknown, Output>
}

/** A defined ViteHub operation: a whocalls operation with the ViteHub fields. `allow` comes from `section` when the registry is built. */
export type OperationDefinition<Input = unknown, Output = unknown, Name extends string = string, Accepts = Input> = Operation<OperationApp, Input, Output, Name, Accepts> & OperationFields<Input> & {
  section: OperationSection<Input>
}

/**
 * An operation in `server/operations/<section>/<verb>.ts`. Without `name`, the path gives `<section>.<verb>`, and
 * without `section`, the folder gives the section. The build fills both before anything calls the operation.
 */
export type AppOperationDefinition<Input = unknown, Output = unknown, Accepts = Input> = Omit<OperationDefinition<Input, Output, string, Accepts>, "name" | "section"> & {
  name?: undefined
  section?: OperationSection<Input>
}

/** An operation of any input and output, as a registry holds it. */
export type AnyOperation = Operation<OperationApp> & Omit<OperationFields<never>, "section"> & {
  section: string | false | ((input: never) => string | undefined)
}

const nameFormat = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

export function invalidDefinition(name: unknown, reason: string): Error {
  return internalErrorDiagnostics.INTERNAL_R0020({ message: `[vitehub] Operation ${JSON.stringify(name)} is invalid: ${reason}` })
}

function checkFields(name: string | undefined, definition: Pick<OperationInit<never, unknown>, "http" | "scope"> & { section?: unknown }): void {
  if (name !== undefined && !nameFormat.test(name)) throw invalidDefinition(name, "the name must look like `section.verb`, in lower case.")
  const { section } = definition
  if (section !== undefined && section !== false && !(section instanceof Function) && !isSectionId(section)) throw invalidDefinition(name, "section must be a Console section id, a function, or false; section ids cannot contain ':'.")
  if (definition.scope !== undefined && section === false) throw invalidDefinition(name, "scope needs a section id.")
  const maxBytes = definition.http?.maxBytes
  if (maxBytes !== undefined && (!Number.isInteger(maxBytes) || maxBytes < defaultRequestBytes)) {
    throw invalidDefinition(name, `http.maxBytes can only raise the limit above ${defaultRequestBytes} bytes (64 KiB).`)
  }
}

/** A ViteHub diagnostic, an H3 error, or an `OperationError` as the `OperationError` that whocalls reports. Other errors stay as they are. */
export function operationErrorOf(error: unknown): unknown {
  if (error instanceof OperationError || !isObject(error)) return error
  const code: unknown = Reflect.get(error, "code")
  const status: unknown = Reflect.get(error, "status") ?? Reflect.get(error, "statusCode")
  const httpStatus = Number.isInteger(status) && Number(status) >= 400 && Number(status) <= 599 ? Number(status) : undefined
  if (typeof code !== "string" && httpStatus === undefined) return error
  return new OperationError(toOperationFailure(error))
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

/** The whocalls failure of anything an operation throws, always with an HTTP status. */
export function toOperationFailure(error: unknown): Failure & { status: number } {
  const value = Object(error)
  const rawStatus: unknown = Reflect.get(value, "status") ?? Reflect.get(value, "statusCode")
  const status = Number.isInteger(rawStatus) && Number(rawStatus) >= 400 && Number(rawStatus) <= 599 ? Number(rawStatus) : 500
  const why = text(Reflect.get(value, "statusMessage")) ?? (error instanceof Error ? error.message : undefined) ?? "The operation failed."
  const failure: Failure & { status: number } = { code: text(Reflect.get(value, "code")) ?? (status >= 500 ? "OPERATION_FAILED" : "OPERATION_REJECTED"), why, status }
  const fix = text(Reflect.get(value, "fix"))
  const docs = text(Reflect.get(value, "docs"))
  const details: unknown = Reflect.get(value, "details")
  if (fix) failure.fix = fix
  if (docs) failure.docs = docs
  if (status < 500 && isObject(details)) failure.details = details
  return failure
}

/** The default limit of a call, in bytes. */
export const defaultRequestBytes: number = 64 * 1_024
const consoleCommandNames: readonly string[] = ["whoami", "apps", "teams", "members", "invitations", "keys", "mcp-connections", "account", "app-env", "access", "trash"]

/** The top-level setup commands of the CLI, such as `vitehub status`. They run before the project config loads. */
export const setupCommandNames: readonly string[] = ["init", "add", "remove", "status", "catalog", "link", "unlink", "deploy", "deployments", "plugin", "drain", "login", "logout", "update", ...consoleCommandNames]

/** CLI namespaces owned by built-in commands. */
export const reservedOperationNamespaces: readonly string[] = ["inspect", "provision", "seed", ...setupCommandNames]

/** The flags that every generated CLI command reads itself: the global flags of whocalls `createCli`. */
export const reservedOperationFlags: readonly string[] = ["color", "format", "full", "help", "input", "json", "max-chars", "no-input", "non-interactive", "quiet", "read-only", "timeout", "verbose", "version", "yes"]

const reservedOperationFlagSet: ReadonlySet<string> = new Set(reservedOperationFlags)
const valibotObjectSchemaTypes: ReadonlySet<string> = new Set(["object", "strict_object", "loose_object", "object_with_rest"])

function withJsonSchema<Accepts, Value>(schema: StandardSchemaV1<Accepts, Value>): StandardSchemaV1<Accepts, Value> & StandardJSONSchemaV1<Accepts, Value> {
  // SAFETY: `withValibotJsonSchema` adds Standard JSON Schema to a valibot schema, and whocalls rejects any other schema without it.
  return withValibotJsonSchema(schema) as StandardSchemaV1<Accepts, Value> & StandardJSONSchemaV1<Accepts, Value>
}

export function operationInputKeys(schema: StandardSchemaV1): string[] {
  const standard = schema["~standard"]
  if (standard.vendor === "valibot" && Reflect.get(schema, "kind") === "schema" && valibotObjectSchemaTypes.has(String(Reflect.get(schema, "type")))) {
    const entries = Reflect.get(schema, "entries")
    if (isObject(entries)) return Object.keys(entries)
  }
  const properties = standardJsonSchema(schema, "input")?.properties
  return isObject(properties) ? Object.keys(properties) : []
}

function flagName(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()
}

type OperationOptions = { flags?: readonly string[] }

/**
 * Define one operation: a whocalls operation with the ViteHub fields. The Console, the CLI, MCP, and agent tools call
 * the same definition. Contribute it with `vitehub: { operations: [{ module, export }] }` on a Vite plugin. `flags` are
 * the CLI flags that an input key cannot use; they default to `reservedOperationFlags`. A positional key also has a
 * flag, so the rule covers it. An operation with `exclude.cli` has no flags.
 */
export function defineOperation<const Name extends string, Input, Output, Accepts = Input>(definition: OperationInit<Input, Output, Accepts> & { name: Name }, options?: OperationOptions): OperationDefinition<Input, Output, Name, Accepts>
/** An operation in `server/operations/<section>/<verb>.ts` takes its name and section from the path. */
export function defineOperation<Input, Output, Accepts = Input>(definition: OperationInit<Input, Output, Accepts> & { name?: undefined }, options?: OperationOptions): AppOperationDefinition<Input, Output, Accepts>
export function defineOperation<Input, Output, Accepts>(definition: OperationInit<Input, Output, Accepts> & { name?: string }, options: OperationOptions = {}): OperationDefinition<Input, Output, string, Accepts> | AppOperationDefinition<Input, Output, Accepts> {
  const { flags = reservedOperationFlags } = options
  const { name } = definition
  checkFields(name, definition)
  const { output, ...rest } = definition
  const input = withJsonSchema(definition.input)
  if (definition.exclude?.cli === undefined) {
    const keys = operationInputKeys(input)
    const clashes = flags === reservedOperationFlags
      ? keys.filter(key => reservedOperationFlagSet.has(flagName(key)))
      : keys.filter(key => flags.includes(flagName(key)))
    if (clashes.length) {
      throw invalidDefinition(name, `the input key ${clashes.map(key => JSON.stringify(key)).join(", ")} is a CLI flag of every command (${flags.join(", ")}). Rename it or set \`exclude.cli\`.`)
    }
  }
  const operation = defineWhocallsOperation<OperationApp>()({ ...rest, name: name ?? "", input, ...(output ? { output: withJsonSchema(output) } : {}) })
  if (name === undefined) return { ...operation, name: undefined }
  return { ...operation, name, section: definition.section ?? name.split(".")[0] ?? false }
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

/** Whether `value` is a `defineOperation()` result. `pending`: an operation of a file that the path names later. */
export function hasOperationDefinition(value: unknown, pending: boolean): boolean {
  if (!isObject(value) || !(value.run instanceof Function) || typeof value.kind !== "string" || typeof value.summary !== "string") return false
  return typeof value.name === "string" ? nameFormat.test(value.name) : pending && value.name === undefined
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
