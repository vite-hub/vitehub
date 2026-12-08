import { getViteHubErrorShape, isRuntimeDiagnostic, toResultError } from "@vite-hub/runtime"
import type { ResultError, ViteHubErrorDetails } from "@vite-hub/runtime"
import { Diagnostic } from "nostics"
import { isRecord } from "@vite-hub/internal/object"

import { attachWorkspaceSourceRequestExecution, getWorkspaceSourceRequestExecution } from "../sources/request-execution.ts"
import { forwardWorkspaceMetadataTarget } from "../storage/metadata-target.ts"
import { forwardWorkspaceStoreTarget } from "../storage/target.ts"
import { workspaceError } from "./errors.ts"
import { runWorkspaceResultOperation } from "./request-scope.ts"

import type { ReadFileOptions, ReadFileResult, WorkspaceAssetPath, WorkspaceCapabilities, WorkspaceLookupName, WorkspaceName, WorkspaceRevisionView } from "./types.ts"
import type {
  ReadonlyWorkspaceFacade,
  ReadonlyWorkspaceFiles,
  ReadonlyWorkspaceFs,
  WorkspaceHistory,
  WorkspaceReadToolSet,
  WorkspaceWriteToolSet,
  WritableWorkspaceFacade,
  WritableWorkspaceFiles,
  WritableWorkspaceFs,
} from "./use.ts"

/** Code of an error that a `useWorkspace()` method returns, for example `WORKSPACE_NOT_FOUND`. */
export type WorkspaceResultErrorCode = `WORKSPACE_${string}`

/** A Workspace diagnostic with public metadata from the original Workspace error, when available. */
export type WorkspaceResultError = ResultError<WorkspaceResultErrorCode> & { readonly details?: ViteHubErrorDetails }

/** The `[error, data]` tuple that each async method of `useWorkspace()` returns. Check `error` first. */
export type WorkspaceResult<TData> = [error: WorkspaceResultError, data: undefined] | [error: undefined, data: TData]

type ResultMethod<TMethod> = TMethod extends (...args: infer TArgs) => Promise<infer TData>
  ? (...args: TArgs) => Promise<WorkspaceResult<TData>>
  : TMethod

type ResultMethods<T> = { [K in keyof T]: ResultMethod<T[K]> }

interface ReadFileResultMethod<TPath> {
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: TPath, options?: TOptions): Promise<WorkspaceResult<ReadFileResult<TOptions>>>
}

/** `fs` of `useWorkspace(name)`. Each method returns `[error, data]`. */
export type WorkspaceHandleFs<Name extends WorkspaceLookupName = WorkspaceName> =
  Omit<ResultMethods<ReadonlyWorkspaceFs<Name>>, "readFile"> & ReadFileResultMethod<WorkspaceAssetPath<Name>>

/** `fs` of `useWorkspace(name, { mode: "write" })`. Each method returns `[error, data]`. */
export type WritableWorkspaceHandleFs<Name extends WorkspaceLookupName = WorkspaceName> =
  Omit<ResultMethods<WritableWorkspaceFs<Name>>, "readFile"> & ReadFileResultMethod<WorkspaceAssetPath<Name> | (string & {})>

/** A revision that `history.open(id)` of `useWorkspace()` returns. Each async method returns `[error, data]`. */
export type WorkspaceHandleRevisionView = Omit<ResultMethods<WorkspaceRevisionView>, "readFile"> & ReadFileResultMethod<string>

type ResultHistory<THistory> = Omit<ResultMethods<THistory>, "open"> & {
  open(id: string): Promise<WorkspaceResult<WorkspaceHandleRevisionView>>
}

/** The read-only handle that `useWorkspace(name)` returns. Each async method returns `[error, data]`. `tools` builds Agent tools. */
export type WorkspaceHandle<Name extends WorkspaceLookupName = WorkspaceName> =
  ResultMethods<Omit<ReadonlyWorkspaceFiles<Name>, "fs" | "history">> & {
    fs: WorkspaceHandleFs<Name>
    history: ResultHistory<ReadonlyWorkspaceFiles<Name>["history"]>
    tools: WorkspaceReadToolSet
  }

/** The handle that `useWorkspace(name, { mode: "write" })` returns. Each async method returns `[error, data]`. `capabilities` tells what the Store can do. `tools` builds Agent tools. */
export type WritableWorkspaceHandle<Name extends WorkspaceLookupName = WorkspaceName> =
  ResultMethods<Omit<WritableWorkspaceFiles<Name>, "fs" | "history" | "capabilities" | "storeCapabilities">> & {
    readonly capabilities: WorkspaceCapabilities
    loadCapabilities(): Promise<WorkspaceResult<WorkspaceCapabilities>>
    fs: WritableWorkspaceHandleFs<Name>
    history: ResultHistory<WorkspaceHistory>
    tools: WorkspaceWriteToolSet
  }

function isWorkspaceCode(code: string): code is WorkspaceResultErrorCode {
  return code.startsWith("WORKSPACE_")
}

/**
 * The error that a `useWorkspace()` method returns for a thrown failure. A Workspace code keeps its code, `why`, `fix`,
 * and `status`. Any other failure becomes `WORKSPACE_FAILED` with the failure in `cause`.
 */
