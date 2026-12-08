import { canRetryCloudflareRequest, cloudflareRetryDelays, readCloudflareFailure } from '../../internal/cloudflare-failure.ts'
import { sleep } from '../internal/shared/utils'
import { isSandboxTaskError, sandboxTaskError } from '../sandbox-task/errors'
import { executeSandboxTaskDefinition } from './execute'
import { prepareSandboxTaskDefinition } from './definition-preparation'
import { combineSandboxTaskErrors, readSandboxTaskErrorMetadata, toSandboxTaskError } from './error-normalization'
import { createTaskSandbox, type SandboxTaskExecutionProvider, type TaskSandbox } from './task-sandbox'
import type { ResolvedTaskSandbox } from './provider-loader'
import {
  resolveSandboxTaskDefinitionOptions,
  createCloudflareExecutionSandboxId,
  DEFAULT_SANDBOX_TASK_TIMEOUT_MS,
  detectSandbox,
  isSandboxAvailable,
  resolveRuntimeProvider,
  resolveTaskSandbox,
  withSandboxTaskProvider,
} from './provider-resolution'
import { toSandboxTaskResultError } from './result'
import { getSandboxTaskRuntimeConfig, getSandboxTaskRuntimeLocalProvider, getSandboxTaskRuntimeRegistry, type SandboxTaskRegistryEntry, type SandboxTaskRuntimeRegistry } from './state'

import type {
  SandboxTaskConfig,
  ResolvedSandboxTaskOptions,
  SandboxTaskError,
  SandboxTaskExecutionOptions,
  SandboxTaskRunArguments,
  SandboxTaskRunResult,
} from '../module-types'
import { getSandboxTaskFeatureDriver } from '../module-types'
import { toResultError, type ExecutionAuthority } from '@vite-hub/runtime'
import { unsupportedOperation } from '@vite-hub/runtime/capabilities'
import { parseDuration, type Duration } from '@vite-hub/runtime/duration'
import { runtimeErrorDiagnostics } from '@vite-hub/runtime/internal/error-diagnostics'
import { Diagnostic } from 'nostics'
import type { SandboxSnapshot } from '../../use-sandbox.ts'
import type { Sandbox } from '../../index.ts'
import { cloudflareTaskCapabilities, containerTaskCapabilities, localTaskCapabilities, type SandboxTaskCapabilities, vercelTaskCapabilities } from '../capabilities.ts'
import { unresolvedSandboxTaskCapabilities } from '../unresolved-capabilities.ts'
import { sandboxTaskErrorDiagnostics } from "../error-diagnostics.ts"
import type { SandboxTaskDefinitionName, SandboxTaskPayload, SandboxTaskRegistryDefinition, SandboxTaskResult } from './registry-types'

const namedRunQueues = new Map<string, Promise<void>>()

async function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await promise
  if (signal.aborted) {
    void promise.catch(() => {})
    throw signal.reason
  }
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

async function serializeNamedRun<TResult>(id: string | undefined, run: () => Promise<TResult>, signal?: AbortSignal): Promise<TResult> {
  if (!id) return await run()
  const previous = namedRunQueues.get(id) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  namedRunQueues.set(id, current)
  let started = false
  const releaseAfterPrevious = () => {
    release()
    if (namedRunQueues.get(id) === current)
      namedRunQueues.delete(id)
  }
  try {
    await awaitWithAbort(previous, signal)
    signal?.throwIfAborted()
    started = true
    return await run()
  }
  finally {
    if (started)
      releaseAfterPrevious()
    else
      void previous.then(releaseAfterPrevious, releaseAfterPrevious)
  }
}

async function openTaskSession(target: Sandbox, id: string | undefined, reused: boolean, signal?: AbortSignal) {
  if (!reused || !signal)
    return await target.open({ id, ...(reused ? { resume: true } : {}), ...(signal ? { signal } : {}) })

  signal.throwIfAborted()
  const opening = new AbortController()
  const forwardAbort = () => opening.abort(signal.reason)
  signal.addEventListener('abort', forwardAbort, { once: true })
  try {
    return await target.open({ id, resume: true, signal: opening.signal })
  }
  finally {
    signal.removeEventListener('abort', forwardAbort)
  }
}

function canRerunCloudflareTask(error: unknown, commandMayHaveRun: boolean) {
  if (commandMayHaveRun)
    return false
  if (isSandboxTaskError(error) && error.cause instanceof AggregateError)
    error = error.cause.errors[0]
  if (error instanceof AggregateError)
    error = error.errors[0]
  const metadata = readSandboxTaskErrorMetadata(error)

  const provider = metadata?.provider
  if (provider && provider !== 'cloudflare')
    return false
  if (metadata?.code === 'SANDBOX_TASK_TIMEOUT' || metadata?.code === 'SANDBOX_TASK_PREPARATION_TIMEOUT' || metadata?.code === 'SANDBOX_TASK_HANDLER_ERROR')
    return false

  const failure = readCloudflareFailure(error)
  if (failure.containerFailure)
    return false
  if (failure.timedOut)
    return true
  return canRetryCloudflareRequest(failure, true)
}

