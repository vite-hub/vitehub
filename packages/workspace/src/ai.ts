import { normalizeSafeWorkspacePath } from "./core/path.ts"
import { appendWorkspaceFile, copyWorkspacePath } from "./fs-ops.ts"
import { loadWorkspaceShellModule } from "./runtime/dependency-loaders.ts"
import { getWorkspaceSourceRequestExecution } from "./sources/request-execution.ts"

import type { Workspace, WorkspaceAssets, WorkspaceMaterializeSourcesResult, WriteFileOptions } from "./core/types.ts"
import type { JSONSchema7, Schema, Tool, ToolSet } from "ai"
import type { ExecutionBudget } from "@vite-hub/runtime"
import type { CommandRunner } from "@vite-hub/runtime/execution"
import { parseDuration } from "@vite-hub/runtime/duration"
import { executionBudgetCharged, executionBudgetOverride, markExecutionBudgetHandled } from "@vite-hub/runtime/internal/execution-budget"
import { workspaceErrorDiagnostics } from "./error-diagnostics.ts"

export type { WorkspaceMaterializeSourcesResult } from "./core/types.ts"

type ShellObservationEvent =
  | "command_finished"
  | "command_timed_out"
  | "policy_denied"

interface ShellRuntimeExecOptions {
  budget?: ExecutionBudget
  cwd?: string
  env?: Record<string, string>
  maxOutputLength?: number
  onStderr?: (chunk: string) => void
  onStdout?: (chunk: string) => void
  signal?: AbortSignal
  stdin?: string
  timeout?: number
  workspacePaths?: string[]
}

interface ShellObservation {
  command?: string
  cwd?: string
  durationMs?: number
  event: ShellObservationEvent
  exitCode: number | null
  maxOutputLength?: number
  outputTruncated?: boolean
  stderr: string
  stdout: string
  timedOut?: boolean
  workspaceGuardrail?: {
    kind: "broad_search" | "missing_path" | "no_match" | "timeout"
    path?: string
  }
}

interface ShellAnalyzeOptions {
  maxInputBytes?: number
  timeoutMs?: number
}

interface ShellAnalyzeResult {
  commands?: string[]
  error?: string
  hasCommandSubstitution?: boolean
  hasHeredocs?: boolean
  hasPipelines?: boolean
  hasRedirects?: boolean
  ok: boolean
  parser: "sh-syntax"
}

interface ShellProcess {
  id: string
  command: string
  cwd?: string
  stop(): Promise<ShellObservation>
}

interface ShellBoundary {
  cwd: boolean
  env: boolean
  filesystem: {
    mountPoint?: string
    writable: boolean
  }
  network: boolean | "unknown"
  processes: {
    background: boolean
    interactive: boolean
  }
  streaming: boolean
  timeout: {
    enforcedBy: "provider" | "runtime" | "unsupported"
    supported: boolean
  }
  execution?: {
    isolation: "in_process" | "process" | "provider_managed" | "unknown"
    model: "virtual" | "host" | "unknown"
  }
  resources?: {
    output: {
      enforcedBy: "provider" | "runtime" | "unsupported"
      unit: "characters"
    }
  }
}

interface ShellDriver {
  analyze?: (command: string, options?: ShellAnalyzeOptions) => Promise<ShellAnalyzeResult>
  boundary: ShellBoundary
  exec(command: string, options?: ShellRuntimeExecOptions): Promise<ShellObservation>
  startProcess?: (command: string, options?: ShellRuntimeExecOptions) => Promise<ShellProcess>
}

interface ShellSessionPolicy {
  maxOutputLength?: number
  maxShellCalls?: number
  timeout?: number
}

export type WorkspaceShellResult = ShellObservation

export interface WorkspacePathResult {
  path: string
}

export interface WorkspaceMoveResult {
  from: string
  to: string
}

export interface WorkspaceReadOperations {
  list?: boolean
  materialize?: boolean
  read?: boolean
  search?: boolean
}

export interface WorkspaceWriteOperations {
  appendFile?: boolean
  copyFile?: boolean
  deletePath?: boolean
  makeDir?: boolean
  rename?: boolean
  writeFile?: boolean
}