export function toWorkspaceResultError(cause: unknown): WorkspaceResultError {
  // SAFETY: The guard checked that the diagnostic code starts with `WORKSPACE_`.
  if (isRuntimeDiagnostic(cause) && isWorkspaceCode(cause.code)) return toResultError(cause) as ResultError<WorkspaceResultErrorCode>
  const shape = getViteHubErrorShape(cause)
  const code = shape && isWorkspaceCode(shape.code) ? shape.code : "WORKSPACE_FAILED"
  const fields = isRecord(cause) ? cause : {}
  const message = shape?.message ?? (cause instanceof Error ? cause.message : String(cause))
  const error = toResultError(new Diagnostic({
    code,
    why: typeof fields.why === "string" ? fields.why : message.replace(/^\[vitehub\] /, ""),
    fix: typeof fields.fix === "string" ? fields.fix : "Read `error.cause` for the failure. Check the Workspace Store, then retry.",
    docs: typeof fields.docs === "string" ? fields.docs : undefined,
    cause,
  }))
  const status = fields.status
  if (typeof status === "number") Object.defineProperty(error, "status", { configurable: true, value: status })
  if (shape?.details) Object.defineProperty(error, "details", { value: shape.details })
  return error
}

/** Runs one Workspace operation and returns `[error, data]`. */
export async function workspaceResult<TData>(run: () => Promise<TData>): Promise<WorkspaceResult<TData>> {
  try {
    return [undefined, await runWorkspaceResultOperation(run)]
  }
  catch (cause) {
    return [toWorkspaceResultError(cause), undefined]
  }
}

function resultMethods<T extends object>(source: T): ResultMethods<T> {
  const target: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    target[key] = typeof value === "function"
      ? async (...args: unknown[]) => await workspaceResult(async (): Promise<unknown> => await Reflect.apply(value, source, args))
      : value
  }
  // SAFETY: Each function property of `source` is replaced by one that returns its awaited value as `[error, data]`.
  return target as ResultMethods<T>
}

function revisionResult(view: WorkspaceRevisionView): WorkspaceHandleRevisionView {
  const run = <TArgs extends unknown[], TData>(method: (...args: TArgs) => Promise<TData>) =>
    async (...args: TArgs) => await workspaceResult(async () => await Reflect.apply(method, view, args))
  return {
    revision: view.revision,
    list: run(view.list),
    stat: run(view.stat),
    // SAFETY: `readFile` returns the result type that its options select, as the view method does.
    readFile: run(view.readFile) as WorkspaceHandleRevisionView["readFile"],
    ...(view.preload ? { preload: run(view.preload) } : {}),
    ...(view.lastChanged ? { lastChanged: run(view.lastChanged) } : {}),
  }
}

function historyResult<THistory extends { open(id: string): Promise<WorkspaceRevisionView> }>(history: THistory): ResultHistory<THistory> {
  const methods = resultMethods(history)
  return {
    ...methods,
    open: async (id: string) => {
      const [error, view] = await workspaceResult(async () => await history.open(id))
      return error ? [error, undefined] : [undefined, revisionResult(view)]
    },
  }
}

export function createWorkspaceHandle<Name extends WorkspaceLookupName>(facade: WritableWorkspaceFacade<Name>): WritableWorkspaceHandle<Name>
export function createWorkspaceHandle<Name extends WorkspaceLookupName>(facade: ReadonlyWorkspaceFacade<Name>): WorkspaceHandle<Name>
export function createWorkspaceHandle(facade: ReadonlyWorkspaceFacade | WritableWorkspaceFacade): WorkspaceHandle | WritableWorkspaceHandle {
  const { fs, history, tools } = facade
  const methods = Object.fromEntries(Object.keys(facade)
    .filter(key => key !== "fs" && key !== "history" && key !== "tools" && key !== "capabilities" && key !== "storeCapabilities")
    .map(key => [key, facade[key as keyof typeof facade]]))
  // SAFETY: `resultMethods` maps the facade members one to one, so the handle has the shape of the facade with results.
  const handle = { ...resultMethods(methods), fs: resultMethods(fs), history: historyResult(history), tools } as WorkspaceHandle | WritableWorkspaceHandle
  if ("capabilities" in facade) {
    Object.assign(handle, { loadCapabilities: () => workspaceResult(() => facade.capabilities()) })
    Object.defineProperty(handle, "capabilities", {
      enumerable: true,
      get() {
        const capabilities = "storeCapabilities" in facade ? facade.storeCapabilities : undefined
        if (!capabilities) throw workspaceError("[vitehub] The Workspace Store is not known yet. Call `loadCapabilities()` before reading `capabilities`, or pass `definition`.")
        return capabilities
      },
    })
  }
  attachWorkspaceSourceRequestExecution(handle.fs, getWorkspaceSourceRequestExecution(fs))
  forwardWorkspaceMetadataTarget(fs, handle.fs)
  forwardWorkspaceStoreTarget(fs, handle.fs)
  forwardWorkspaceMetadataTarget(facade, handle)
  forwardWorkspaceStoreTarget(facade, handle)
  return handle
}
