import { readCloudflareFailure } from '../../internal/cloudflare-failure.ts'
import { sleep } from '../internal/shared/utils'
import { sandboxTaskError } from '../sandbox-task/errors'
import { assertSandboxTaskTransferBytes, isSandboxTaskTransferLimitError } from './binary-sidecars'
import { readSandboxTaskErrorMetadata } from './error-normalization'
import { EXEC_DIAGNOSTIC_PREFIX, EXEC_STDIO_OUTPUT_MARKER, MAX_EXEC_DIAGNOSTIC_BYTES } from './entry-script.injected'

import type { TaskSandbox } from './task-sandbox'

const MIN_EXEC_OUTPUT_RECOVERY_TIMEOUT_MS = 20_000
const DEFAULT_EXEC_OUTPUT_RECOVERY_TIMEOUT_MS = 60_000
const MAX_EXEC_OUTPUT_RECOVERY_TIMEOUT_MS = 120_000
const EXEC_OUTPUT_RECOVERY_POLL_MS = 1_000
const EXEC_OUTPUT_PREVIEW_LENGTH = 500
const HANDLER_DIAGNOSTIC_LENGTH = 16_384

type ExecutionMeta = { stdout?: string, stderr?: string, code?: number | null, meta?: Record<string, unknown> }

function assertOutputBytes(output: string, maxOutputBytes: number | undefined) {
  if (output.startsWith(EXEC_DIAGNOSTIC_PREFIX) || EXEC_DIAGNOSTIC_PREFIX.startsWith(output)) {
    assertSandboxTaskTransferBytes(output, 'diagnostic', 'maxDiagnosticBytes', MAX_EXEC_DIAGNOSTIC_BYTES)
    if (tryParseSandboxTaskOutput(output)?.ok !== true)
      return
  }
  if (maxOutputBytes !== undefined)
    assertSandboxTaskTransferBytes(output, 'result', 'maxOutputBytes', maxOutputBytes)
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error)
    return error.message

  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown, stderr?: unknown, stdout?: unknown }

    if (typeof candidate.message === 'string' && candidate.message)
      return candidate.message
    if (typeof candidate.stderr === 'string' && candidate.stderr)
      return candidate.stderr
    if (typeof candidate.stdout === 'string' && candidate.stdout)
      return candidate.stdout
  }

  if (error === undefined)
    return undefined

  return String(error)
}

function mayHaveRunCloudflareExec(error: unknown) {
  const metadata = readSandboxTaskErrorMetadata(error)

  if (metadata?.provider && metadata.provider !== 'cloudflare')
    return false

  if (metadata?.code === 'SANDBOX_TASK_TIMEOUT')
    return true

  if (metadata?.code !== 'SANDBOX_R0088')
    return false
  const failure = readCloudflareFailure(error)
  return !failure.overloaded && !failure.coldStart
}

export function createHandlerError(message: string, provider: string, details?: Record<string, unknown>) {
  const publicDetails: Record<string, string | number | boolean | null> = {}
  for (const [key, value] of Object.entries(details || {})) {
    if (typeof value === 'string') publicDetails[key] = value.slice(0, HANDLER_DIAGNOSTIC_LENGTH)
    else if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) publicDetails[key] = value
  }
  return sandboxTaskError(message.slice(0, HANDLER_DIAGNOSTIC_LENGTH) || 'Sandbox handler failed.', {
    code: 'SANDBOX_TASK_HANDLER_ERROR',
    provider,
    details: Object.keys(publicDetails).length ? publicDetails : undefined,
  })
}

export function createTimeoutError(provider: string, timeout: number) {
  return sandboxTaskError(`Sandbox Task Definition timed out after ${timeout}ms.`, {
    code: 'SANDBOX_TASK_TIMEOUT',
    provider,
    details: { timeout },
  })
}