export type WorkspaceToolOperations = WorkspaceReadOperations & {
  write?: true | WorkspaceWriteOperations
}

export interface WorkspaceToolOptions<Operations extends WorkspaceToolOperations | undefined = undefined, SourceRequests extends boolean = boolean> extends Pick<ShellSessionPolicy, "maxOutputLength" | "maxShellCalls" | "timeout"> {
  broadSearchPaths?: string[]
  cwd?: string
  executionBudget?: ExecutionBudget
  shellDriver?: ShellDriver | (() => MaybePromise<ShellDriver | undefined>)
  operations?: Operations
  sourceRequests?: SourceRequests
}

export type EnabledReadCapability<Operations, Key extends keyof WorkspaceReadOperations> = Operations extends Record<Key, infer Value>
  ? Value extends false ? false : true
  : true

export type ShellEnabled<Operations, SourceRequests extends boolean = false> = true extends
  | SourceRequests
  | EnabledReadCapability<Operations, "list">
  | EnabledReadCapability<Operations, "read">
  | EnabledReadCapability<Operations, "search">
  ? true
  : false

type ResolvedWriteOperations<Operations> = Operations extends { write: infer Write } ? Write : false

export type WorkspaceWriteToolMap = {
  appendFile: Tool<{ content: string, path: string }, WorkspacePathResult>
  copyFile: Tool<{ from: string, overwrite?: boolean, to: string }, WorkspaceMoveResult>
  deletePath: Tool<{ force?: boolean, path: string, recursive?: boolean }, WorkspacePathResult>
  makeDir: Tool<{ path: string, recursive?: boolean }, WorkspacePathResult>
  rename: Tool<{ from: string, overwrite?: boolean, to: string }, WorkspaceMoveResult>
  writeFile: Tool<{ content: string, mediaType?: string, path: string }, WorkspacePathResult>
}

type EnabledWriteTools<Selection> = Selection extends true
  ? WorkspaceWriteToolMap
  : Selection extends WorkspaceWriteOperations
    ? {
        [Key in keyof WorkspaceWriteToolMap as Key extends keyof Selection
          ? Selection[Key] extends true ? Key : never
          : never]: WorkspaceWriteToolMap[Key]
      }
    : {}

export type WorkspaceTools<Operations = undefined, SourceRequests extends boolean = false> = ((ShellEnabled<Operations, SourceRequests> extends true
  ? { shell: Tool<{ command: string }, WorkspaceShellResult> }
  : {}) & EnabledWriteTools<ResolvedWriteOperations<Operations>>
  & (Operations extends { materialize: true }
    ? { materialize_sources: Tool<{ path?: string, sources?: string[] }, WorkspaceMaterializeSourcesResult> }
    : {})
  ) & ToolSet

const defaultMaxOutputLength = 30_000
const workspaceMountPoint = "/workspace"
const aiSchemaSymbol = Symbol.for("vercel.ai.schema")

type WorkspaceShellModule = typeof import("@vite-hub/shell/workspace")

type ValidationResult<T> =
  | { success: true, value: T }
  | { error: Error, success: false }

type JsonSchemaInput = JSONSchema7 | (() => JSONSchema7)
type MaybePromise<T> = T | Promise<T>
type WorkspaceSessionStarter = Pick<Workspace, "startSession">

function jsonSchema<T = unknown>(
  schema: JsonSchemaInput,
  { validate }: { validate?: (value: unknown) => PromiseLike<ValidationResult<T>> | ValidationResult<T> } = {},
): Schema<T> {
  let resolved = schema
  return {
    [aiSchemaSymbol]: true,
    _type: undefined,
    get jsonSchema() {
      if (typeof resolved === "function") resolved = resolved()
      return resolved
    },
    validate,
  } as unknown as Schema<T>
}

function tool<T extends Tool<any, any>>(definition: T): T {
  return definition
}

function isWorkspace(input: Workspace | WorkspaceAssets): input is Workspace {
  return hasOwnMethod(input, "sync")
}

