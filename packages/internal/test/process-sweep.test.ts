import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs, { readFile } from "node:fs/promises"

import { afterEach, describe, expect, it, vi } from "vitest"

import { stopMarkedProcesses } from "../src/process-sweep.ts"

function listProcesses(entries: string[]) {
  const directory: { readdir: (path: string) => Promise<string[]> } = fs
  vi.spyOn(directory, "readdir").mockResolvedValue(entries)
}

afterEach(() => {
  vi.restoreAllMocks()
})

const running = (pid: number) => readFile(`/proc/${pid}/stat`, "utf8").then(stat => !/\) Z /.test(stat), () => false)

async function startDetachedSleep(env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn("sh", ["-c", "setsid sh -c 'echo $$; exec sleep 600 >/dev/null' &"], { env, stdio: ["ignore", "pipe", "ignore"] })
  let output = ""
  for await (const chunk of child.stdout) output += chunk
  const pid = Number(output.trim())
  expect(pid).toBeGreaterThan(0)
  return pid
}

describe.skipIf(process.platform !== "linux")("stopMarkedProcesses", () => {
  it("stops a process that left its process group and keeps unmarked processes", async () => {
    const marker = randomUUID()
    const marked = await startDetachedSleep({ PADDING: "x".repeat(24 * 1024), VITEHUB_TEST_PASS: marker })
    const other = await startDetachedSleep({ VITEHUB_TEST_PASS: `${marker}-other` })
    listProcesses([String(marked), String(other)])
    try {
      expect(await running(marked)).toBe(true)
      await stopMarkedProcesses("VITEHUB_TEST_PASS", marker)
      await expect.poll(() => running(marked)).toBe(false)
      expect(await running(other)).toBe(true)
    }
    finally {
      for (const pid of [marked, other]) {
        try {
          process.kill(pid, "SIGKILL")
        }
        catch {}
      }
    }
  })

  it("bounds concurrent reads and reuses buffers after inaccessible entries", async () => {
    const entries = Array.from({ length: 128 }, (_, i) => String(10_000_000 + i))
    listProcesses(entries)
    const files: { readFile: (path: string, options: { buffer: Buffer }) => Promise<Buffer> } = fs
    const buffers = new Set<Buffer>()
    let active = 0
    let peak = 0
    let reads = 0
    vi.spyOn(files, "readFile").mockImplementation(async (_path, { buffer }) => {
      buffers.add(buffer)
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      if (++reads % 2) throw new Error("unreadable")
      return Buffer.from("NAME=value-other\0")
    })
    await stopMarkedProcesses("NAME", "value")
    expect(reads).toBe(entries.length)
    expect(peak).toBeLessThanOrEqual(32)
    expect(buffers.size).toBe(peak)
  })
})
