import { execFile, spawn as nodeSpawn } from "node:child_process"
import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Readable } from "node:stream"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

import { decodeBase64, encodeBase64, fileChunkSize, readFileStream } from "../src/internal/file-stream.ts"
import { deferred } from "./support/fs.ts"
import { tempRoot } from "./support/temp-root.ts"

import type { SandboxExecResult, SandboxProcess } from "../src/index.ts"

const run = promisify(execFile)

async function exec(command: string, args: readonly string[] = []): Promise<SandboxExecResult> {
  try {
    const { stderr, stdout } = await run(command, [...args], { maxBuffer: 4 * 1024 * 1024 })
    return { code: 0, ok: true, stderr, stdout }
  }
  catch (error) {
    const failed = error as { code: number, stderr: string, stdout: string }
    return { code: failed.code, ok: false, stderr: failed.stderr, stdout: failed.stdout }
  }
}

function createSpawn() {
  let calls = 0
  let killed = 0
  const spawn = async (command: string, args: readonly string[] = []): Promise<SandboxProcess> => {
    calls += 1
    const child = nodeSpawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"] })
    const exit = new Promise<{ code: number }>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", (code, sig) => resolve({ code: code ?? (sig ? 128 : 1) }))
    })
    return {
      stdout: Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      stderr: Readable.toWeb(child.stderr) as ReadableStream<Uint8Array>,
      async kill() {
        killed += 1
        child.kill("SIGKILL")
      },
      async wait() {
        return await exit
      },
    }
  }
  return { spawn, stats: () => ({ calls, killed }) }
}

describe("readFileStream", () => {
  it("reads one chunk for each pull, so a slow reader never fills an output buffer", async () => {
    const root = await tempRoot("vitehub-file-stream-")
    const bytes = Uint8Array.from({ length: fileChunkSize * 8 + 5 }, (_, index) => index * 7 % 256)
    await writeFile(join(root, "big.bin"), bytes)
    let calls = 0
    const stream = readFileStream({ exec: async (command, args) => {
      calls += 1
      return await exec(command, args)
    } }, join(root, "big.bin"))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls).toBe(0)
    const parts: Uint8Array[] = []
    for await (const part of stream) {
      parts.push(part)
      expect(calls).toBe(parts.length)
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true)
  })

  it("errors when the file cannot be read", async () => {
    const stream = readFileStream({ exec }, "/nonexistent/vitehub/file.bin")
    await expect(stream.getReader().read()).rejects.toThrow("cannot read")
  })

  it("streams a large binary file in a single process when spawn is available", async () => {
    const root = await tempRoot("vitehub-file-stream-spawn-")
    const bytes = Uint8Array.from({ length: 2 * 1024 * 1024 + 13 }, (_, index) => (index * 13 + 5) & 0xFF)
    await writeFile(join(root, "big.bin"), bytes)
    let execCalls = 0
    const spawner = createSpawn()
    const stream = readFileStream({
      exec: async (command, args) => {
        execCalls += 1
        return await exec(command, args)
      },
      spawn: spawner.spawn,
    }, join(root, "big.bin"))
    const parts: Uint8Array[] = []
    for await (const part of stream) parts.push(part)
    expect(execCalls).toBe(0)
    expect(spawner.stats().calls).toBe(1)
    expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true)
  })

  it("errors on missing, directory, and unreadable paths in single-process spawn mode", async () => {
    const root = await tempRoot("vitehub-file-stream-errors-")
    const dir = join(root, "subdir")
    await mkdir(dir)
    const spawner = createSpawn()

    await expect(readFileStream({ exec, spawn: spawner.spawn }, join(root, "missing.bin")).getReader().read()).rejects.toThrow("cannot read")
    await expect(readFileStream({ exec, spawn: spawner.spawn }, dir).getReader().read()).rejects.toThrow("cannot read")

    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const secret = join(root, "secret.bin")
      await writeFile(secret, "hidden")
      await chmod(secret, 0o000)
      try {
        await expect(readFileStream({ exec, spawn: spawner.spawn }, secret).getReader().read()).rejects.toThrow("cannot read")
      }
      finally {
        await chmod(secret, 0o600)
      }
    }
  })

  it("cleans up exactly once when cancelled during spawn", async () => {
    const started = deferred()
    const pending = deferred<SandboxProcess>()
    const spawn = () => {
      started.resolve()
      return pending.promise
    }
    const reader = readFileStream({ exec, spawn }, "pending.bin").getReader()
    const read = reader.read()
    await started.promise
    const cancelled = reader.cancel()
    let kills = 0
    let waits = 0
    pending.resolve({
      stdout: new ReadableStream<Uint8Array>(),
      stderr: new ReadableStream<Uint8Array>(),
      async kill() { kills++ },
      async wait() { waits++; return { code: 1 } },
    })
    await Promise.all([read, cancelled])
    expect({ kills, waits }).toEqual({ kills: 1, waits: 1 })
  })

  it("kills the spawned process cleanly when aborted mid-stream", async () => {
    const root = await tempRoot("vitehub-file-stream-abort-")
    const bytes = new Uint8Array(4 * 1024 * 1024).fill(0x41)
    await writeFile(join(root, "large.bin"), bytes)
    const spawner = createSpawn()
    const stream = readFileStream({ exec, spawn: spawner.spawn }, join(root, "large.bin"))
    const reader = stream.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    expect(first.value?.byteLength).toBeGreaterThan(0)
    await reader.cancel("abort")
    expect(spawner.stats().calls).toBe(1)
    expect(spawner.stats().killed).toBe(1)
  })

  it("round-trips binary bytes and subarrays through encodeBase64 and decodeBase64", () => {
    const full = Uint8Array.from({ length: 1024 }, (_, index) => index & 0xFF)
    const slice = full.subarray(17, 519)
    const encoded = encodeBase64(slice)
    const decoded = decodeBase64(encoded)
    expect(Object.getPrototypeOf(decoded)).toBe(Uint8Array.prototype)
    expect(decoded).toEqual(slice)
    expect(decodeBase64(encodeBase64(new Uint8Array(0)))).toEqual(new Uint8Array(0))
  })
})