function hasWriteCapabilities(workspace: Workspace, enabled: ReturnType<typeof resolveWriteOperations>): boolean {
  const required = new Set<keyof Workspace>()
  if (enabled.writeFile || enabled.appendFile) {
    required.add("writeFile")
  }
  if (enabled.appendFile) {
    required.add("readFile")
  }
  if (enabled.deletePath || enabled.rename) {
    required.add("rm")
  }
  if (enabled.makeDir || enabled.copyFile || enabled.rename) {
    required.add("mkdir")
  }
  if (enabled.copyFile || enabled.rename) {
    required.add("writeFile")
    required.add("stat")
    required.add("exists")
    required.add("readFile")
    required.add("list")
  }
  return [...required].every(key => hasOwnMethod(workspace, key))
}

function getWorkspaceSessionStarter(input: Workspace | WorkspaceAssets): WorkspaceSessionStarter | undefined {
  return hasOwnMethod(input, "startSession")
    ? input as WorkspaceSessionStarter
    : undefined
}

function hasOwnMethod(value: Workspace | WorkspaceAssets, key: PropertyKey): boolean {
  return Object.hasOwn(value, key) && typeof Reflect.get(value, key) === "function"
}

function createWorkspaceSessionShellDriver(starter: WorkspaceSessionStarter, sandboxShell: WorkspaceShellModule["sandboxShell"]): ShellDriver {
  return {
    boundary: {
      cwd: true,
      env: true,
      filesystem: {
        mountPoint: workspaceMountPoint,
        writable: true,
      },
      network: "unknown",
      processes: {
        background: false,
        interactive: false,
      },
      streaming: false,
      timeout: {
        enforcedBy: "runtime",
        supported: true,
      },
    },
    async exec(command: string, execOptions: ShellRuntimeExecOptions = {}) {
      const session = await starter.startSession({
        ...(execOptions.signal ? { signal: execOptions.signal } : {}),
        paths: execOptions.workspacePaths,
      })
      const runner: CommandRunner = {
        exec: async (file, args = [], options = {}) => [undefined, await session.exec(file, [...args], {
          cwd: options.cwd,
          env: options.env,
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.timeout ? { timeout: parseDuration(options.timeout) } : {}),
        })],
      }
      let observation: ShellObservation
      try {
        observation = await sandboxShell(runner).exec(command, { ...execOptions, cwd: execOptions.cwd || workspaceMountPoint })
      }
      catch (error) {
        try {
          await session.close()
        }
        catch (closeError) {
          throw new AggregateError([error, closeError], "[vitehub] Workspace shell execution failed and session cleanup also failed.")
        }
        throw error
      }
      await session.close()
      return { ...observation, cwd: execOptions.cwd }
    },
  }
}

async function resolveShellDriver(
  driver: WorkspaceToolOptions["shellDriver"],
): Promise<ShellDriver | undefined> {
  return typeof driver === "function" ? await driver() : driver
}

function isUnavailableWorkspaceSession(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes("Workspace exec requires an executable runtime")
    || message.includes("Workspace exec requires a Sandbox session host")
    || (message.includes("Workspace") && message.includes("is not registered"))
}

function cleanWorkspaceShellPath(path: string) {
  return normalizeSafeWorkspacePath(path.replace(/^\/workspace(?:\/|$)/, ""), { allowEmpty: true })
}

function cleanMutationPath(path: string) {
  const normalized = cleanWorkspaceShellPath(path)
  if (!normalized) throw workspaceErrorDiagnostics.WORKSPACE_R0001({ message: "[vitehub] Workspace root is not a valid mutation target." })
  return normalized
}

interface WorkspaceToolPluginProfile {
  input: (input: Record<string, unknown>) => Record<string, unknown> | undefined
  name: "file.modify" | "shell"
  result: (output: unknown) => Record<string, unknown> | undefined
}

const shellPluginProfile: WorkspaceToolPluginProfile = {
  name: "shell",
  input: ({ command }) => typeof command === "string" ? { command } : undefined,
  result: (output) => {
    // SAFETY: `result` receives what the shell tool's `execute` returned, a `WorkspaceShellResult`.
    const { exitCode, stderr, stdout } = output as WorkspaceShellResult
    return Number.isInteger(exitCode) ? { exit_code: exitCode, output: stdout + stderr } : undefined
  },
}

