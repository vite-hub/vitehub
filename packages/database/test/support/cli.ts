import { spawn as spawnProcess } from "node:child_process"

import { vi } from "vitest"

export function spawnCli(command: string, args: string[], options: { cwd?: string, env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<{ exitCode: number | null }>((resolve, reject) => {
    const child = spawnProcess(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout.resume()
    child.stderr.resume()
    child.on("error", reject)
    child.on("close", exitCode => resolve({ exitCode }))
  })
}

export function createCliOutput() {
  const stdout = { write: vi.fn() }
  const stderr = { write: vi.fn() }
  const text = (write: ReturnType<typeof vi.fn>) => write.mock.calls.map(([chunk]) => String(chunk)).join("")
  return {
    stderr,
    stdout,
    result: <T>(exitCode: T) => ({ exitCode, stderr: text(stderr.write), stdout: text(stdout.write) }),
  }
}
