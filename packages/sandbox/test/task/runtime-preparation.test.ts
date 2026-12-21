import { mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import {
  activateSandboxTaskRuntimeFile,
  markSandboxTaskRuntimeGeneration,
  pruneSandboxTaskRuntimeGeneration,
  readSandboxTaskRuntimeGeneration,
  restoreSandboxTaskRuntimeGeneration,
  resolveSandboxTaskRuntimeFacadeImportBase,
  resolveSandboxTaskRuntimeLinkType,
  withSandboxTaskRuntimeGenerationLock,
} from "../../src/task/internal/runtime-generation.ts"
import { createFileImportSpecifier } from "../../src/task/internal/shared/file-import-specifier.ts"
import { deferred, writeFiles, type FileTreeValue } from "../support/fs.ts"
import { tempRoot } from "../support/temp-root.ts"

const runtimeRoot = (prefix = "vitehub-sandbox-task-runtime-") => tempRoot(prefix)

async function writeLock(
  root: string,
  files: Readonly<Record<string, FileTreeValue>> = {},
  agesMs: Readonly<Record<string, number>> = {},
) {
  const lockDir = join(root, ".runtime-generation.lock")
  await mkdir(lockDir, { recursive: true })
  await writeFiles(lockDir, files)
  for (const [relativePath, ageMs] of Object.entries(agesMs)) {
    const target = relativePath === "." ? lockDir : join(lockDir, relativePath)
    const timestamp = new Date(Date.now() - ageMs)
    await utimes(target, timestamp, timestamp)
  }
  return lockDir
}

describe("Sandbox runtime preparation", () => {
  it("emits loadable file URLs for Windows package imports", async () => {
    const root = await runtimeRoot("vitehub-sandbox-task-runtime-import-")
    const moduleFile = join(root, "state.mjs")
    await writeFile(moduleFile, "export const ready = true\n")

    const specifier = createFileImportSpecifier(moduleFile, "win32")
    expect(specifier).toMatch(/^file:\/\//)
    await expect(import(specifier)).resolves.toMatchObject({ ready: true })
    expect(createFileImportSpecifier(
      String.raw`C:\repo\node_modules\@vite-hub\sandbox\dist\task\runtime\state.js`,
      "win32",
    )).toBe("file:///C:/repo/node_modules/@vite-hub/sandbox/dist/task/runtime/state.js")
  })

  it("uses directory links only where they can be replaced atomically", () => {
    expect(resolveSandboxTaskRuntimeLinkType("win32")).toBe("junction")
    expect(resolveSandboxTaskRuntimeLinkType("linux")).toBe("dir")
  })

  it("renders copied Windows facade imports from the active location", () => {
    const generatedDir = join(tmpdir(), "generated")
    const runtimeDir = join(generatedDir, "runtime")
    const generationFacade = join(generatedDir, ".runtime-generations", "runtime-next", "sandbox-task.mjs")

    expect(resolveSandboxTaskRuntimeFacadeImportBase(runtimeDir, generationFacade, "win32"))
      .toBe(join(runtimeDir, "sandbox-task.mjs"))
    expect(resolveSandboxTaskRuntimeFacadeImportBase(runtimeDir, generationFacade, "linux")).toBe(generationFacade)
  })

  it("retains the active Windows runtime when file replacement fails", async () => {
    const root = await runtimeRoot()
    const source = join(root, "next.mjs")
    const staged = join(root, "staged.mjs")
    const target = join(root, "runtime", "sandbox-task.mjs")
    await writeFiles(root, {
      "next.mjs": "export const generation = 'next'\n",
      "runtime/sandbox-task.mjs": "export const generation = 'previous'\n",
    })

    await expect(activateSandboxTaskRuntimeFile(source, target, staged, {
      copyFile: async (from, to) => {
        await writeFile(to, await readFile(from))
      },
      rename: async () => {
        throw new Error("activation failed")
      },
      rm,
    })).rejects.toThrow("activation failed")
    await expect(readFile(target, "utf8")).resolves.toContain("previous")
    await expect(readFile(staged, "utf8")).rejects.toMatchObject({ code: "ENOENT" })

    await activateSandboxTaskRuntimeFile(source, target, staged)
    await expect(readFile(target, "utf8")).resolves.toContain("next")
  })

  it("does not restore an older runtime after generation ownership is lost", async () => {
    const root = await runtimeRoot()
    const previous = join(root, "previous")
    const active = join(root, "runtime")
    await writeFiles(root, { previous: "previous\n", runtime: "successor\n" })
    const move = vi.fn(rename)
    const lease = {
      assertOwned: vi.fn(async () => {
        throw new Error("Lost ownership")
      }),
    }

    await expect(restoreSandboxTaskRuntimeGeneration(previous, active, lease, move)).rejects.toThrow("Lost ownership")

    expect(move).not.toHaveBeenCalled()
    await expect(readFile(active, "utf8")).resolves.toBe("successor\n")
    await expect(readFile(previous, "utf8")).resolves.toBe("previous\n")
  })

  it("does not replace a successor while restoring an older runtime", async () => {
    const root = await runtimeRoot()
    const previous = join(root, "previous")
    const active = join(root, "runtime")
    await writeFiles(root, { previous: "previous\n", runtime: "successor\n" })
    const move = vi.fn(rename)
    const lease = { assertOwned: vi.fn(async () => {}) }

    await expect(restoreSandboxTaskRuntimeGeneration(previous, active, lease, move)).rejects.toThrow("runtime changed during activation")

    expect(move).not.toHaveBeenCalled()
    await expect(readFile(active, "utf8")).resolves.toBe("successor\n")
    await expect(readFile(previous, "utf8")).resolves.toBe("previous\n")
  })

  it("does not reject an activated refresh when generation pruning fails", async () => {
    const remove = vi.fn(async () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" })
    })

    await expect(pruneSandboxTaskRuntimeGeneration("/generated/runtime", remove)).resolves.toBeUndefined()
  })

  it("serializes generation writers through the project filesystem", async () => {
    const root = await runtimeRoot()
    const order: string[] = []
    const firstStarted = deferred()
    const firstReleased = deferred()

    const first = withSandboxTaskRuntimeGenerationLock(root, async () => {
      order.push("first-start")
      firstStarted.resolve()
      await firstReleased.promise
      order.push("first-end")
    })
    await firstStarted.promise
    const second = withSandboxTaskRuntimeGenerationLock(root, async () => {
      order.push("second")
    })

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(order).toEqual(["first-start"])
    firstReleased.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(["first-start", "first-end", "second"])
  })

  it("preserves a successor when an initializing writer loses its lock directory", async () => {
    const root = await runtimeRoot()
    const lockDir = join(root, ".runtime-generation.lock")
    const firstPaused = deferred()
    const firstContinued = deferred()
    const secondStarted = deferred()
    const secondReleased = deferred()
    const lockOptions = { pollMs: 5, staleMs: -1, waitMs: 1_000 }

    const first = withSandboxTaskRuntimeGenerationLock(root, async () => "first", {
      ...lockOptions,
      beforeInitializeLock: async () => {
        firstPaused.resolve()
        await firstContinued.promise
      },
    })
    await firstPaused.promise
    const second = withSandboxTaskRuntimeGenerationLock(root, async (lease) => {
      secondStarted.resolve()
      await secondReleased.promise
      await expect(lease.assertOwned()).resolves.toBeUndefined()
      return "second"
    }, lockOptions)
    await secondStarted.promise
    const secondOwner = await readFile(join(lockDir, "owner.json"), "utf8")

    const firstRejected = expect(first).rejects.toThrow()
    firstContinued.resolve()
    await firstRejected

    let thirdStarted = false
    const third = withSandboxTaskRuntimeGenerationLock(root, async () => {
      thirdStarted = true
      return "third"
    }, lockOptions)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(thirdStarted).toBe(false)
    await expect(readFile(join(lockDir, "owner.json"), "utf8")).resolves.toBe(secondOwner)

    secondReleased.resolve()
    await expect(second).resolves.toBe("second")
    await expect(third).resolves.toBe("third")
  })

  it("renews a remote writer lease before a contender can reclaim it", async () => {
    const root = await runtimeRoot()
    const firstStarted = deferred()
    const firstReleased = deferred()
    let secondStarted = false

    const first = withSandboxTaskRuntimeGenerationLock(root, async () => {
      const stale = new Date(Date.now() - 301_000)
      await utimes(join(root, ".runtime-generation.lock/lease"), stale, stale)
      firstStarted.resolve()
      await firstReleased.promise
    }, {
      heartbeatMs: 5,
      host: "remote-host",
    })
    await firstStarted.promise
    await new Promise(resolve => setTimeout(resolve, 25))
    const second = withSandboxTaskRuntimeGenerationLock(root, async () => {
      secondStarted = true
    })

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(secondStarted).toBe(false)
    firstReleased.resolve()
    await Promise.all([first, second])
    expect(secondStarted).toBe(true)
  })

  it("releases the generation lock when a writer fails", async () => {
    const root = await runtimeRoot()

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => {
      throw new Error("generation failed")
    })).rejects.toThrow("generation failed")
    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "recovered")).resolves.toBe("recovered")
  })

  it("marks a lock released when filesystem cleanup fails", async () => {
    const root = await runtimeRoot()
    const removeLock: typeof rm = async () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" })
    }

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "generated", {
      removeLock,
    })).resolves.toBe("generated")
    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "recovered")).resolves.toBe("recovered")
  })

  it("retires only the observed lock while a successor reclaims and acquires", async () => {
    const root = await runtimeRoot()
    const lockDir = join(root, ".runtime-generation.lock")
    const removalStarted = deferred()
    const removalContinued = deferred()
    const retirementStarted = deferred()
    const retirementContinued = deferred()
    const successorStarted = deferred()
    const successorReleased = deferred()

    const removeLock: typeof rm = async (path, options) => {
      expect(path).not.toBe(lockDir)
      removalStarted.resolve()
      await removalContinued.promise
      await rm(path, options)
    }
    const retireLock: typeof rename = async (from, to) => {
      expect(from).toBe(lockDir)
      retirementStarted.resolve()
      await retirementContinued.promise
      await rename(from, to)
    }
    const first = withSandboxTaskRuntimeGenerationLock(root, async () => "first", {
      removeLock,
      retireLock,
    })
    await retirementStarted.promise
    let successorDidStart = false
    const second = withSandboxTaskRuntimeGenerationLock(root, async (lease) => {
      successorDidStart = true
      successorStarted.resolve()
      await successorReleased.promise
      await expect(lease.assertOwned()).resolves.toBeUndefined()
      return "second"
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(successorDidStart).toBe(false)

    retirementContinued.resolve()
    await removalStarted.promise
    await successorStarted.promise

    removalContinued.resolve()
    await expect(first).resolves.toBe("first")
    await expect(readFile(join(lockDir, "owner.json"), "utf8")).resolves.toContain("token")
    successorReleased.resolve()
    await expect(second).resolves.toBe("second")
  })

  it("does not retire a successor after the release claim expires", async () => {
    const root = await runtimeRoot()
    const lockDir = join(root, ".runtime-generation.lock")
    const releaseStarted = deferred()
    const releaseContinued = deferred()
    const successorStarted = deferred()
    const successorReleased = deferred()
    let releaseWrites = 0

    const first = withSandboxTaskRuntimeGenerationLock(root, async () => "first", {
      host: "remote-host",
      writeReleasedOwner: async (file, value) => {
        releaseWrites += 1
        if (releaseWrites === 1) {
          releaseStarted.resolve()
          await releaseContinued.promise
        }
        await file.write(value, 0, "utf8")
        await file.truncate(Buffer.byteLength(value))
      },
    })
    await releaseStarted.promise
    await rm(join(lockDir, ".reclaim"), { force: true })

    const second = withSandboxTaskRuntimeGenerationLock(root, async (lease) => {
      successorStarted.resolve()
      await successorReleased.promise
      await expect(lease.assertOwned()).resolves.toBeUndefined()
      return "second"
    })
    await successorStarted.promise
    releaseContinued.resolve()

    await expect(first).resolves.toBe("first")
    await expect(readFile(join(lockDir, "owner.json"), "utf8")).resolves.toContain("token")
    successorReleased.resolve()
    await expect(second).resolves.toBe("second")
  })

  it("reclaims in process when both release marker writes fail", async () => {
    const root = await runtimeRoot()
    const writeReleasedOwner = vi.fn(async () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" })
    })

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "first", {
      writeReleasedOwner,
    })).rejects.toThrow("Failed to release the Sandbox runtime generation lock")
    expect(writeReleasedOwner).toHaveBeenCalledTimes(2)
    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "recovered", {
      pollMs: 5,
      waitMs: 250,
    })).resolves.toBe("recovered")
  })

  it("reclaims a generation lock left by a terminated process", async () => {
    const root = await runtimeRoot()
    await writeLock(root, {
      "owner.json": { host: hostname(), pid: 2_147_483_647, token: "terminated" },
    })

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed")).resolves.toBe("reclaimed")
  })

  it("reclaims an abandoned uninitialized lock before the wait deadline", async () => {
    const root = await runtimeRoot()
    await writeLock(root, {}, { ".": 6_000 })

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed", {
      pollMs: 5,
      waitMs: 250,
    })).resolves.toBe("reclaimed")
  })

  it("reclaims an aged generation lock owned on another host", async () => {
    const root = await runtimeRoot()
    await writeLock(
      root,
      { "owner.json": { host: "remote-host", pid: 42, token: "stale" }, lease: "stale" },
      { lease: 301_000 },
    )

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed")).resolves.toBe("reclaimed")
  })

  it("reclaims an aged local generation lock after its PID is reused", async () => {
    const root = await runtimeRoot()
    await writeLock(
      root,
      { "owner.json": { host: hostname(), pid: process.pid, token: "stale-reused-pid" }, lease: "stale-reused-pid" },
      { lease: 301_000 },
    )

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed")).resolves.toBe("reclaimed")
  })

  it("keeps a long-running remote writer leased past the stale threshold", async () => {
    const root = await runtimeRoot()
    const order: string[] = []
    const firstStarted = deferred()
    const firstReleased = deferred()
    const lockOptions = {
      heartbeatMs: 20,
      host: "remote-host",
      pollMs: 5,
      staleMs: 80,
      waitMs: 1_000,
    }

    const first = withSandboxTaskRuntimeGenerationLock(root, async () => {
      order.push("first-start")
      firstStarted.resolve()
      await firstReleased.promise
      order.push("first-end")
    }, lockOptions)
    await firstStarted.promise
    await new Promise(resolve => setTimeout(resolve, 160))
    const second = withSandboxTaskRuntimeGenerationLock(root, async () => {
      order.push("second")
    }, lockOptions)

    await new Promise(resolve => setTimeout(resolve, 100))
    expect(order).toEqual(["first-start"])
    firstReleased.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(["first-start", "first-end", "second"])
  })

  it("does not reclaim a remote writer during runtime publication", async () => {
    const root = await runtimeRoot()
    const publicationStarted = deferred()
    const publicationReleased = deferred()
    const lockOptions = {
      heartbeatMs: 60_000,
      host: "remote-host",
      pollMs: 5,
      staleMs: 10,
      waitMs: 1_000,
    }

    const first = withSandboxTaskRuntimeGenerationLock(root, async (lease) => {
      await lease.publish(async () => {
        const stale = new Date(Date.now() - 1_000)
        await utimes(join(root, ".runtime-generation.lock/lease"), stale, stale)
        publicationStarted.resolve()
        await publicationReleased.promise
      })
    }, lockOptions)
    await publicationStarted.promise

    let successorStarted = false
    const successor = withSandboxTaskRuntimeGenerationLock(root, async () => {
      successorStarted = true
    }, lockOptions)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(successorStarted).toBe(false)

    publicationReleased.resolve()
    await Promise.all([first, successor])
    expect(successorStarted).toBe(true)
  })

  it("reclaims an abandoned remote publication after its lease expires", async () => {
    const root = await runtimeRoot()
    await writeLock(
      root,
      {
        "owner.json": { host: "remote-host", pid: 42, token: "abandoned-publication" },
        lease: "abandoned-publication",
        publication: "abandoned-publication",
      },
      { lease: 301_000 },
    )

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed", {
      pollMs: 5,
      waitMs: 250,
    })).resolves.toBe("reclaimed")
  })

  it("recovers an aged malformed generation lock", async () => {
    const root = await runtimeRoot()
    await writeLock(root, { "owner.json": "not-json" }, { ".": 301_000 })

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed")).resolves.toBe("reclaimed")
  })

  it("fences a writer after its lock ownership is replaced", async () => {
    const root = await runtimeRoot()
    const lockDir = join(root, ".runtime-generation.lock")

    await expect(withSandboxTaskRuntimeGenerationLock(root, async (lease) => {
      await rename(lockDir, `${lockDir}.replaced`)
      await writeLock(root, {
        "owner.json": { host: hostname(), pid: process.pid, token: "replacement" },
        lease: "replacement",
      })

      await expect(lease.assertOwned()).rejects.toThrow("Lost ownership")
    }, { heartbeatMs: 60_000 })).rejects.toThrow("Lost ownership")

    await expect(readFile(join(lockDir, "owner.json"), "utf8")).resolves.toContain("replacement")
  })

  it("makes a lock reclaimable when release removal fails", async () => {
    const root = await runtimeRoot()
    const removeLock = vi.fn<typeof rm>(async () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" })
    })

    await expect(withSandboxTaskRuntimeGenerationLock(
      root,
      async () => "released",
      { removeLock },
    )).resolves.toBe("released")
    expect(removeLock).toHaveBeenCalledOnce()
    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed")).resolves.toBe("reclaimed")
  })

  it("recovers when a stale-lock reclaimer exits before moving the lock", async () => {
    const root = await runtimeRoot()
    await writeLock(
      root,
      { "owner.json": { host: "remote-host", pid: 42, token: "stale" }, ".reclaim": "" },
      { ".": 301_000, ".reclaim": 31_000 },
    )

    await expect(withSandboxTaskRuntimeGenerationLock(root, async () => "reclaimed")).resolves.toBe("reclaimed")
  })

  it("reads the active Windows generation instead of sorting random suffixes", async () => {
    const root = await runtimeRoot()
    const generationsDir = join(root, ".runtime-generations")
    const facade = join(root, "runtime", "sandbox-task.mjs")
    await mkdir(join(root, "runtime"), { recursive: true })
    await mkdir(generationsDir, { recursive: true })

    for (const generation of ["runtime-zzz", "runtime-aaa", "runtime-mmm"]) {
      await writeFile(facade, markSandboxTaskRuntimeGeneration("export default {}\n", join(generationsDir, generation)))
      await expect(readSandboxTaskRuntimeGeneration(facade, generationsDir)).resolves.toBe(join(generationsDir, generation))
    }
  })
})