function fileModifyPluginProfile(kind: "edit" | "write"): WorkspaceToolPluginProfile {
  return {
    input: ({ path }) => typeof path === "string" ? { operations: [{ kind, path: `${workspaceMountPoint}/${cleanMutationPath(path)}` }] } : undefined,
    name: "file.modify",
    result: () => ({}),
  }
}

function resolveReadOperations(operations: WorkspaceReadOperations | WorkspaceToolOperations | undefined) {
  return {
    list: operations?.list !== false,
    materialize: operations?.materialize === true,
    read: operations?.read !== false,
    search: operations?.search !== false,
  }
}

function resolveWriteOperations(write: true | WorkspaceWriteOperations | undefined) {
  if (write === true) {
    return {
      appendFile: true,
      copyFile: true,
      deletePath: true,
      makeDir: true,
      rename: true,
      writeFile: true,
    }
  }

  return {
    appendFile: write?.appendFile === true,
    copyFile: write?.copyFile === true,
    deletePath: write?.deletePath === true,
    makeDir: write?.makeDir === true,
    rename: write?.rename === true,
    writeFile: write?.writeFile === true,
  }
}

function shellCommandsFor(operations: ReturnType<typeof resolveReadOperations>) {
  const commands: string[] = []
  if (operations.list) commands.push("pwd", "ls", "find")
  if (operations.read) commands.push("cat", "head", "tail", "wc")
  if (operations.search) commands.push("grep", "rg")
  return commands
}

function describeShellCommands(commands: string[], options: { sourceRequests?: boolean } = {}) {
  const supported = new Set(commands)
  const available = [
    supported.has("pwd") && "`pwd`",
    supported.has("ls") && "`ls`",
    supported.has("find") && "`find`",
    (supported.has("rg") || supported.has("grep")) && "`rg [-i] pattern [path...]`, `grep -ri pattern [path...]`",
    supported.has("cat") && "`cat`",
    supported.has("head") && "`head`",
    supported.has("tail") && "`tail`",
    supported.has("wc") && "`wc`",
    options.sourceRequests && "controlled `curl` for API-backed Sources listed under `.vitehub/sources/*.json`",
  ].filter(Boolean)
  const examples = [
    supported.has("rg") && supported.has("head") && "`rg 'siff|PLC' ingestion forecasting-engine | head -n 20`",
    supported.has("rg") && !supported.has("head") && "`rg 'siff|PLC' ingestion forecasting-engine`",
    supported.has("find") && "`find ingestion -type f -name '*.sql'`",
    supported.has("cat") && supported.has("head") && "`cat forecasting-engine/README.md | head -n 40`",
    options.sourceRequests && "`curl --json '{\"region\":\"eu\"}' https://example.com/api/source`",
  ].filter(Boolean)

  return [
    "Inspect files in `/workspace` with a Bash-compatible shell.",
    `Use these commands: ${available.join(", ")}.`,
    options.sourceRequests && "For controlled `curl`, inspect the matching `.vitehub/sources/<sourceKey>.json` descriptor first; ViteHub validates the request against the Source Request Shape and injects Source credentials.",
    "Pipes, redirects, chaining, quoted patterns, and multiline scripts are supported.",
    "Skip unsupported helpers such as `xargs`, `awk`, `sed`, `sort`, `cut`, or `python`.",
    "Answer conversational messages directly; do not use shell commands such as `echo` to compose replies.",
    examples.length && `Examples: ${examples.join("; ")}.`,
  ].filter(Boolean).join(" ")
}

type ShellToolState = { fs?: ReturnType<WorkspaceShellModule["createReadonlyWorkspaceFs"]> }

