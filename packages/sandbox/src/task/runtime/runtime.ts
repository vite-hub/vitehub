import { canRetryCloudflareRequest, cloudflareRetryDelays, readCloudflareFailure } from '../../internal/cloudflare-failure.ts'
import { sleep } from '../internal/shared/utils'
import { isSandboxTaskError, sandboxTaskError } from '../sandbox-task/errors'
import { executeSandboxTaskDefinition } from './execute'
import { combineSandboxTaskErrors, readSandboxTaskErrorMetadata, toSandboxTaskError } from './error-normalization'
import { createTaskSandbox, type SandboxTaskExecutionProvider, type TaskSandbox } from './task-sandbox'
import type { ResolvedTaskSandbox } from './provider-loader'
import {
  assertSandboxTaskDefinitionOptions,
  createCloudflareExecutionSandboxId,
  DEFAULT_SANDBOX_TASK_TIMEOUT_MS,
  detectSandbox,
  isSandboxAvailable,
  resolveRuntimeProvider,
  resolveTaskSandbox,
  withSandboxTaskProvider,
} from './provider-resolution'
import { runFailed } from './result'
import { getSandboxTaskRuntimeConfig, getSandboxTaskRuntimeLocalProvider, getSandboxTaskRuntimeRegistry, type SandboxTaskRegistryEntry, type SandboxTaskRuntimeRegistry } from './state'

import type {
  AgentSandboxTaskConfig,
  SandboxTaskExecutionOptions,
  SandboxTaskRunArguments,
  SandboxTaskRunResult,
} from '../module-types'
import { getSandboxTaskFeatureDriver } from '../module-types'
import type { ExecutionAuthority } from '@vite-hub/runtime'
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

export interface SandboxTaskRunner {
  check: (options?: { signal?: AbortSignal }) => Promise<void>
  readonly executionAuthority: ExecutionAuthority
  name: string
  provider: SandboxTaskExecutionProvider
  run: <TPayload = unknown, TResult = unknown>(
    ...args: SandboxTaskRunArguments<TPayload>
  ) => Promise<TResult>
}

type ResolvedSandboxTaskRunner<TPayload, TResult> = Omit<SandboxTaskRunner, 'run'> & {
  run: (...args: SandboxTaskRunArguments<TPayload>) => Promise<TResult>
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

async function resolveSandboxTaskProvider(
  sandboxTaskConfig: false | AgentSandboxTaskConfig | undefined,
  definition: SandboxTaskRegistryEntry,
): Promise<ResolvedTaskSandbox> {
  assertSandboxTaskDefinitionOptions(definition.options ?? {})
  const local = getSandboxTaskRuntimeLocalProvider()
  if (local && !(sandboxTaskConfig && sandboxTaskConfig.remote))
    return await local(sandboxTaskConfig)
  const config = getSandboxTaskFeatureDriver(sandboxTaskConfig)
  const provider = resolveRuntimeProvider(config)

  return await resolveTaskSandbox(
    provider,
    withSandboxTaskProvider(provider, config),
    definition.options ?? {},
  )
}

async function createSandboxTaskRunner(
  name: string,
  definition: SandboxTaskRegistryEntry,
  provider: ResolvedTaskSandbox,
): Promise<SandboxTaskRunner> {
  const packageManager = definition.bundle.project?.install.command
  const sandbox = await provider.resolveSandbox(['node', ...(packageManager ? [packageManager] : [])])

  return {
    async check(options = {}) {
      options.signal?.throwIfAborted()
      await provider.check?.(options.signal)
    },
    executionAuthority: sandbox.plan.executionAuthority,
    name,
    provider: provider.provider,
    async run<TPayload = unknown, TResult = unknown>(payload?: TPayload, options: SandboxTaskExecutionOptions = {}): Promise<TResult> {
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
            const result = options.signal
              ? await executeSandboxTaskDefinition<TPayload>(taskSandbox, name, definition.options, definition.bundle, payload, options.context, lifecycle, options.signal)
              : await executeSandboxTaskDefinition<TPayload>(taskSandbox, name, definition.options, definition.bundle, payload, options.context, lifecycle)
            // SAFETY: The generated registry binds this runtime Definition to its public result contract.
            return result as TResult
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

export function resolveSandboxTaskRunner<const TName extends SandboxTaskDefinitionName>(name: TName): Promise<ResolvedSandboxTaskRunner<
  SandboxTaskPayload<SandboxTaskRegistryDefinition<TName>>,
  SandboxTaskResult<SandboxTaskRegistryDefinition<TName>>
>>
export function resolveSandboxTaskRunner<TPayload = unknown, TResult = unknown>(name?: string): Promise<ResolvedSandboxTaskRunner<TPayload, TResult>>
export async function resolveSandboxTaskRunner(name?: string) {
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
  assertSandboxTaskDefinitionOptions(definition.options ?? {})

  const runDefinition = {
    ...definition,
    options: { ...definition.options, timeout: definition.options?.timeout ?? DEFAULT_SANDBOX_TASK_TIMEOUT_MS },
  }
  const provider = await resolveSandboxTaskProvider(config, runDefinition)
  return await createSandboxTaskRunner(name, runDefinition, provider)
}

export async function runSandboxTaskRuntime<TPayload = unknown, TResult = unknown>(
  name?: string,
  payload?: TPayload,
  options?: SandboxTaskExecutionOptions,
): Promise<SandboxTaskRunResult<TResult>> {
  try {
    options?.signal?.throwIfAborted()
    const sandbox = await resolveSandboxTaskRunner<TPayload | undefined, TResult>(name)
    return [undefined, await sandbox.run(payload, options)]
  }
  catch (error) {
    if (options?.signal?.aborted)
      throw options.signal.reason ?? error
    return [runFailed(name ?? '', toSandboxTaskError(error)), undefined]
  }
}

export async function checkSandboxTaskRuntime(
  name?: string,
  options?: { signal?: AbortSignal },
): Promise<SandboxTaskCheckResult> {
  try {
    options?.signal?.throwIfAborted()
    const sandbox = await resolveSandboxTaskRunner(name)
    await sandbox.check(options)
    return [undefined, { provider: sandbox.provider }]
  }
  catch (error) {
    if (options?.signal?.aborted)
      throw options.signal.reason ?? error
    return [toSandboxTaskError(error), undefined]
  }
}

export type SandboxTaskCheckResult = [error: ReturnType<typeof toSandboxTaskError>, data: undefined] | [error: undefined, data: { provider: SandboxTaskExecutionProvider }]

export {
  detectSandbox,
  isSandboxAvailable,
  resolveRuntimeProvider,
}
