import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { afterEach, describe, expect, it } from "vitest"

import { fileChunkSize, readFileStream } from "../src/internal/file-stream.ts"

import type { SandboxExecResult } from "../src/index.ts"

const run = promisify(execFile)
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async root => await rm(root, { force: true, recursive: true })))
})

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

describe("readFileStream", () => {
  it("reads one chunk for each pull, so a slow reader never fills an output buffer", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-file-stream-"))
    roots.push(root)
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
})