async function runShellCommand(
  state: ShellToolState,
  input: Workspace | WorkspaceAssets,
  command: string,
  options: { broadSearchPaths: string[], budget?: ExecutionBudget, budgetCharged?: boolean, commands: string[], cwd: string, shellDriver?: WorkspaceToolOptions["shellDriver"], maxOutputLength: number, signal?: AbortSignal, timeout?: number },
): Promise<WorkspaceShellResult> {
  const networkGrants = getWorkspaceSourceRequestExecution(input)
  // SAFETY: The loader imports @vite-hub/shell/workspace, which WorkspaceShellModule describes.
  const { createReadonlyWorkspaceFs, runWorkspaceInspectionCommand, sandboxShell } = await loadWorkspaceShellModule() as WorkspaceShellModule
  state.fs ??= createReadonlyWorkspaceFs(input)
  const inspectionOptions = {
    budget: options.budget,
    budgetCharged: options.budgetCharged,
    broadSearchPaths: options.broadSearchPaths,
    commands: options.commands,
    cwd: options.cwd,
    fs: state.fs,
    maxOutputLength: options.maxOutputLength,
    networkGrants,
    signal: options.budget
      ? options.signal ? AbortSignal.any([options.signal, options.budget.signal]) : options.budget.signal
      : options.signal,
    timeout: options.timeout,
  }
  const starter = getWorkspaceSessionStarter(input)
  if (starter) {
    try {
      const result = await runWorkspaceInspectionCommand(input, command, {
        ...inspectionOptions,
        driver: createWorkspaceSessionShellDriver(starter, sandboxShell),
      })
      if (options.budget?.signal.aborted) throw options.budget.signal.reason
      return result
    }
    catch (error) {
      if (!isUnavailableWorkspaceSession(error)) throw error
    }
  }
  const driver = await resolveShellDriver(options.shellDriver)
  const result = await runWorkspaceInspectionCommand(input, command, {
    ...inspectionOptions,
    ...(driver ? { driver } : {}),
  })
  if (options.budget?.signal.aborted) throw options.budget.signal.reason
  return result
}

function sizeOf(content: string | Uint8Array) {
  return typeof content === "string" ? new TextEncoder().encode(content).byteLength : content.byteLength
}

async function materializeWorkspaceSourcesTool(
  input: Workspace | WorkspaceAssets,
  options: { path?: string, sources?: string[] },
): Promise<WorkspaceMaterializeSourcesResult> {
  if (hasOwnMethod(input, "materializeSources") && typeof input.materializeSources === "function") {
    return await input.materializeSources(options)
  }

  const started = Date.now()
  const path = cleanWorkspaceShellPath(options.path || "") || ""
  const entries = await input.list(path, { recursive: true })
  let bytes = 0
  let directories = 0
  let files = 0

  for (const entry of entries) {
    if (entry.type === "directory") {
      directories++
      continue
    }
    const content = await input.readFile(entry.path, { encoding: "binary" })
    bytes += sizeOf(content)
    files++
  }

  return {
    bytes,
    directories,
    durationMs: Date.now() - started,
    files,
    path,
    sources: [],
  }
}