interface SandboxTaskRunner {
  readonly capabilities: SandboxTaskCapabilities
  check: (options?: { signal?: AbortSignal }) => Promise<void>
  readonly executionAuthority: ExecutionAuthority
  name: string
  provider: SandboxTaskExecutionProvider
  run: (payload?: unknown, options?: SandboxTaskExecutionOptions) => Promise<unknown>
  snapshot: (options?: SandboxTaskSnapshotOptions) => Promise<SandboxSnapshot>
}

/** The options of `useSandboxTask(name).snapshot()`. */
export interface SandboxTaskSnapshotOptions {
  /** Delete the snapshot after this time, such as `"7d"`. */
  expiration?: Duration
  signal?: AbortSignal
}

async function loadSandboxTaskDefinition(name: string): Promise<SandboxTaskRegistryEntry | undefined> {
  const registry: SandboxTaskRuntimeRegistry = getSandboxTaskRuntimeRegistry() ?? {}
  const entry = Object.hasOwn(registry, name) ? registry[name] : undefined
  if (!entry)
    return undefined
  return typeof entry === 'function' ? (await entry()).default : entry
}

function hasValidSandboxTaskBundle(definition: SandboxTaskRegistryEntry) {
  return !!definition.bundle
    && typeof definition.bundle === 'object'
    && typeof definition.bundle.entry === 'string'
    && definition.bundle.entry.length > 0
    && !!definition.bundle.modules
    && typeof definition.bundle.modules === 'object'
    && (Object.hasOwn(definition.bundle.modules, definition.bundle.entry)
      || (!!definition.bundle.project?.files
        && typeof definition.bundle.project.files === 'object'
        && Object.hasOwn(definition.bundle.project.files, definition.bundle.entry)))
}

type ResolvedSandboxTaskEntry = Omit<SandboxTaskRegistryEntry, 'options'> & { options: ResolvedSandboxTaskOptions }

async function resolveSandboxTaskProvider(
  sandboxTaskConfig: false | SandboxTaskConfig | undefined,
  definition: ResolvedSandboxTaskEntry,
): Promise<ResolvedTaskSandbox> {
  const local = getSandboxTaskRuntimeLocalProvider()
  if (local && !(sandboxTaskConfig && sandboxTaskConfig.remote))
    return await local(sandboxTaskConfig)
  const config = getSandboxTaskFeatureDriver(sandboxTaskConfig)
  const provider = resolveRuntimeProvider(config)

  return await resolveTaskSandbox(
    provider,
    withSandboxTaskProvider(provider, config),
    definition.options,
  )
}

