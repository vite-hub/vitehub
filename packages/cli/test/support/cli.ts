import { runViteHubCli } from "../../src/index.ts"

import type { ViteHubCliContext, ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { InitPrompts } from "../../src/setup/init-wizard.ts"

export interface CaptureStream {
  output: () => string
  write: (chunk: string | Uint8Array) => void
}

export function createStream(): CaptureStream {
  let value = ""
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk)
    },
  }
}

export type CliRunOptions = Parameters<typeof runViteHubCli>[0]

export async function runCli(options: CliRunOptions): Promise<{ exitCode: number, stderr: string, stdout: string }> {
  const stdout = createStream()
  const stderr = createStream()
  const exitCode = await runViteHubCli({ stderr, stdout, ...options })
  return { exitCode, stderr: stderr.output(), stdout: stdout.output() }
}

export function createCliContext(
  cwd: string,
  options: { env?: NodeJS.ProcessEnv, fetch?: typeof globalThis.fetch, spawn?: ViteHubCliSpawn } = {},
): { context: ViteHubCliContext, stderr: () => string, stdout: () => string } {
  const stdout = createStream()
  const stderr = createStream()
  const context: ViteHubCliContext = {
    cwd,
    env: options.env ?? {},
    ...(options.fetch ? { fetch: options.fetch } : {}),
    rootDir: cwd,
    spawn: options.spawn ?? (async (command) => {
      throw new Error(`unexpected spawn ${command}`)
    }),
    stderr,
    stdout,
  }
  return { context, stderr: stderr.output, stdout: stdout.output }
}

export interface FakePromptAnswers {
  confirm?: boolean[]
  multiselect?: string[][]
  select?: string[]
  text?: string[]
}

export function fakePrompts(answers: FakePromptAnswers, options: { confirmHint?: boolean } = {}) {
  const asked: string[] = []
  const errors: string[] = []
  const offered: Record<string, string[]> = {}
  const next = <T>(queue: T[] | undefined, message: string): T => {
    asked.push(message)
    if (!queue?.length) throw new Error(`no answer for "${message}"`)
    return queue.shift()!
  }
  const prompts: InitPrompts = {
    confirm: async ({ initialValue, message }) => next(answers.confirm, options.confirmHint ? `${message} (${initialValue ? "Y/n" : "y/N"})` : message),
    error: (message) => {
      errors.push(message)
    },
    multiselect: async ({ message }) => next(answers.multiselect, message) as never,
    select: async ({ message, options: choices }) => {
      offered[message] = choices.map(choice => choice.value)
      const value = next(answers.select, message)
      if (!choices.some(choice => choice.value === value)) throw new Error(`"${value}" is not a choice of "${message}"`)
      return value as never
    },
    text: async ({ message }) => next(answers.text, message),
  }
  return { asked, errors, offered, prompts }
}