function createWriteTools(workspace: Workspace, enabled: ReturnType<typeof resolveWriteOperations>, budget?: ExecutionBudget): Partial<WorkspaceWriteToolMap> {
  const charge = (executionOptions: unknown, inputBytes = 0) => {
    const charged = Boolean((executionOptions as { [executionBudgetCharged]?: boolean } | undefined)?.[executionBudgetCharged])
    if (!charged) {
      try {
        budget?.recordToolCall(inputBytes)
      }
      catch (error) {
        budget?.cancel(error)
        throw error
      }
    }
  }
  const result: Partial<WorkspaceWriteToolMap> = {}

  if (enabled.writeFile) {
    result.writeFile = Object.assign(tool({
      description: "Write a text file to the workspace.",
      inputSchema: jsonSchema<{ content: string, mediaType?: string, path: string }>({
        additionalProperties: false,
        properties: {
          content: { type: "string" },
          mediaType: { type: "string" },
          path: { type: "string" },
        },
        required: ["path", "content"],
        type: "object",
      }),
      execute: async ({ content, mediaType, path }, executionOptions) => {
        charge(executionOptions, sizeOf(content))
        const normalized = cleanMutationPath(path)
        await workspace.writeFile(normalized, content, { mediaType } satisfies WriteFileOptions)
        return { path: normalized }
      },
    }), { pluginProfile: fileModifyPluginProfile("write") })
  }

  if (enabled.appendFile) {
    result.appendFile = Object.assign(tool({
      description: "Append text to a workspace file, creating it if it does not exist.",
      inputSchema: jsonSchema<{ content: string, path: string }>({
        additionalProperties: false,
        properties: {
          content: { type: "string" },
          path: { type: "string" },
        },
        required: ["path", "content"],
        type: "object",
      }),
      execute: async ({ content, path }, executionOptions) => {
        charge(executionOptions, sizeOf(content))
        const normalized = cleanMutationPath(path)
        await appendWorkspaceFile(workspace, normalized, content)
        return { path: normalized }
      },
    }), { pluginProfile: fileModifyPluginProfile("edit") })
  }

  if (enabled.deletePath) {
    result.deletePath = tool({
      description: "Delete a file or directory from the workspace.",
      inputSchema: jsonSchema<{ force?: boolean, path: string, recursive?: boolean }>({
        additionalProperties: false,
        properties: {
          force: { type: "boolean" },
          path: { type: "string" },
          recursive: { type: "boolean" },
        },
        required: ["path"],
        type: "object",
      }),
      execute: async ({ force, path, recursive }, executionOptions) => {
        charge(executionOptions)
        const normalized = cleanMutationPath(path)
        await workspace.rm(normalized, { force, recursive })
        return { path: normalized }
      },
    })
  }

  if (enabled.makeDir) {
    result.makeDir = tool({
      description: "Create a directory in the workspace.",
      inputSchema: jsonSchema<{ path: string, recursive?: boolean }>({
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          recursive: { type: "boolean" },
        },
        required: ["path"],
        type: "object",
      }),
      execute: async ({ path, recursive }, executionOptions) => {
        charge(executionOptions)
        const normalized = cleanMutationPath(path)
        await workspace.mkdir(normalized, { recursive })
        return { path: normalized }
      },
    })
  }

  if (enabled.copyFile) {
    result.copyFile = tool({
      description: "Copy a file or directory inside the workspace.",
      inputSchema: jsonSchema<{ from: string, overwrite?: boolean, to: string }>({
        additionalProperties: false,
        properties: {
          from: { type: "string" },
          overwrite: { type: "boolean" },
          to: { type: "string" },
        },
        required: ["from", "to"],
        type: "object",
      }),
      execute: async ({ from, overwrite = false, to }, executionOptions) => {
        charge(executionOptions)
        const source = cleanMutationPath(from)
        const target = cleanMutationPath(to)
        await copyWorkspacePath(workspace, source, target, overwrite)
        return { from: source, to: target }
      },
    })
  }

  if (enabled.rename) {
    result.rename = tool({
      description: "Move or rename a file or directory inside the workspace.",
      inputSchema: jsonSchema<{ from: string, overwrite?: boolean, to: string }>({
        additionalProperties: false,
        properties: {
          from: { type: "string" },
          overwrite: { type: "boolean" },
          to: { type: "string" },
        },
        required: ["from", "to"],
        type: "object",
      }),
      execute: async ({ from, overwrite = false, to }, executionOptions) => {
        charge(executionOptions)
        const source = cleanMutationPath(from)
        const target = cleanMutationPath(to)
        await copyWorkspacePath(workspace, source, target, overwrite)
        await workspace.rm(source, { recursive: true, force: true })
        return { from: source, to: target }
      },
    })
  }

  return result
}