export function tryParseSandboxTaskOutput<TResult>(outputRaw: string) {
  if (!outputRaw.trim())
    return null

  try {
    const output: unknown = JSON.parse(outputRaw)
    if (typeof output !== "object" || output === null || Array.isArray(output) || typeof Reflect.get(output, 'ok') !== "boolean")
      return null
    // SAFETY: The runtime checks above establish an object with a boolean `ok` field before this generic result cast.
    return output as {
      ok?: boolean
      result?: TResult
      error?: { code?: string, message?: string, name?: string, stack?: string, cause?: string }
    }
  }
  catch {
    return null
  }
}

function isCompleteSandboxTaskOutput(outputRaw: string) {
  if (!outputRaw.trim())
    return false

  try {
    JSON.parse(outputRaw)
    return true
  }
  catch {
    return false
  }
}

export function extractSandboxTaskOutputFromExecution(execution?: { stdout?: string, stderr?: string }) {
  const streams = [execution?.stdout, execution?.stderr].filter(Boolean) as string[]

  for (const stream of streams) {
    const markerOffset = stream.lastIndexOf(EXEC_STDIO_OUTPUT_MARKER)
    if (markerOffset < 0)
      continue

    const lineStart = stream.lastIndexOf('\n', markerOffset) + 1
    const lineEnd = stream.indexOf('\n', markerOffset)
    const markerIndex = stream.indexOf(EXEC_STDIO_OUTPUT_MARKER, lineStart)
    return stream.slice(markerIndex + EXEC_STDIO_OUTPUT_MARKER.length, lineEnd < 0 ? stream.length : lineEnd)
  }

  return null
}

function previewExecutionStream(stream?: string) {
  if (!stream)
    return undefined

  return stream.slice(0, EXEC_OUTPUT_PREVIEW_LENGTH)
}

function getExecutionDiagnostics(execution?: ExecutionMeta) {
  return {
    args: Array.isArray(execution?.meta?.args) ? execution?.meta?.args : undefined,
    command: typeof execution?.meta?.command === 'string' ? execution.meta.command : undefined,
    cwd: typeof execution?.meta?.cwd === 'string' ? execution.meta.cwd : undefined,
    exitCode: typeof execution?.code === 'undefined' ? undefined : execution.code,
    stderrPreview: previewExecutionStream(execution?.stderr),
    stdoutPreview: previewExecutionStream(execution?.stdout),
  }
}

function getErrorDiagnostics(error: unknown) {
  if (!error || typeof error !== 'object' || !('details' in error))
    return {}

  const details = (error as { details?: Record<string, unknown> }).details
  if (!details || typeof details !== 'object')
    return {}

  return {
    args: Array.isArray(details.args) ? details.args : undefined,
    command: typeof details.command === 'string' ? details.command : undefined,
    cwd: typeof details.cwd === 'string' ? details.cwd : undefined,
    exitCode: typeof details.exitCode === 'number' || details.exitCode === null ? details.exitCode : undefined,
    spawnErrorCode: typeof details.spawnErrorCode === 'string' ? details.spawnErrorCode : undefined,
    spawnErrorMessage: typeof details.spawnErrorMessage === 'string' ? details.spawnErrorMessage : undefined,
    stderrPreview: typeof details.stderrPreview === 'string' ? details.stderrPreview : undefined,
    stdoutPreview: typeof details.stdoutPreview === 'string' ? details.stdoutPreview : undefined,
  }
}

function resolveExecOutputRecoveryTimeout(timeout?: number) {
  if (!timeout || timeout <= 0)
    return DEFAULT_EXEC_OUTPUT_RECOVERY_TIMEOUT_MS

  return Math.min(
    MAX_EXEC_OUTPUT_RECOVERY_TIMEOUT_MS,
    Math.max(MIN_EXEC_OUTPUT_RECOVERY_TIMEOUT_MS, Math.floor(timeout * 0.1)),
  )
}

function createExecOutputFailure(
  sandbox: TaskSandbox,
  outputPath: string,
  error: unknown,
  recoveryTimeout: number,
  execution?: ExecutionMeta,
  details?: Record<string, unknown>,
) {
  return createHandlerError('Sandbox Task Definition execution failed before producing an output file.', sandbox.provider, {
    outputPath,
    cause: getErrorMessage(error),
    recoveryTimeout,
    ...details,
    ...getErrorDiagnostics(error),
    ...getExecutionDiagnostics(execution),
  })
}