async function createSandboxTaskRunner(
  name: string,
  definition: ResolvedSandboxTaskEntry,
  provider: ResolvedTaskSandbox,
): Promise<SandboxTaskRunner> {
  const packageManager = definition.bundle.project?.install.command
  const requirements = ['node', ...(packageManager ? [packageManager] : [])]
  const sandbox = await provider.resolveSandbox(requirements)

  return {
    capabilities: provider.capabilities,
    async check(options = {}) {
      options.signal?.throwIfAborted()
      await provider.check?.(options.signal)
    },
    executionAuthority: sandbox.plan.executionAuthority,
    name,
    provider: provider.provider,
    async run(payload?: unknown, options: SandboxTaskExecutionOptions = {}): Promise<unknown> {
      const sandboxId = options.sandboxId || provider.sandboxId
      if (sandboxId && !provider.capabilities.reuse)
        throw unsupportedOperation('SANDBOX', provider.capabilities, 'reuse')
      if (options.snapshot !== undefined && !provider.capabilities.warmStart)
        throw unsupportedOperation('SANDBOX', provider.capabilities, 'warmStart')
      if (sandboxId && options.snapshot !== undefined)
        throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_RUN_OPTIONS_VALIDATION()
      const reused = Boolean(sandboxId)
      const openId = provider.provider === 'cloudflare'
        ? createCloudflareExecutionSandboxId(name, sandboxId)
        : sandboxId
      const target = options.snapshot === undefined ? sandbox : await provider.resolveSandbox(requirements, options.snapshot)
      const attempts = provider.provider === 'cloudflare'
        ? cloudflareRetryDelays.length + 1
        : 1

      options.signal?.throwIfAborted()
      const run = serializeNamedRun(reused ? openId : undefined, async () => {
        for (let attempt = 0; attempt < attempts; attempt++) {
          let taskSandbox: TaskSandbox | undefined
          let commandMayHaveRun = false
          let runError: Error | undefined
          let executionSettled: Promise<void> | undefined
          try {
            const session = await openTaskSession(target, openId, reused, options.signal)
            taskSandbox = createTaskSandbox(session, provider.provider, reused)
            const lifecycle = {
              onExecution(execution: Promise<unknown>) {
                executionSettled = execution.then(() => undefined, () => undefined)
              },
              onCommandStart() {
                commandMayHaveRun = true
              },
              onOutput: options.onOutput,
            }
            return options.signal
              ? await executeSandboxTaskDefinition(taskSandbox, name, definition.options, definition.bundle, payload, options.context, lifecycle, options.signal)
              : await executeSandboxTaskDefinition(taskSandbox, name, definition.options, definition.bundle, payload, options.context, lifecycle)
          }
          catch (error) {
            if (options.signal?.aborted)
              throw options.signal.reason ?? error
            const sandboxTaskError = toSandboxTaskError(error)
            runError = sandboxTaskError
            const shouldRetry = provider.provider === 'cloudflare'
              && attempt < cloudflareRetryDelays.length
              && canRerunCloudflareTask(error, commandMayHaveRun)

            if (!shouldRetry)
              throw sandboxTaskError

            if (options.signal)
              await sleep(cloudflareRetryDelays[attempt], options.signal)
            else
              await sleep(cloudflareRetryDelays[attempt])
          }
          finally {
            await executionSettled
            try {
              await taskSandbox?.close()
            }
            catch (cleanupError) {
              if (options.signal?.aborted)
                throw options.signal.reason ?? cleanupError
              if (runError)
                throw combineSandboxTaskErrors(runError, cleanupError)
              throw toSandboxTaskError(cleanupError)
            }
          }
        }

        throw sandboxTaskError('Cloudflare sandbox retries exhausted.', {
          code: 'SANDBOX_TASK_RUNTIME_ERROR',
          provider: provider.provider,
        })
      }, options.signal)
      return await awaitWithAbort(run, options.signal)
    },
    async snapshot(options: SandboxTaskSnapshotOptions = {}): Promise<SandboxSnapshot> {
      if (!provider.capabilities.warmStart)
        throw unsupportedOperation('SANDBOX', provider.capabilities, 'warmStart')
      const expiration = options.expiration === undefined ? {} : { expiration: parseDuration(options.expiration, 'expiration') }
      const session = await sandbox.open(options.signal ? { signal: options.signal } : {})
      try {
        if (!session.snapshot)
          throw unsupportedOperation('SANDBOX', provider.capabilities, 'warmStart', `The ${provider.provider} session cannot save its files.`)
        const taskSandbox = createTaskSandbox(session, provider.provider, false)
        if (definition.bundle.project)
          await prepareSandboxTaskDefinition(taskSandbox, definition.bundle, `${taskSandbox.tempDir}/vitehub-sandbox-task`, { signal: options.signal, outsideRunTimeout: work => work() })
        return { id: await session.snapshot(expiration) }
      }
      catch (error) {
        try {
          await session.close()
        }
        catch (cleanupError) {
          throw combineSandboxTaskErrors(toSandboxTaskError(error), cleanupError)
        }
        throw error
      }
    },
  }
}

async function resolveSandboxTaskRunner(name: string): Promise<SandboxTaskRunner> {
  if (!name)
    throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0052({ message: '[vitehub] Sandbox name is required. An explicit name is required.' })
  const config = getSandboxTaskRuntimeConfig()
  const definition = await loadSandboxTaskDefinition(name)
  if (!definition)
    throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0053({ message: getSandboxTaskRuntimeRegistry()
      ? `[vitehub] Unknown Sandbox Task "${name}".`
      : `[vitehub] Unknown Sandbox Task "${name}". Sandbox Tasks are not enabled in this build. Set \`sandbox: { tasks: true }\` on a preset that supports Sandbox.` })
  if (!hasValidSandboxTaskBundle(definition))
    throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0054({ message: `[vitehub] Sandbox "${name}" is invalid.` })

  const resolved = resolveSandboxTaskDefinitionOptions(definition.options ?? {})
  const runDefinition = {
    ...definition,
    options: { ...resolved, timeout: resolved.timeout ?? DEFAULT_SANDBOX_TASK_TIMEOUT_MS },
  }
  const provider = await resolveSandboxTaskProvider(config, runDefinition)
  return await createSandboxTaskRunner(name, runDefinition, provider)
}

function isOperationUnsupported(error: unknown): error is SandboxTaskError {
  return error instanceof Diagnostic && error.code === 'SANDBOX_OPERATION_UNSUPPORTED' && typeof Reflect.get(error, 'status') === 'number'
}

