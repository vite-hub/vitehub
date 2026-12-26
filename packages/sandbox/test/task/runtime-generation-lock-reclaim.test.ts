import { mkdir, mkdtemp, open, rm, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { withSandboxTaskRuntimeGenerationLock } from "../../src/task/internal/runtime-generation.ts"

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
      waitMs: 5_000,
    })
    const results = await Promise.allSettled([run(), run()])

    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"])
  })
})
