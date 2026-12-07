import type { SandboxNetworkPolicy } from '../internal/network-policy.ts'
import type { VercelSandboxNetworkPolicy, VercelSandboxSource } from '../vercel.ts'
import type { SandboxTaskProject } from './project'
import type { ResultError, ViteHubErrorDetails } from '@vite-hub/runtime'
import type { Duration } from '@vite-hub/runtime/duration'
import type { SandboxTaskSizeOptions } from './size'

export type { SandboxTaskSizeOptions } from './size'

export type SandboxTaskDriver = 'cloudflare' | 'container' | 'vercel'

export interface CloudflareSandboxTaskOptions {
  sleepAfter?: Duration
  keepAlive?: boolean
  normalizeId?: boolean
}

export interface SandboxTaskDevOptions {
  /**
   * `vite dev` runs each Sandbox Task in a local Docker container, with no provider account.
   * Set `true` to use the host's Sandbox in `vite dev` too.
   */
  remote?: boolean
  /**
   * Run Sandbox Tasks in `vite dev` as Node processes on this machine, with no isolation, instead of in a Docker container.
   * Use it only for trusted code when Docker is not available. It has no effect outside `vite dev`.
   */
  unsafeHostProcess?: boolean
}

export interface ContainerSandboxTaskDriverOptions extends SandboxTaskSizeOptions, SandboxTaskDevOptions {
  driver: 'container'
  /** The image of the Sandbox container. It must have `sh` and `node`. Defaults to `node:24-bookworm`. */
  image?: string
  /** `"allow-all"` (default), `"deny-all"`, or `{ allow: hostnames }`. A limit other than `"allow-all"` needs rootful Docker Engine on Linux. */
  networkPolicy?: SandboxNetworkPolicy
  /** The Docker CLI command. Defaults to `docker`. Set `DOCKER_HOST` to use a remote daemon. */
  docker?: string
}

export interface VercelSandboxTaskDriverOptions extends SandboxTaskSizeOptions, SandboxTaskDevOptions {
  driver: 'vercel'
  runtime?: string
  ports?: number[]
  source?: VercelSandboxSource
  /** `"allow-all"` (default), `"deny-all"`, or `{ allow: hostnames }`. Vercel also takes `subnets`. */
  networkPolicy?: VercelSandboxNetworkPolicy
  token?: string
  teamId?: string
  projectId?: string
}

export interface CloudflareSandboxTaskDefinitionDriverOptions extends SandboxTaskSizeOptions, SandboxTaskDevOptions {
  driver: 'cloudflare'
  /** Maximum number of Containers that run at once. Defaults to 12. */
  maxInstances?: number
  binding?: string
  className?: string
  migrationTag?: string
  name?: string
  sandboxId?: string
  sleepAfter?: CloudflareSandboxTaskOptions['sleepAfter']
  keepAlive?: CloudflareSandboxTaskOptions['keepAlive']
  normalizeId?: CloudflareSandboxTaskOptions['normalizeId']
  /** `"allow-all"` (default), `"deny-all"`, or `{ allow: hostnames }`. Applies when the Container starts. */
  networkPolicy?: SandboxNetworkPolicy
}

export type SandboxTaskDefinitionDriverOptions
  = VercelSandboxTaskDriverOptions
    | CloudflareSandboxTaskDefinitionDriverOptions
    | ContainerSandboxTaskDriverOptions

export type SandboxTaskConfig =
  | SandboxTaskDefinitionDriverOptions
  | ({ driver?: undefined, name?: string } & SandboxTaskSizeOptions & SandboxTaskDevOptions)

export interface SandboxTaskDefinitionBundle {
  entry: string
  execution?: 'definition' | 'module'
  modules: Record<string, string>
  project?: SandboxTaskProject
}

export interface SandboxTaskExecutionOptions {
  /** Passed to `run`; defaults to an empty object. */
  context?: Record<string, unknown>
  /** Abort this invocation and propagate the caller's abort reason. */
  signal?: AbortSignal
  /**
   * Run in the Sandbox with this id, and keep it after the run, so the next run with the same id finds its files and
   * its installed packages. Needs `capabilities.reuse`.
   */
  sandboxId?: string
  /** Start a new Sandbox from the id that `snapshot()` returned, so the package install does not run again. Needs `capabilities.warmStart` and cannot be combined with `sandboxId`. */
  snapshot?: string
  onOutput?: (line: SandboxTaskOutputLine) => unknown
}

export interface SandboxTaskOutputLine {
  stream: 'stdout' | 'stderr'
  text: string
}

