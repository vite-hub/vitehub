import fs from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"

const maxRounds = 10
const maxReaders = 32

/**
 * Stops every process of this user that started with `name=value` in its environment: SIGTERM, then
 * SIGKILL after `graceMs`. It repeats while marked processes remain, because a dying process can start
 * another one. Does nothing outside Linux.
 */
export async function stopMarkedProcesses(name: string, value: string, options: { graceMs?: number } = {}): Promise<void> {
  if (process.platform !== "linux") return
  const marker = `\0${name}=${value}\0`
  for (let round = 0; round < maxRounds; round++) {
    const marked = await markedProcesses(marker)
    if (!marked.length) return
    for (const pid of marked) signal(pid, "SIGTERM")
    await delay(options.graceMs ?? 250)
    for (const pid of await markedProcesses(marker)) signal(pid, "SIGKILL")
    await delay(10)
  }
}

async function markedProcesses(marker: string): Promise<number[]> {
  const entries = await fs.readdir("/proc")
  const pids = entries.filter(entry => /^\d+$/.test(entry)).map(Number).filter(pid => pid !== process.pid)
  const matched = new Set<number>()
  const pending = pids.values()
  async function scan() {
    let buffer = Buffer.alloc(16 * 1024)
    for (const pid of pending) {
      const path = `/proc/${pid}/environ`
      const environment = await fs.readFile(path, { buffer }).then(
        data => data.toString("latin1"),
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ERR_INVALID_ARG_VALUE") return ""
          if (buffer.length < 64 * 1024) buffer = Buffer.alloc(64 * 1024)
          return fs.readFile(path, "latin1").catch(() => "")
        },
      )
      if (`\0${environment}`.includes(marker)) matched.add(pid)
    }
  }
  await Promise.all(Array.from({ length: Math.min(maxReaders, pids.length) }, scan))
  return pids.filter(pid => matched.has(pid))
}

function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(pid, name)
  }
  catch {
    // The process already exited.
  }
}