async function settle<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<[error: SandboxTaskError, data: undefined] | [error: undefined, data: T]> {
  try {
    signal?.throwIfAborted()
    return [undefined, await run()]
  }
  catch (error) {
    if (signal?.aborted)
      throw signal.reason ?? error
    if (runtimeErrorDiagnostics.RUNTIME_DURATION_INVALID.is(error))
      return [Object.assign(toResultError(error), { status: 400 }), undefined]
    if (isOperationUnsupported(error))
      return [error, undefined]
    return [toSandboxTaskResultError(toSandboxTaskError(error)), undefined]
  }
}

const driverCapabilities = new Map<SandboxTaskExecutionProvider, SandboxTaskCapabilities>([
  ['cloudflare', cloudflareTaskCapabilities],
  ['container', containerTaskCapabilities],
  ['local', localTaskCapabilities],
  ['vercel', vercelTaskCapabilities],
])

function resolveSandboxTaskCapabilities(): SandboxTaskCapabilities {
  const config = getSandboxTaskRuntimeConfig()
  if (getSandboxTaskRuntimeLocalProvider() && !(config && config.remote))
    return config && config.unsafeHostProcess ? localTaskCapabilities : containerTaskCapabilities
  try {
    return driverCapabilities.get(resolveRuntimeProvider(getSandboxTaskFeatureDriver(config))) ?? unresolvedSandboxTaskCapabilities
  }
  catch {
    return unresolvedSandboxTaskCapabilities
  }
}

/** The handle of a named Sandbox Task. Each method resolves the Task again, so a reloaded Definition takes effect. */
export interface SandboxTask<TPayload = unknown, TResult = unknown> {
  readonly name: string
  /** What the driver of this build can do. It is all `false`, with a reason, when the driver is not known yet. It never throws. */
  readonly capabilities: SandboxTaskCapabilities
  /** Runs the Task with `payload`. A failure returns the real code, such as `SANDBOX_TASK_TIMEOUT`, as `error.code`. */
  run: (...args: SandboxTaskRunArguments<TPayload>) => Promise<SandboxTaskRunResult<TResult>>
  /** Checks that the driver can run the Task, without a run. `data` names the driver, its capabilities, and the isolation it gives. */
  check: (options?: { signal?: AbortSignal }) => Promise<SandboxTaskCheckResult>
  /**
   * Opens a new Sandbox, installs the packages of the Task, and saves it as a snapshot. Pass the `id` to
   * `run(payload, { snapshot: id })` to start there, so the install does not run again. Needs `capabilities.warmStart`.
   */
  snapshot: (options?: SandboxTaskSnapshotOptions) => Promise<SandboxTaskSnapshotResult>
}

/**
 * The Sandbox Task named `name`. Each method returns `[error, data]`.
 *
 * ```ts
 * const [error, notes] = await useSandboxTask("release-notes").run({ tag: "v1.0.0" })
 * if (error?.code === "SANDBOX_TASK_TIMEOUT") return new Response("Try again", { status: 503 })
 * ```
 */
export function useSandboxTask<const TName extends string>(name: TName): SandboxTask<
  TName extends SandboxTaskDefinitionName ? SandboxTaskPayload<SandboxTaskRegistryDefinition<TName>> : unknown,
  TName extends SandboxTaskDefinitionName ? SandboxTaskResult<SandboxTaskRegistryDefinition<TName>> : unknown
>
export function useSandboxTask(name: string): SandboxTask {
  return Object.freeze({
    name,
    get capabilities() {
      return resolveSandboxTaskCapabilities()
    },
    async run(payload?: unknown, options: SandboxTaskExecutionOptions = {}): Promise<SandboxTaskRunResult<unknown>> {
      return await settle(options.signal, async () => await (await resolveSandboxTaskRunner(name)).run(payload, options))
    },
    async check(options: { signal?: AbortSignal } = {}): Promise<SandboxTaskCheckResult> {
      return await settle(options.signal, async () => {
        const runner = await resolveSandboxTaskRunner(name)
        await runner.check(options)
        return { driver: runner.provider, capabilities: runner.capabilities, executionAuthority: runner.executionAuthority }
      })
    },
    async snapshot(options: SandboxTaskSnapshotOptions = {}): Promise<SandboxTaskSnapshotResult> {
      return await settle(options.signal, async () => await (await resolveSandboxTaskRunner(name)).snapshot(options))
    },
  })
}

export type SandboxTaskCheckResult = [error: SandboxTaskError, data: undefined] | [error: undefined, data: { driver: SandboxTaskExecutionProvider, capabilities: SandboxTaskCapabilities, executionAuthority: ExecutionAuthority }]

/** What `useSandboxTask(name).snapshot()` returns: `[error, { id }]`. */
export type SandboxTaskSnapshotResult = [error: SandboxTaskError, data: undefined] | [error: undefined, data: SandboxSnapshot]

export {
  detectSandbox,
  isSandboxAvailable,
  resolveRuntimeProvider,
}