export type SandboxTaskRunArguments<TPayload> = undefined extends TPayload
  ? [payload?: TPayload, options?: SandboxTaskExecutionOptions]
  : [payload: TPayload, options?: SandboxTaskExecutionOptions]

/** The `run` function of a Sandbox Task. The runtime calls it with the payload of the run and the run context. */
export type SandboxTaskDefinitionHandler<TPayload = unknown, TResult = unknown> = (
  payload: TPayload,
  context: Record<string, unknown>,
) => TResult | Promise<TResult>

type SandboxTaskDefinitionPayload<THandler extends (...args: any[]) => any>
  = Parameters<THandler> extends [infer TPayload, ...unknown[]] ? TPayload : unknown

type SandboxTaskDefinitionResult<THandler extends (...args: any[]) => any>
  = Awaited<ReturnType<THandler>>

/** The limits on the values that cross the Sandbox boundary. Each limit is a whole number from 1 to 1073741824. */
export interface SandboxTaskTransferOptions {
  /** The largest payload and context JSON, in UTF-8 bytes. Default: 4194304 (4 MiB). */
  maxInputBytes?: number
  /** The largest result JSON, in UTF-8 bytes. Default: 4194304 (4 MiB). */
  maxOutputBytes?: number
  /** The deepest nesting of arrays and objects in one direction. Default: 32. */
  maxDepth?: number
  /** The largest number of `Blob`, `Uint8Array`, and `Buffer` values in one direction. Default: 64. */
  maxSidecars?: number
  /** The largest total size of the binary values in one direction, in bytes. Default: 67108864 (64 MiB). */
  maxSidecarBytes?: number
}

export interface SandboxTaskDefinitionOptions {
  /** The longest one attempt can run, such as `"30s"` or `"5m"`. A bare number is refused. Default: `"5m"`. */
  timeout?: Duration
  env?: Record<string, string>
  /** The limits on the payload, the context, and the result of a run. */
  transfer?: SandboxTaskTransferOptions
}

/** The options of a Definition after the runtime reads `timeout` as milliseconds. */
export interface ResolvedSandboxTaskOptions extends Omit<SandboxTaskDefinitionOptions, 'timeout'> {
  timeout?: number
}

export type SandboxTaskProjectOptions = Pick<SandboxTaskDefinitionOptions, 'timeout' | 'transfer'>

export interface SandboxTaskDefinitionInput<TPayload = unknown, TResult = unknown>
  extends SandboxTaskDefinitionOptions {
  /** Force project packaging on or off. Omit to detect project use automatically. */
  project?: boolean
  run: SandboxTaskDefinitionHandler<TPayload, TResult>
}

export interface SandboxTaskDefinition<TPayload = unknown, TResult = unknown> {
  run: SandboxTaskDefinitionHandler<TPayload, TResult>
  options?: SandboxTaskDefinitionOptions
}

export type SandboxTaskDefinitionFromHandler<THandler extends (...args: any[]) => any>
  = SandboxTaskDefinition<SandboxTaskDefinitionPayload<THandler>, SandboxTaskDefinitionResult<THandler>> & {
    run: THandler
  }

/** A Sandbox Task code, such as `SANDBOX_TASK_TIMEOUT`, `SANDBOX_TASK_HANDLER_ERROR`, or `SANDBOX_TASK_TRANSFER_LIMIT`. A `timeout` that is not a Duration returns `RUNTIME_DURATION_INVALID`. A run option that the driver cannot do returns `SANDBOX_OPERATION_UNSUPPORTED`. */
export type SandboxTaskErrorCode = `SANDBOX_TASK_${string}` | 'RUNTIME_DURATION_INVALID' | 'SANDBOX_OPERATION_UNSUPPORTED'

/** A failed Sandbox Task call. `code` is the real code of the failure, and `status` is the HTTP status of `toResponse(error)`. */
export type SandboxTaskError = ResultError<SandboxTaskErrorCode> & { readonly status: number, readonly details?: ViteHubErrorDetails }

/** What `useSandboxTask(name).run()` returns: `[error, data]`. `data` is the decoded `run` result. */
export type SandboxTaskRunResult<TResult = unknown> =
  | [error: SandboxTaskError, data: undefined]
  | [error: undefined, data: TResult]

export function getSandboxTaskFeatureDriver(config?: SandboxTaskConfig | false): SandboxTaskDefinitionDriverOptions | undefined {
  if (!config || typeof config !== 'object' || typeof config.driver !== 'string')
    return undefined

  return config as SandboxTaskDefinitionDriverOptions
}
