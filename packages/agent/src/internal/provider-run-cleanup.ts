/**
 * Provider run cleanup. This module owns the resources that one Provider Agent
 * Driver run must release, and the deferred cleanup lifecycle that releases
 * them: the Sandbox and its relay, host pass processes, the owned roots, the
 * Workspace session and generated files, the provider runtime, tool
 * transports, the Codex credential home, the resume state, and the session
 * and cwd locks.
 *
 * Invariants that callers rely on:
 * - A run creates one ProviderRunState with createProviderRunState after its
 *   roots and locks exist. The run writes each resource into that object as
 *   soon as the resource exists, so a failure at any point still releases it.
 * - finishProviderRun runs once, from the run's finally block. It releases the
 *   locks only after every deferred cleanup that can still touch the provider
 *   root settles. It returns a recoverable error event when only a cleanup
 *   timeout failed after a completed turn, and throws for other failures.
 * - cleanupRoot runs at most once for a run. Later calls share its promise.
 * - Cleanup that continues after the run returns goes to context.runtime.waitUntil.
 *
 * This module does not start the Driver, send the turn, or read provider events.
 */
import { spawn } from "node:child_process"
import type { FileHandle } from "node:fs/promises"
import { chmod, lstat, readFile, rm, rmdir, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname } from "node:path"
import { stopMarkedProcesses } from "@vite-hub/internal/process-sweep"
import { resolveWorkspaceAutoCommit } from "@vite-hub/workspace/internal/workspace"
import type { ProviderRuntime, ProviderRuntimeSessionStore, ThreadId, TurnId } from "@t3tools/provider-runtime"
import type { WorkspaceSession } from "@vite-hub/workspace"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { setAgentWorkspaceDiff } from "../agent-workspace-runtime.ts"
import type { StreamEvent } from "../messages.ts"
import type { AgentAdapterRunContext, AgentProviderLaunchCommand } from "../types.ts"
import { workspaceAutoCommitDisabled, workspaceDefinitionWithAutoCommitRules } from "../workspace-agent.ts"
import type { startChatGPTTransport } from "./chatgpt-transport.ts"
import { isAuxiliaryAgentAdapterContext } from "./channels.ts"
import type { ProviderSandboxRelay, ProviderSandboxSession } from "./provider-box.ts"
import { hasSafeProviderPath } from "./provider-skills.ts"

export interface GeneratedProviderFile {
  root: string
  appendedContent?: string
  content?: Uint8Array
  directories: string[]
  existed: boolean
  link?: string
  mode?: number
  path: string
}

export async function restoreGeneratedProviderFile(generated: GeneratedProviderFile): Promise<void> {
  // The provider can replace parents after materialization. Leave redirected paths untouched.
  if (!await hasSafeProviderPath(generated.root, dirname(generated.path))) return
  if (generated.appendedContent !== undefined) {
    const entry = await lstat(generated.path).catch(() => undefined)
    if (entry?.isFile()) {
      const content = await readFile(generated.path, "utf8")
      const expectedOffset = (generated.content?.length ?? 0) + (generated.content?.length ? 2 : 0)
      let offset = -1
      for (let candidate = content.indexOf(generated.appendedContent); candidate !== -1; candidate = content.indexOf(generated.appendedContent, candidate + 1)) {
        if (offset === -1 || Math.abs(candidate - expectedOffset) < Math.abs(offset - expectedOffset)) offset = candidate
      }
      if (offset !== -1) {
        await writeFile(generated.path, content.slice(0, offset) + content.slice(offset + generated.appendedContent.length))
      }
      else {
        // The provider may have edited the injected content; preserve the file.
        return
      }
    }
    return
  }
  await rm(generated.path, { force: true, recursive: true })
  if (generated.link !== undefined) await symlink(generated.link, generated.path)
  else if (generated.existed) {
    await writeFile(generated.path, generated.content!)
    if (generated.mode !== undefined) await chmod(generated.path, generated.mode)
  }
  for (const directory of generated.directories.reverse()) {
    await rmdir(directory).catch((error) => {
      // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EEXIST" && code !== "ENOENT" && code !== "ENOTEMPTY") throw error
    })
  }
}

/** A provider session cursor and the developer instructions its session started with. */
export interface ProviderResumeState {
  cursor: unknown
  instructions?: string
}

