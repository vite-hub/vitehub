import type { SandboxFiles, SandboxSession } from '../../index.ts'
import type { SandboxTaskOutputLine } from '../module-types'
import { EXEC_STDIO_OUTPUT_MARKER } from './entry-script.injected.ts'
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
    options?: { cwd?: string, env?: Readonly<Record<string, string>>, onOutput?: (line: SandboxTaskOutputLine) => void, signal?: AbortSignal, timeout?: number },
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
        emitLines(result.stdout, 'stdout', onOutput)
        emitLines(result.stderr, 'stderr', onOutput)
        return result
      }
      return await execWithOutput(session.spawn, command, args, execOptions, onOutput)
    },
    async exists(path, options) {
      return await session.files.exists(path, options)
    },
    async mkdir(path, options) {
      await session.files.mkdir(path, options)
    },
    async readFile(path, options) {
      const contents = await session.files.read(path, options)
      if (!contents)
        throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0066({ message: `[vitehub] Sandbox file does not exist: ${path}` })
      return new TextDecoder().decode(contents)
    },
    async writeFile(path, contents, options) {
      await session.files.write(path, new TextEncoder().encode(contents), options)
    },
  }
}

type OutputListener = (line: SandboxTaskOutputLine) => void

async function execWithOutput(
  spawn: NonNullable<SandboxSession['spawn']>,
  command: string,
  args: readonly string[] | undefined,
  options: { cwd?: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal, timeout?: number },
  onOutput: OutputListener,
) {
  const process = await spawn(command, args, options)
  const kill = () => void process.kill().catch(() => {})
  options.signal?.addEventListener('abort', kill, { once: true })
  let listenerError: { error: unknown } | undefined
  const emit: OutputListener = (line) => {
    if (listenerError) return
    try {
      onOutput(line)
    }
    catch (error) {
      listenerError = { error }
      kill()
    }
  }
  const [stdout, stderr, exit] = await Promise.all([
    readLines(process.stdout, 'stdout', emit),
    readLines(process.stderr, 'stderr', emit),
    process.wait(),
  ]).finally(() => options.signal?.removeEventListener('abort', kill))
  if (listenerError)
    throw listenerError.error
  return { code: exit.code, ok: exit.code === 0, stderr, stdout }
}

async function readLines(stream: ReadableStream<Uint8Array>, name: SandboxTaskOutputLine['stream'], emit: OutputListener) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let all = ''
  let pending = ''
  for (;;) {
    const { done, value } = await reader.read()
    const text = done ? decoder.decode() : decoder.decode(value, { stream: true })
    all += text
    const lines = (pending + text).split('\n')
    pending = lines.pop()!
    for (const line of lines) emitLine(line, name, emit)
    if (done) {
      if (pending) emitLine(pending, name, emit)
      return all
    }
  }
}

function emitLines(text: string, name: SandboxTaskOutputLine['stream'], emit: OutputListener) {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) emitLine(line, name, emit)
}

function emitLine(line: string, name: SandboxTaskOutputLine['stream'], emit: OutputListener) {
  const marker = line.indexOf(EXEC_STDIO_OUTPUT_MARKER)
  if (marker === 0) return
  const text = marker > 0 ? line.slice(0, marker) : line.endsWith('\r') ? line.slice(0, -1) : line
  emit({ stream: name, text })
}
