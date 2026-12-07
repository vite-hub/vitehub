import type { SandboxFiles, SandboxSession } from '../../index.ts'
import { abortable } from '../../internal/abortable.ts'
import type { SandboxTaskExecutionOptions, SandboxTaskOutputLine } from '../module-types'
import type { ExecutionAuthority } from '@vite-hub/runtime'
import { sandboxTaskErrorDiagnostics } from "../error-diagnostics.ts"

/** `local` runs a Sandbox Task as a process on this machine, which only `vite dev` does. */
export type SandboxTaskExecutionProvider = 'cloudflare' | 'container' | 'vercel' | 'local'

export interface TaskSandbox {
  readonly executionAuthority: ExecutionAuthority
  readonly id: string
  readonly files: SandboxFiles
  readonly provider: SandboxTaskExecutionProvider
  /** The directory for the files of a run. Commands and file operations must see the same path. */
  readonly tempDir: string
  /** The runner closes this Sandbox after the run, which removes its files with it. */
  readonly closesAfterRun: boolean
  close(): Promise<void>
  exec(
    command: string,
    args?: readonly string[],
    options?: { cwd?: string, env?: Readonly<Record<string, string>>, onOutput?: OutputListener, signal?: AbortSignal, timeout?: number },
  ): Promise<{ code: number, ok: boolean, stderr: string, stdout: string }>
  exists(path: string, options?: { signal?: AbortSignal }): Promise<boolean>
  mkdir(path: string, options?: { recursive?: boolean, signal?: AbortSignal }): Promise<void>
  readFile(path: string, options?: { signal?: AbortSignal }): Promise<string>
  writeFile(path: string, contents: string, options?: { signal?: AbortSignal }): Promise<void>
}

export function createTaskSandbox(
  session: SandboxSession,
  provider: SandboxTaskExecutionProvider,
  closesAfterRun: boolean,
): TaskSandbox {
  return {
    executionAuthority: session.executionAuthority,
    id: session.id,
    files: session.files,
    provider,
    tempDir: provider === 'local' ? `${session.cwd}/tmp` : '/tmp',
    closesAfterRun,
    async close() {
      await session.close()
    },
    async exec(command, args, options = {}) {
      const { onOutput, ...execOptions } = options
      if (!onOutput)
        return await session.exec(command, args, execOptions)
      if (!session.spawn) {
        const result = await session.exec(command, args, execOptions)
        try {
          await emitLines(result.stdout, 'stdout', onOutput, options.signal)
          await emitLines(result.stderr, 'stderr', onOutput, options.signal)
        }
        catch (error) {
          options.signal?.throwIfAborted()
          throw outputListenerError(error)
        }
        return result
      }
      return await execWithOutput(await session.spawn(command, args, execOptions), onOutput, options.signal)
    },
    async exists(path, options) {
      return await session.files.exists(path, options)
    },
    async mkdir(path, options) {
      await session.files.mkdir(path, options)
    },
    async readFile(path, options) {
      const contents = await session.files.readFile(path, options)
      if (!contents)
        throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0066({ message: `[vitehub] Sandbox file does not exist: ${path}` })
      return new TextDecoder().decode(contents)
    },
    async writeFile(path, contents, options) {
      await session.files.writeFile(path, new TextEncoder().encode(contents), options)
    },
  }
}

type OutputListener = NonNullable<SandboxTaskExecutionOptions['onOutput']>

const outputListenerFailed = 'SANDBOX_TASK_OUTPUT_LISTENER_FAILED'

function outputListenerError(cause: unknown) {
  return sandboxTaskErrorDiagnostics[outputListenerFailed]({ cause })
}

/** True for the error that wraps a failed `onOutput` callback or output stream. Its `cause` is the original error. */
export function isOutputListenerError(error: unknown): error is Error & { cause: unknown } {
  return error instanceof Error && (error as { code?: unknown }).code === outputListenerFailed
}

async function execWithOutput(
  process: Awaited<ReturnType<NonNullable<SandboxSession['spawn']>>>,
  onOutput: OutputListener,
  signal?: AbortSignal,
) {
  const stdoutReader = process.stdout.getReader()
  const stderrReader = process.stderr.getReader()
  const stopOutput = new AbortController()
  const exit = process.wait()
  try {
    signal?.throwIfAborted()
    const [stdout, stderr, { code }] = await abortable(Promise.all([
      readLines(stdoutReader, 'stdout', onOutput, stopOutput.signal),
      readLines(stderrReader, 'stderr', onOutput, stopOutput.signal),
      exit,
    ]), signal)
    return { code, ok: code === 0, stderr, stdout }
  }
  catch (error) {
    stopOutput.abort(error)
    void stdoutReader.cancel().catch(() => undefined)
    void stderrReader.cancel().catch(() => undefined)
    await Promise.allSettled([Promise.resolve().then(() => process.kill('KILL')), exit])
    signal?.throwIfAborted()
    throw outputListenerError(error)
  }
  finally {
    stdoutReader.releaseLock()
    stderrReader.releaseLock()
  }
}

async function readLines(reader: ReadableStreamDefaultReader<Uint8Array>, name: SandboxTaskOutputLine['stream'], emit: OutputListener, signal: AbortSignal) {
  const decoder = new TextDecoder()
  let all = ''
  let pending = ''
  for (;;) {
    signal.throwIfAborted()
    const { done, value } = await reader.read()
    signal.throwIfAborted()
    const text = done ? decoder.decode() : decoder.decode(value, { stream: true })
    all += text
    const lines = (pending + text).split('\n')
    pending = lines.pop()!
    for (const line of lines) await emitLine(line, name, emit, signal)
    if (done) {
      if (pending) await emitLine(pending, name, emit, signal)
      return all
    }
  }
}

async function emitLines(text: string, name: SandboxTaskOutputLine['stream'], emit: OutputListener, signal?: AbortSignal) {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) await emitLine(line, name, emit, signal)
}

async function emitLine(line: string, name: SandboxTaskOutputLine['stream'], emit: OutputListener, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const text = line.endsWith('\r') ? line.slice(0, -1) : line
  await abortable(Promise.resolve().then(() => {
    signal?.throwIfAborted()
    return emit({ stream: name, text })
  }), signal)
}