export function createWorkspaceTools<Operations extends WorkspaceToolOperations | undefined = undefined, SourceRequests extends boolean = false>(
  input: Workspace | WorkspaceAssets,
  options: WorkspaceToolOptions<Operations, SourceRequests> = {},
): WorkspaceTools<Operations, SourceRequests> {
  const resolved = {
    broadSearchPaths: options.broadSearchPaths || [],
    commands: shellCommandsFor(resolveReadOperations(options.operations)),
    cwd: options.cwd || workspaceMountPoint,
    shellDriver: options.shellDriver,
    budget: options.executionBudget,
    materialize: resolveReadOperations(options.operations).materialize,
    maxShellCalls: options.maxShellCalls,
    maxOutputLength: options.maxOutputLength ?? defaultMaxOutputLength,
    timeout: options.timeout,
    write: resolveWriteOperations(options.operations?.write),
  }
  if (options.sourceRequests && getWorkspaceSourceRequestExecution(input)) resolved.commands.push("curl")
  let shellCalls = 0
  const writeEnabled = Object.values(resolved.write).some(Boolean)

  if (!resolved.commands.length && !resolved.materialize && !writeEnabled) {
    throw workspaceErrorDiagnostics.WORKSPACE_R0002({ message: "[vitehub] createWorkspaceTools requires at least one enabled workspace operation." })
  }

  if (writeEnabled && (!isWorkspace(input) || !hasWriteCapabilities(input, resolved.write))) {
    throw workspaceErrorDiagnostics.WORKSPACE_R0003({ message: "[vitehub] Write operations require a mutable Workspace. A useWorkspace(name, { mode: \"write\" }).tools.write() call provides one." })
  }

  const result: Record<string, Tool<any, any>> = {}

  if (resolved.commands.length) {
    const state: ShellToolState = {}
    result.shell = Object.assign(tool({
      description: describeShellCommands(resolved.commands, {
        sourceRequests: resolved.commands.includes("curl"),
      }),
      inputSchema: jsonSchema<{ command: string }>({
        additionalProperties: false,
        properties: {
          command: {
            description: "A Bash-compatible workspace shell command. Use pipes, redirects, chaining, and quoted patterns as needed.",
            type: "string",
          },
        },
        required: ["command"],
        type: "object",
      }),
      execute: async ({ command }, executionOptions) => {
        const abortSignal = executionOptions?.abortSignal
        const executionBudget = (executionOptions as (typeof executionOptions & { [executionBudgetOverride]?: ExecutionBudget }) | undefined)?.[executionBudgetOverride] ?? resolved.budget
        if (typeof resolved.maxShellCalls === "number" && shellCalls >= resolved.maxShellCalls) {
          return {
            command,
            cwd: resolved.cwd,
            event: "policy_denied",
            exitCode: 126,
            stderr: `[vitehub] Workspace shell command budget exhausted after ${resolved.maxShellCalls} calls. The Workspace Tools shell call budget is exhausted for this run.\n`,
            stdout: "",
          } satisfies WorkspaceShellResult
        }
        shellCalls += 1
        const alreadyCharged = Boolean((executionOptions as (typeof executionOptions & { [executionBudgetCharged]?: boolean }) | undefined)?.[executionBudgetCharged])
        if (!alreadyCharged) {
          try {
            executionBudget?.recordToolCall()
          }
          catch (error) {
            executionBudget?.cancel(error)
            throw error
          }
        }
        return await runShellCommand(state, input, command, { ...resolved, budget: executionBudget, budgetCharged: Boolean(executionBudget), signal: abortSignal })
      },
    }), { pluginProfile: shellPluginProfile })
    if (resolved.budget) markExecutionBudgetHandled(result.shell, resolved.budget)
  }

  if (resolved.materialize) {
    result.materialize_sources = Object.assign(tool({
      description: [
        "Materialize complete workspace source snapshots as an explicit tool step before shell inspection.",
        "This prepares whole sources, not individual files or partial limits.",
      ].join(" "),
      inputSchema: jsonSchema<{ path?: string, sources?: string[] }>({
        additionalProperties: false,
        properties: {
          path: {
            description: "Workspace path prefix to materialize. Defaults to the workspace root.",
            type: "string",
          },
          sources: {
            description: "Optional source names to materialize.",
            items: { type: "string" },
            type: "array",
          },
        },
        type: "object",
      }),
      execute: async ({ path, sources }, executionOptions) => {
        if (!(executionOptions as { [executionBudgetCharged]?: boolean } | undefined)?.[executionBudgetCharged]) resolved.budget?.recordToolCall()
        return await materializeWorkspaceSourcesTool(input, { path, sources })
      },
    }), { icon: "i-lucide-folder-sync", title: "Materialized Workspace sources" })
    if (resolved.budget) markExecutionBudgetHandled(result.materialize_sources, resolved.budget)
  }

  if (writeEnabled) {
    // SAFETY: writeEnabled is only set for a mutable Workspace with write operations.
    const writeTools = createWriteTools(input as Workspace, resolved.write, resolved.budget)
    Object.assign(result, writeTools)
    if (resolved.budget) {
      for (const writeTool of Object.values(writeTools)) {
        if (writeTool) markExecutionBudgetHandled(writeTool, resolved.budget)
      }
    }
  }

  // SAFETY: These flags match its type parameters; Source requests require an executor and empty configurations throw above.
  return result as WorkspaceTools<Operations, SourceRequests>
}
