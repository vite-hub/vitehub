import { mkdir, mkdtemp, open, rm, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { isSameLockDirectory, withSandboxTaskRuntimeGenerationLock } from "../../src/task/internal/runtime-generation.ts"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe("Sandbox runtime generation lock reclaim", () => {
  it("does not reclaim a fresh lock that replaced the stale one", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-task-reclaim-"))
    tempDirs.push(root)
    const lockDir = join(root, ".runtime-generation.lock")
    await mkdir(lockDir)
    const old = new Date(Date.now() - 60_000)
    await utimes(lockDir, old, old)

    let claimOpens = 0
    const openReclaimClaim = (async (...args: Parameters<typeof open>) => {
      if (++claimOpens === 2)
        await new Promise(resolve => setTimeout(resolve, 250))
      return open(...args)
    }) as typeof open
    const run = () => withSandboxTaskRuntimeGenerationLock(root, async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    }, {
      beforeInitializeLock: () => new Promise(resolve => setTimeout(resolve, 600)),
      openReclaimClaim,
      pollMs: 10,
      waitMs: 20_000,
    })
    const results = await Promise.allSettled([run(), run()])

    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"])
  }, 30_000)

  it("tells a new lock directory from a removed one that had the same inode", () => {
    const stale = { birthtimeMs: 1_000, ctimeMs: 2_000, dev: 1, ino: 7 }

    expect(isSameLockDirectory(stale, { ...stale, ctimeMs: 3_000 })).toBe(true)
    expect(isSameLockDirectory(stale, { ...stale, birthtimeMs: 3_000, ctimeMs: 3_000 })).toBe(false)
  })

  it("recognizes a lock directory on a host that reports the change time as the birth time", () => {
    const observed = { birthtimeMs: 1_000, ctimeMs: 1_000, dev: 1, ino: 7 }

    expect(isSameLockDirectory(observed, { ...observed, birthtimeMs: 3_000, ctimeMs: 3_000 })).toBe(true)
    expect(isSameLockDirectory(observed, { ...observed, birthtimeMs: 3_000, ctimeMs: 3_000, ino: 8 })).toBe(false)
  })
})
