import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { expect, it } from "vitest"
import { recoverLocalWorkspaceLocks } from "../src/storage/recover-local-locks.ts"
import { createLocalWorkspaceStore } from "../src/storage/local.ts"

it("unblocks a local store after offline recovery and preserves its files", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-lock-recovery-"))
  try {
    const store = createLocalWorkspaceStore(root)
    const path = "repo/test.sql"
    await store.writeFile(path, { path, content: "original", metadata: { owner: "source" } })
    const locks = join(root, ".vitehub/locks")
    const hash = createHash("sha256").update(path).digest("hex")
    await mkdir(join(locks, `${hash}.gate`))
    await writeFile(join(locks, `${hash}.gate/owner`), "terminated owner")
    await mkdir(join(locks, `${hash}.readers`))
    await writeFile(join(locks, `${hash}.readers/reader`), "")
    await mkdir(join(locks, `${hash}.writers`))
    await writeFile(join(locks, `${hash}.writers/writer`), "")
    await writeFile(join(locks, "unrelated"), "keep")
    await expect(store.readFile(path)).rejects.toThrow(`Timed out waiting to read Workspace path: ${path}.`)
    await expect(store.readFile(path)).rejects.toThrow(`${join(locks, hash)}.gate`)
    await expect(store.readFile(path)).rejects.toThrow(`recoverLocalWorkspaceLocks({ root: ${JSON.stringify(root)}, offline: true })`)
    await expect(recoverLocalWorkspaceLocks({ root, offline: true })).resolves.toEqual({
      removed: 3,
    })
    expect(await store.readFile(path)).toMatchObject({ metadata: { owner: "source" } })
    expect(await readFile(join(root, path), "utf8")).toBe("original")
    expect(await readdir(locks)).toEqual(["unrelated"])
    await expect(recoverLocalWorkspaceLocks({ root, offline: true })).resolves.toEqual({
      removed: 0,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

it("refuses symlinked lock directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-lock-symlink-"))
  try {
    await mkdir(join(root, "outside"))
    await writeFile(join(root, "outside/keep"), "keep")
    await symlink(join(root, "outside"), join(root, ".vitehub"))
    await expect(recoverLocalWorkspaceLocks({ root, offline: true })).rejects.toThrow(
      "Expected a real Workspace lock recovery directory",
    )
    expect(await readFile(join(root, "outside/keep"), "utf8")).toBe("keep")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("clears staged and retired gates during offline recovery", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-lock-quarantine-"))
  try {
    const locks = join(root, ".vitehub/locks")
    await mkdir(locks, { recursive: true })
    const hash = "a".repeat(64)
    const quarantine = join(locks, `.recovery-${hash}.gate-00000000-0000-0000-0000-000000000000`)
    await mkdir(quarantine)
    await writeFile(join(quarantine, "owner"), "terminated owner")
    await mkdir(join(locks, `.recovery-${hash}.gate-11111111-1111-1111-1111-111111111111`))
    await expect(recoverLocalWorkspaceLocks({ root, offline: true })).resolves.toEqual({ removed: 2 })
    expect(await readdir(locks)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function heldGateOwner(root: string, path: string) {
  const store = createLocalWorkspaceStore(root)
  let release!: () => void
  const content = new ReadableStream<Uint8Array>({ start: controller => {
    release = () => controller.close()
  } })
  if (!store.writeFileStream) throw new Error("The local Store has no writeFileStream.")
  const writing = store.writeFileStream(path, { path, content })
  const owner = join(root, ".vitehub/locks", `${createHash("sha256").update(path).digest("hex")}.gate/owner`)
  for (let attempt = 0; attempt < 400; attempt++) {
    const value = await readFile(owner, "utf8").catch(() => undefined)
    if (value) {
      release()
      await writing
      return value
    }
    await delay(25)
  }
  throw new Error("The gate owner was not written.")
}

it.skipIf(process.platform !== "linux")("reclaims lock markers whose process stopped and keeps markers of live processes", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-lock-abandoned-"))
  try {
    const path = "docs/limits.md"
    const owner = (await heldGateOwner(root, path)).split("~")
    const stopped = spawnSync(process.execPath, ["-e", ""]).pid
    const lease = (pid: number) => [owner[0], pid, ...owner.slice(2)].join("~")
    const locks = join(root, ".vitehub/locks")
    const hash = createHash("sha256").update(path).digest("hex")
    await mkdir(join(locks, `${hash}.gate`))
    await writeFile(join(locks, `${hash}.gate/owner`), lease(stopped))
    await mkdir(join(locks, `${hash}.readers`))
    await writeFile(join(locks, `${hash}.readers`, lease(stopped)), "")
    await mkdir(join(locks, `${hash}.writers/${lease(stopped)}`), { recursive: true })
    const store = createLocalWorkspaceStore(root)
    await store.writeFile(path, { path, content: "after restart" })
    expect(await readFile(join(root, path), "utf8")).toBe("after restart")
    expect((await readdir(locks)).filter(name => name.startsWith(hash))).toEqual([])

    await mkdir(join(locks, `${hash}.gate`))
    await writeFile(join(locks, `${hash}.gate/owner`), lease(process.ppid))
    await expect(store.writeFile(path, { path, content: "blocked" })).rejects.toThrow(`Timed out waiting to write Workspace path: ${path}.`)
    expect(await readFile(join(locks, `${hash}.gate/owner`), "utf8")).toBe(lease(process.ppid))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

it("keeps gates whose owner is unknown and reclaims one gate at a time", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-lock-unknown-"))
  try {
    const path = "docs/limits.md"
    const owner = (await heldGateOwner(root, path)).split("~")
    const stopped = spawnSync(process.execPath, ["-e", ""]).pid
    const locks = join(root, ".vitehub/locks")
    const hash = createHash("sha256").update(path).digest("hex")
    const gate = join(locks, `${hash}.gate`)
    const store = createLocalWorkspaceStore(root)
    const otherBoot = [owner[0], stopped, owner[2], "0".repeat(16)].join("~")
    const stoppedHere = [owner[0], stopped, ...owner.slice(2)].join("~")
    for (const [value, reclaiming] of [["", false], [otherBoot, false], [stoppedHere, true]] as const) {
      await mkdir(gate)
      if (value) await writeFile(join(gate, "owner"), value)
      if (reclaiming) await mkdir(`${gate}.reclaim`)
      await expect(store.writeFile(path, { path, content: "blocked" })).rejects.toThrow(`Timed out waiting to write Workspace path: ${path}.`)
      expect(await readFile(join(gate, "owner"), "utf8").catch(() => "")).toBe(value)
      await expect(recoverLocalWorkspaceLocks({ root, offline: true })).resolves.toEqual({ removed: reclaiming ? 2 : 1 })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)