async function waitForExecOutput(
  sandbox: TaskSandbox,
  outputPath: string,
  error: unknown,
  timeout: number | undefined,
  execution: ExecutionMeta | undefined,
  maxOutputBytes: number | undefined,
  signal?: AbortSignal,
) {
  const recoveryTimeout = resolveExecOutputRecoveryTimeout(timeout)
  const deadline = Date.now() + recoveryTimeout
  let lastError: unknown = error
  let lastOutput = ''

  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    try {
      const output = await sandbox.readFile(outputPath, { signal })
      assertOutputBytes(output, maxOutputBytes)
      lastOutput = output
      if (isCompleteSandboxTaskOutput(output))
        return output
    }
    catch (readError) {
      if (signal?.aborted)
        throw signal.reason
      if (isSandboxTaskTransferLimitError(readError))
        throw readError
      lastError = readError
    }

    const remaining = deadline - Date.now()
    if (remaining > 0)
      await sleep(Math.min(EXEC_OUTPUT_RECOVERY_POLL_MS, remaining), signal)
  }

  signal?.throwIfAborted()
  throw createExecOutputFailure(sandbox, outputPath, error, recoveryTimeout, execution, {
    lastReadError: getErrorMessage(lastError),
    outputPreview: lastOutput.slice(0, EXEC_OUTPUT_PREVIEW_LENGTH) || undefined,
  })
}

async function recoverExecOutput(
  sandbox: TaskSandbox,
  outputPath: string,
  error: unknown,
  timeout?: number,
  execution?: ExecutionMeta,
  maxOutputBytes?: number,
  signal?: AbortSignal,
) {
  if (sandbox.provider !== 'cloudflare' || !mayHaveRunCloudflareExec(error))
    return null

  return await waitForExecOutput(
    sandbox,
    outputPath,
    error,
    timeout,
    execution,
    maxOutputBytes,
    signal,
  )
}

async function waitForCloudflareOutput(
  sandbox: TaskSandbox,
  outputPath: string,
  error: unknown,
  timeout?: number,
  execution?: ExecutionMeta,
  maxOutputBytes?: number,
  signal?: AbortSignal,
) {
  const recoveryTimeout = resolveExecOutputRecoveryTimeout(timeout)
  signal?.throwIfAborted()

  if (sandbox.provider !== 'cloudflare')
    throw createExecOutputFailure(sandbox, outputPath, error, recoveryTimeout, execution)

  return await waitForExecOutput(
    sandbox,
    outputPath,
    error,
    timeout,
    execution,
    maxOutputBytes,
    signal,
  )
}

export async function readExecOutputWithRecovery(
  sandbox: TaskSandbox,
  outputPath: string,
  error: unknown,
  timeout?: number,
  execution?: ExecutionMeta,
  maxOutputBytes?: number,
  signal?: AbortSignal,
  readResultFromStdio = true,
) {
  const executionOutput = readResultFromStdio && (extractSandboxTaskOutputFromExecution(execution)
    || extractSandboxTaskOutputFromExecution(error as { stdout?: string, stderr?: string } | undefined))
  if (executionOutput) {
    assertOutputBytes(executionOutput, maxOutputBytes)
    return executionOutput
  }

  try {
    const output = await sandbox.readFile(outputPath, { signal })
    assertOutputBytes(output, maxOutputBytes)
    if (isCompleteSandboxTaskOutput(output))
      return output
  }
  catch (readError) {
    if (isSandboxTaskTransferLimitError(readError))
      throw readError
    signal?.throwIfAborted()
    return await waitForCloudflareOutput(sandbox, outputPath, error, timeout, execution, maxOutputBytes, signal)
  }

  return await waitForCloudflareOutput(sandbox, outputPath, error, timeout, execution, maxOutputBytes, signal)
}

export { recoverExecOutput }