export interface PartitionedProviderSessionStore {
  commit: (state: ProviderResumeState) => Promise<void>
  consume: () => Promise<ProviderResumeState | undefined>
  invalidate: () => Promise<void>
  runtime: ProviderRuntimeSessionStore
}

export const providerCleanupTimeoutMs = 10_000

// Every process of a host pass starts with this variable. Commands that leave the provider's
// process group still have it, so the pass stops them when it ends.
export const providerPassEnvironmentKey = "VITEHUB_PROVIDER_PASS"

export interface CodexCredentialHome {
  scope?: string
  homePath: string
  /** True for a credential-profile home, which outlives the invocation. */
  persistent?: boolean
  release(reason?: unknown): Promise<void>
}

export function codexRuntimeCleanupFailure(reason: unknown): unknown {
  return reason ?? agentDiagnostics.AGENT_R0677({ message: "[vitehub] Codex Driver runtime cleanup rejected without a reason." })
}

export async function waitForProviderOperation<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
  disposeLateResult?: (value: T) => void | Promise<void>,
  observeLateCleanup?: (cleanup: Promise<void>) => void,
  disposeLateError?: () => void | Promise<void>,
): Promise<T> {
  if (signal?.aborted && disposeLateResult) {
    const cleanup = operation.then(disposeLateResult, disposeLateError)
    observeLateCleanup?.(cleanup)
    void cleanup.catch(() => undefined)
  }
  signal?.throwIfAborted()
  if (!signal) return await operation
  let rejectAbort: ((reason: unknown) => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  const abort = () => rejectAbort?.(signal.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError"))
  signal.addEventListener("abort", abort, { once: true })
  try {
    return await Promise.race([operation, aborted])
  }
  catch (error) {
    if (signal.aborted && disposeLateResult) {
      const cleanup = operation.then(disposeLateResult, disposeLateError)
      observeLateCleanup?.(cleanup)
      void cleanup.catch(() => undefined)
    }
    throw error
  }
  finally {
    signal.removeEventListener("abort", abort)
  }
}

export function createProviderCleanupSignal(invocationSignal: AbortSignal | undefined): { dispose: () => void, signal: AbortSignal } {
  const controller = new AbortController()
  const timeout = setTimeout(() => {
    controller.abort(new DOMException("[vitehub] Provider Agent Driver cleanup timed out.", "TimeoutError"))
  }, providerCleanupTimeoutMs)
  const abort = () => controller.abort(invocationSignal?.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError"))
  if (invocationSignal?.aborted) abort()
  else invocationSignal?.addEventListener("abort", abort, { once: true })
  return {
    dispose() {
      clearTimeout(timeout)
      invocationSignal?.removeEventListener("abort", abort)
    },
    signal: controller.signal,
  }
}

export function providerCleanupTimedOut(error: unknown): boolean {
  return error instanceof DOMException
    && error.name === "TimeoutError"
    && error.message === "[vitehub] Provider Agent Driver cleanup timed out."
}

export async function removeProviderRoot(root: string): Promise<void> {
  if (dirname(root) !== tmpdir() || !basename(root).startsWith("vitehub-provider-")) {
    throw agentDiagnostics.AGENT_R0693({ message: `[vitehub] Refusing to remove unexpected Provider Agent Driver root: ${root}` })
  }
  if (process.platform === "win32") return await rm(root, { force: true, recursive: true })
  await new Promise<void>((resolve, reject) => {
    const child = spawn("rm", ["-rf", "--", root], { stdio: "ignore" })
    let settled = false
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve()
    }
    child.once("error", finish)
    child.once("close", (code, childSignal) => {
      if (code === 0) finish()
      else finish(agentDiagnostics.AGENT_R0694({ message: `[vitehub] Provider Agent Driver root cleanup exited with ${childSignal ? `signal ${childSignal}` : `code ${code}`}.` }))
    })
  })
}

/** Closes the Workspace session. It commits the changes only when the invocation completed without `failed`. */
export async function closeWorkspace(context: AgentAdapterRunContext, session: WorkspaceSession | undefined, failed: boolean, abortSignal: AbortSignal) {
  if (!session) return
  try {
    if (failed || !context.workspaceDefinition || context.workspaceMode !== "write") return
    if (workspaceAutoCommitDisabled(context.workspaceDefinition, context.workspaceAutoCommit)) return
    const diff = await session.diff({ abortSignal })
    const definition = workspaceDefinitionWithAutoCommitRules(context.workspaceDefinition, context.workspaceAutoCommit)
    const commit = resolveWorkspaceAutoCommit(definition, diff)
    if (!commit) return
    await session.commit({ abortSignal, message: commit.message || "provider-workspace-session" })
    setAgentWorkspaceDiff(context.context, diff)
  }
  finally {
    await session.close({ abortSignal })
  }
}

/** The resources of one Provider Agent Driver run, and the cleanup that is still pending for them. */
export interface ProviderRunState {
  readonly context: AgentAdapterRunContext
  readonly effectiveSignal: AbortSignal | undefined
  readonly root: string
  readonly ownsRoot: boolean
  readonly launchRoot: string | undefined
  readonly temporaryRoot: { root: string, path: string } | undefined
  readonly providerPass: string | undefined
  readonly preservesProviderSession: boolean
  readonly sessionKey: string | undefined
  readonly resumeCursors: Map<string, ProviderResumeState>
  readonly releaseCwdLock: (() => void) | undefined
  readonly releaseSessionLock: (() => void) | undefined
  readonly generatedProviderFiles: GeneratedProviderFile[]
  readonly activeWorkspaceCommands: Set<Promise<unknown>>
  readonly deferredRuntimeStopped: Promise<void>
  readonly releaseDeferredRuntimeStopped: () => void
  readonly workspaceCleanup: Promise<void>
  readonly releaseWorkspaceCleanup: () => void
  workspaceSession?: WorkspaceSession
  providerCwd: string
  onProviderExit?: AgentProviderLaunchCommand["onExit"]
  runtime?: ProviderRuntime
  providerSandbox?: ProviderSandboxSession
  providerSandboxRelay?: ProviderSandboxRelay
  toolServer?: { close(): Promise<void>, mcp: { authorizationHeader: string, endpoint: string } }
  chatgptTransport?: Awaited<ReturnType<typeof startChatGPTTransport>>
  codexCredentialHome?: CodexCredentialHome
  sessionStore?: PartitionedProviderSessionStore
  eventLog?: FileHandle
  restoreGeneratedGitMetadata?: () => Promise<void>
  pendingResumeCursor: unknown
  developerInstructionsDigest?: string
  caught?: unknown
  completed: boolean
  deferredSessionConsume?: Promise<void>
  runtimeCleanupDeferred: boolean
  deferredRuntimeCleanup?: Promise<void>
  deferredRuntimeFailure?: unknown
  rootCleanup?: Promise<void>
  workspaceCleanupDeferred: boolean
  deferredWorkspaceCleanup?: Promise<void>
}

export function createProviderRunState(input: Pick<ProviderRunState, "context" | "effectiveSignal" | "root" | "ownsRoot" | "launchRoot" | "temporaryRoot" | "providerPass" | "preservesProviderSession" | "sessionKey" | "resumeCursors" | "releaseCwdLock" | "releaseSessionLock" | "pendingResumeCursor">): ProviderRunState {
  let releaseDeferredRuntimeStopped!: () => void
  const deferredRuntimeStopped = new Promise<void>((resolve) => {
    releaseDeferredRuntimeStopped = resolve
  })
  let releaseWorkspaceCleanup!: () => void
  const workspaceCleanup = new Promise<void>((resolve) => {
    releaseWorkspaceCleanup = resolve
  })
  return {
    ...input,
    activeWorkspaceCommands: new Set<Promise<unknown>>(),
    completed: false,
    deferredRuntimeStopped,
    generatedProviderFiles: [],
    providerCwd: input.root,
    releaseDeferredRuntimeStopped,
    releaseWorkspaceCleanup,
    runtimeCleanupDeferred: false,
    workspaceCleanup,
    workspaceCleanupDeferred: false,
  }
}

async function closeProviderSandbox(state: ProviderRunState) {
  // Closing a Sandbox can synchronize an authoritative cwd back, so a close failure fails the invocation.
  await Promise.all([
    state.providerSandboxRelay?.close().catch(() => undefined),
    state.providerSandbox?.session.close(),
  ])
}

function removeRoots(state: ProviderRunState) {
  return Promise.all([
    state.ownsRoot ? removeProviderRoot(state.root) : Promise.resolve(),
    // A command can leave a file that the invocation cannot remove. That must not fail
    // the invocation. A later invocation removes the root after this process stops.
    state.temporaryRoot ? removeProviderRoot(state.temporaryRoot.root).catch(() => undefined) : Promise.resolve(),
    state.launchRoot ? rm(state.launchRoot, { force: true, recursive: true }) : undefined,
  ]).then(() => undefined)
}

export function cleanupRoot(state: ProviderRunState): Promise<void> {
  return state.rootCleanup ??= closeProviderSandbox(state)
    .then(() => state.providerPass ? stopMarkedProcesses(providerPassEnvironmentKey, state.providerPass) : Promise.resolve())
    .then(() => removeRoots(state), async (error: unknown) => {
      await removeRoots(state).catch(() => undefined)
      throw error
    })
}

export function observeLateCleanup(state: ProviderRunState, cleanup: Promise<void>): void {
  void cleanup.catch(() => undefined)
  try {
    state.context.runtime.waitUntil(cleanup)
  }
  catch {}
}

export function deferRuntimeCleanup(state: ProviderRunState, cleanup: Promise<void>): void {
  state.runtimeCleanupDeferred = true
  state.deferredRuntimeCleanup = cleanup
  observeLateCleanup(state, cleanup)
}

export function deferSessionConsume(state: ProviderRunState, cleanup: Promise<void>): void {
  state.deferredSessionConsume = cleanup
  observeLateCleanup(state, cleanup)
}

export function deferWorkspaceSessionCleanup(state: ProviderRunState, cleanup: Promise<void>): void {
  state.workspaceCleanupDeferred = true
  state.deferredWorkspaceCleanup = cleanup
  observeLateCleanup(state, cleanup)
}

export async function releaseCodexCredentialHome(state: ProviderRunState, reason?: unknown): Promise<void> {
  const home = state.codexCredentialHome
  if (!home) return
  await home.release(reason)
  if (state.codexCredentialHome === home) state.codexCredentialHome = undefined
}

export async function finalizeDeferredRuntime(state: ProviderRunState, sessionThreadId?: ThreadId, turnId?: TurnId): Promise<void> {
  try {
    if (sessionThreadId && turnId) await state.runtime!.interruptTurn(sessionThreadId, turnId).catch(() => undefined)
    if (sessionThreadId) await state.runtime!.stopSession(sessionThreadId)
  }
  finally {
    try {
      await state.runtime!.close()
    }
    catch (error) {
      state.deferredRuntimeFailure = codexRuntimeCleanupFailure(error)
      throw error
    }
    finally {
      state.releaseDeferredRuntimeStopped()
      await state.workspaceCleanup
      await cleanupRoot(state)
    }
  }
}

export async function finalizeLateRuntimeCreation(state: ProviderRunState): Promise<void> {
  state.releaseDeferredRuntimeStopped()
  await state.workspaceCleanup
  await cleanupRoot(state)
}

/**
 * Releases the run's resources from its finally block. Returns the recoverable
 * error event that the run yields when only cleanup timeouts failed after a
 * completed turn.
 */
export async function finishProviderRun(state: ProviderRunState): Promise<StreamEvent | undefined> {
  const cleanupErrors: unknown[] = []
  if (state.eventLog) await state.eventLog.close().catch(error => { cleanupErrors.push(error) })
  const cleanup = createProviderCleanupSignal(state.completed ? undefined : state.effectiveSignal)
  let cleanupTimedOut = false
  let invocationCleanupDeferred: Promise<void> | undefined
  let forcedRootCleanup: Promise<void> | undefined
  let runtimeCleanupSettled = false
  let runtimeCleanupFailure: unknown
  if (state.runtimeCleanupDeferred) {
    observeLateCleanup(state, (async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined
      const stopped = await Promise.race([
        state.deferredRuntimeStopped.then(() => true),
        new Promise<false>(resolve => timeout = setTimeout(() => resolve(false), providerCleanupTimeoutMs)),
      ])
      if (timeout) clearTimeout(timeout)
      if (stopped) runtimeCleanupSettled = true
      else cleanupTimedOut = true
      await releaseCodexCredentialHome(state, stopped
        ? state.deferredRuntimeFailure
        : agentDiagnostics.AGENT_R0723({ message: "[vitehub] Provider Agent Driver deferred runtime cleanup timed out." }))
    })())
  }
  let exitCallbackPending = false
  let exitCallbackFailed = false
  let workspaceFinalization: Promise<void> | undefined
  const finalizeWorkspace = (signal = cleanup.signal) => workspaceFinalization ??= (async () => {
    try {
      for (const generated of state.generatedProviderFiles.reverse()) await restoreGeneratedProviderFile(generated)
    }
    catch (error) {
      cleanupErrors.push(error)
    }
    try {
      await state.restoreGeneratedGitMetadata?.()
    }
    catch (error) {
      cleanupErrors.push(error)
    }
    try {
      await closeWorkspace(
        state.context,
        state.workspaceSession,
        Boolean(state.caught ?? cleanupErrors[0] ?? !state.completed),
        signal,
      )
    }
    catch (error) {
      cleanupErrors.push(error)
    }
    finally {
      state.releaseWorkspaceCleanup?.()
    }
  })()
  const toolCleanup = Promise.all([
    Promise.resolve().then(() => state.toolServer?.close()),
    Promise.resolve().then(() => state.chatgptTransport?.close()),
  ])
  const shutdownTask = (async () => {
    const runtimeCleanup = state.runtimeCleanupDeferred
      ? state.deferredRuntimeStopped.finally(() => runtimeCleanupSettled = true)
      : Promise.resolve()
          .then(() => state.runtime?.close())
          .catch((error) => {
            runtimeCleanupFailure = codexRuntimeCleanupFailure(error)
            throw error
          })
          .finally(() => runtimeCleanupSettled = true)
    const runtimeAndToolCleanup = await Promise.allSettled([
      runtimeCleanup,
      toolCleanup,
    ])
    for (const result of runtimeAndToolCleanup) {
      const repeatsInvocationFailure = state.caught !== undefined
        && result.status === "rejected"
        && (result.reason === state.caught || result.reason === state.effectiveSignal?.reason)
      if (result.status === "rejected" && !repeatsInvocationFailure) cleanupErrors.push(result.reason)
    }
    if (!state.runtimeCleanupDeferred) {
      try {
        const runtimeResult = runtimeAndToolCleanup[0]
        await releaseCodexCredentialHome(state, runtimeResult?.status === "rejected" ? codexRuntimeCleanupFailure(runtimeResult.reason) : undefined)
      }
      catch (error) {
        cleanupErrors.push(error)
      }
    }
    for (const result of await Promise.allSettled(state.activeWorkspaceCommands)) {
      if (result.status === "rejected" && !state.caught) cleanupErrors.push(result.reason)
    }
  })()
  const exitCallbackTask = shutdownTask.then(async () => {
    if (state.onProviderExit && !isAuxiliaryAgentAdapterContext(state.context) && !runtimeCleanupFailure && !state.deferredRuntimeFailure && !cleanupTimedOut) {
      exitCallbackPending = true
      const exitCleanup = createProviderCleanupSignal(undefined)
      try {
        await waitForProviderOperation(
          Promise.resolve().then(() => state.onProviderExit!({ cwd: state.providerCwd, abortSignal: exitCleanup.signal })),
          exitCleanup.signal,
        )
      }
      catch (error) {
        exitCallbackFailed = true
        cleanupErrors.push(error)
      }
      finally {
        exitCallbackPending = false
        exitCleanup.dispose()
      }
    }
  })
  const cleanupTask = exitCallbackTask.then(async () => {
    const finalizationCleanup = createProviderCleanupSignal(undefined)
    const finalizationTask = (async () => {
      await finalizeWorkspace(finalizationCleanup.signal)
      if (!state.runtimeCleanupDeferred && !state.workspaceCleanupDeferred) {
        try {
          await cleanupRoot(state)
        }
        catch (error) {
          cleanupErrors.push(error)
        }
      }
    })()
    try {
      await waitForProviderOperation(finalizationTask, finalizationCleanup.signal)
    }
    finally {
      finalizationCleanup.dispose()
    }
  })
  try {
    await waitForProviderOperation(shutdownTask, cleanup.signal)
    cleanup.dispose()
    await cleanupTask
    if (state.codexCredentialHome) {
      try {
        await releaseCodexCredentialHome(state)
      }
      catch (error) {
        cleanupErrors.push(error)
      }
    }
  }
  catch (error) {
    cleanupTimedOut = providerCleanupTimedOut(error)
    const repeatsInvocationFailure = state.caught !== undefined && (error === state.caught || error === state.effectiveSignal?.reason)
    if (!repeatsInvocationFailure) cleanupErrors.push(error)
    if (cleanupTimedOut) {
      if (runtimeCleanupFailure !== undefined) cleanupErrors.push(runtimeCleanupFailure)
      try {
        await releaseCodexCredentialHome(state, runtimeCleanupFailure ?? (runtimeCleanupSettled ? undefined : error))
      }
      catch (releaseError) {
        cleanupErrors.push(releaseError)
      }
      forcedRootCleanup = toolCleanup
        .catch(() => undefined)
        .then(() => finalizeWorkspace())
        .finally(() => cleanupRoot(state))
      observeLateCleanup(state, forcedRootCleanup)
      void cleanupTask.catch(() => undefined)
    }
    else if (repeatsInvocationFailure && !state.runtimeCleanupDeferred && !state.workspaceCleanupDeferred) {
      let timeout: ReturnType<typeof setTimeout> | undefined
      const cleanupTimeout = agentDiagnostics.AGENT_R0725({ message: "[vitehub] Provider Agent Driver invocation cleanup timed out." })
      invocationCleanupDeferred = Promise.race([
        shutdownTask.then(() => true),
        new Promise<false>(resolve => timeout = setTimeout(() => resolve(false), providerCleanupTimeoutMs)),
      ]).then(async (stopped) => {
        if (stopped) await exitCallbackTask
        else cleanupTimedOut = true
      }).finally(async () => {
        if (timeout) clearTimeout(timeout)
        try {
          await releaseCodexCredentialHome(state, runtimeCleanupFailure ?? (runtimeCleanupSettled ? undefined : cleanupTimeout))
        }
        finally {
          await finalizeWorkspace()
          await cleanupRoot(state)
        }
      })
      observeLateCleanup(state, invocationCleanupDeferred)
      void cleanupTask.catch(() => undefined)
    }
  }
  finally {
    cleanup.dispose()
  }
  // Keep the checkout lock held until every cleanup path that can still touch
  // the provider state.root has settled. A forced state.root cleanup may finish while a
  // deferred state.runtime shutdown is still stopping provider code in that state.root.
  const deferredResourceCleanups = [
    forcedRootCleanup,
    invocationCleanupDeferred,
    cleanupTimedOut ? cleanupTask : undefined,
    state.deferredRuntimeCleanup,
    state.deferredWorkspaceCleanup,
  ].filter((cleanup): cleanup is Promise<void> => cleanup !== undefined)
  if (state.deferredSessionConsume) deferredResourceCleanups.push(state.deferredSessionConsume)
  const deferredCleanup = deferredResourceCleanups.length
    ? Promise.allSettled(deferredResourceCleanups).then(() => undefined)
    : undefined
  if (state.preservesProviderSession && state.sessionKey) {
    if (state.completed && state.caught === undefined && cleanupErrors.length === 0 && !deferredCleanup && state.pendingResumeCursor !== undefined) {
      try {
        const resumeState = { cursor: state.pendingResumeCursor, ...(state.developerInstructionsDigest === undefined ? {} : { instructions: state.developerInstructionsDigest }) }
        await state.sessionStore?.commit(resumeState)
        state.resumeCursors.set(state.sessionKey, resumeState)
      }
      catch (error) {
        cleanupErrors.push(error)
        state.resumeCursors.delete(state.sessionKey)
        try {
          await state.sessionStore?.invalidate()
        }
        catch (invalidationError) {
          cleanupErrors.push(invalidationError)
        }
      }
    }
    else {
      state.resumeCursors.delete(state.sessionKey)
      try {
        await state.sessionStore?.invalidate()
      }
      catch (error) {
        cleanupErrors.push(error)
      }
    }
  }
  const releaseLocks = () => {
    state.releaseCwdLock?.()
    state.releaseSessionLock?.()
  }
  if (deferredCleanup) void deferredCleanup.then(releaseLocks, releaseLocks)
  else releaseLocks()
  if (cleanupErrors.length) {
    const cleanupError = new AggregateError(state.caught === undefined ? cleanupErrors : [state.caught, ...cleanupErrors], "[vitehub] Provider Agent Driver cleanup failed.")
    if (state.completed && state.caught === undefined && !exitCallbackPending && !exitCallbackFailed && cleanupErrors.every(providerCleanupTimedOut)) {
      return { error: cleanupError.message, recoverable: true, type: "error" }
    }
    else throw cleanupError
  }
}
