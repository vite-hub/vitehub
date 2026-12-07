import { canRetryCloudflareRequest, cloudflareRetryDelays, readCloudflareFailure } from '../../internal/cloudflare-failure.ts'
import { sleep } from '../internal/shared/utils'
import { isSandboxTaskError, sandboxTaskError } from '../sandbox-task/errors'
import { executeSandboxTaskDefinition } from './execute'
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
  AgentSandboxTaskConfig,
  ResolvedSandboxTaskOptions,
  SandboxTaskError,
  SandboxTaskExecutionOptions,
  SandboxTaskRunArguments,
  SandboxTaskRunResult,
} from '../module-types'
import { getSandboxTaskFeatureDriver } from '../module-types'
import { toResultError, type ExecutionAuthority } from '@vite-hub/runtime'
import { runtimeErrorDiagnostics } from '@vite-hub/runtime/internal/error-diagnostics'
import type { SandboxCapabilities } from '../../capabilities.ts'
import { sandboxTaskErrorDiagnostics } from "../error-diagnostics.ts"
import type { SandboxTaskDefinitionName, SandboxTaskPayload, SandboxTaskRegistryDefinition, SandboxTaskResult } from './registry-types'

const cloudflareRunQueues = new Map<string, Promise<void>>()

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

async function serializeCloudflareRun<TResult>(id: string | undefined, run: () => Promise<TResult>, signal?: AbortSignal): Promise<TResult> {
  if (!id) return await run()
  const previous = cloudflareRunQueues.get(id) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  cloudflareRunQueues.set(id, current)
  let started = false
  const releaseAfterPrevious = () => {
    release()
    if (cloudflareRunQueues.get(id) === current)
      cloudflareRunQueues.delete(id)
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
  readonly capabilities: SandboxCapabilities
  check: (options?: { signal?: AbortSignal }) => Promise<void>
  readonly executionAuthority: ExecutionAuthority
  name: string
  provider: SandboxTaskExecutionProvider
  run: (payload?: unknown, options?: SandboxTaskExecutionOptions) => Promise<unknown>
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
  sandboxTaskConfig: false | AgentSandboxTaskConfig | undefined,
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
  const sandbox = await provider.resolveSandbox(['node', ...(packageManager ? [packageManager] : [])])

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
      const namedSandboxId = options.sandboxId || provider.sandboxId
      const cloudflareSandboxId = provider.provider === 'cloudflare'
        ? createCloudflareExecutionSandboxId(name, namedSandboxId)
        : undefined
      const closesAfterRun = provider.provider !== 'cloudflare' || !namedSandboxId
      const attempts = provider.provider === 'cloudflare'
        ? cloudflareRetryDelays.length + 1
        : 1

      options.signal?.throwIfAborted()
      const run = serializeCloudflareRun(cloudflareSandboxId, async () => {
        for (let attempt = 0; attempt < attempts; attempt++) {
          let taskSandbox: TaskSandbox | undefined
          let commandMayHaveRun = false
          let runError: Error | undefined
          let executionSettled: Promise<void> | undefined
          try {
            const session = options.signal
              ? await sandbox.open({ id: cloudflareSandboxId, signal: options.signal })
              : await sandbox.open({ id: cloudflareSandboxId })
            taskSandbox = createTaskSandbox(session, provider.provider, closesAfterRun)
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
            if (closesAfterRun) {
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
        }

        throw sandboxTaskError('Cloudflare sandbox retries exhausted.', {
          code: 'SANDBOX_TASK_RUNTIME_ERROR',
          provider: provider.provider,
        })
      }, options.signal)
      return await awaitWithAbort(run, options.signal)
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
      : `[vitehub] Unknown Sandbox Task "${name}". Sandbox Tasks are not enabled in this build. Set \`sandboxTask: true\` on a preset that supports Sandbox.` })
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
    return [toSandboxTaskResultError(toSandboxTaskError(error)), undefined]
  }
}

/** The handle of a named Sandbox Task. Each method resolves the Task again, so a reloaded Definition takes effect. */
export interface SandboxTask<TPayload = unknown, TResult = unknown> {
  readonly name: string
  /** Runs the Task with `payload`. A failure returns the real code, such as `SANDBOX_TASK_TIMEOUT`, as `error.code`. */
  run: (...args: SandboxTaskRunArguments<TPayload>) => Promise<SandboxTaskRunResult<TResult>>
  /** Checks that the driver can run the Task, without a run. `data` names the driver, its capabilities, and the isolation it gives. */
  check: (options?: { signal?: AbortSignal }) => Promise<SandboxTaskCheckResult>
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
    async run(payload?: unknown, options: SandboxTaskExecutionOptions = {}): Promise<SandboxTaskRunResult<unknown>> {
      return await settle(options.signal, async () => await (await resolveSandboxTaskRunner(name)).run(payload, options))
    },
    async check(options: { signal?: AbortSignal } = {}): Promise<SandboxTaskCheckResult> {
      return await settle(options.signal, async () => {
        const runner = await resolveSandboxTaskRunner(name)
        await runner.check(options)
        return { provider: runner.provider, capabilities: runner.capabilities, executionAuthority: runner.executionAuthority }
      })
    },
  })
}

export type SandboxTaskCheckResult = [error: SandboxTaskError, data: undefined] | [error: undefined, data: { provider: SandboxTaskExecutionProvider, capabilities: SandboxCapabilities, executionAuthority: ExecutionAuthority }]

export {
  detectSandbox,
  isSandboxAvailable,
  resolveRuntimeProvider,
}
