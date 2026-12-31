import { createHash } from "node:crypto"
import { chmod, link, mkdir, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { afterEach, expect, it, onTestFinished, vi } from "vitest"

import { fsLiteStore, openFsLite, tempDir } from "./fixtures/setup.ts"

afterEach(() => vi.restoreAllMocks())

it("reopens a completed layout without losing values or their expiries", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-layout-")
  const name = ".unstorage-tmp-vitehub-migration-abc123"
  const layout = join(base, name)
  const pointer = join(base, ".unstorage-tmp-vitehub-layout-v1")
  await mkdir(join(layout, "expires"), { recursive: true })
  await writeFile(pointer, name)
  await link(pointer, join(layout, ".unstorage-tmp-vitehub-record"))
  await writeFile(join(layout, "complete"), "")
  await writeFile(join(base, "key-theme"), '"dark"')
  const now = Date.now()
  const expiry = createHash("sha256").update("theme").digest("hex")
  await writeFile(join(layout, "expires", expiry), String(now + 60_000))
  await expect(storage.getItem("theme")).resolves.toBe("dark")
  vi.spyOn(Date, "now").mockReturnValue(now + 60_001)
  await expect(storage.getItem("theme")).resolves.toBeNull()
})

it("keeps application keys separate from layout and temporary names", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-layout-")
  const keys = [".unstorage-tmp-vitehub-layout-v1", ".unstorage-tmp-vitehub-layout-v1:lock", ".unstorage-tmp-1234", "key-.unstorage-tmp-vitehub-layout-v1"]
  for (const key of keys) {
    await expect(storage.getItem(key)).resolves.toBeNull()
    await storage.setItem(key, `value:${key}`)
    await expect(storage.setIfAbsentItem?.(key, "replacement")).resolves.toBe(false)
  }
  expect((await storage.getKeys()).sort()).toEqual([...keys].sort())
  expect((await storage.listKeys({ limit: 20 })).keys.sort()).toEqual([...keys].sort())
  await storage.dispose()

  const reopened = openFsLite(base)
  for (const key of keys) await expect(reopened.getItem(key)).resolves.toBe(`value:${key}`)
  await reopened.removeItem(keys[0]!)
  await expect(reopened.setIfAbsentItem?.(keys[0]!, "claimed")).resolves.toBe(true)
  await reopened.clear()
  await expect(reopened.getKeys()).resolves.toEqual([])
  await reopened.dispose()

  const cleared = openFsLite(base)
  for (const key of keys) await expect(cleared.getItem(key)).resolves.toBeNull()
  await cleared.setItem(keys[0]!, "after clear")
  await expect(cleared.getKeys()).resolves.toEqual([keys[0]])
})

it.skipIf(process.platform === "win32")("opens a writable store under a read-only parent", async () => {
  const parent = await tempDir("vitehub-kv-readonly-parent-")
  const base = join(parent, "store")
  await mkdir(base)
  await chmod(parent, 0o555)
  onTestFinished(() => chmod(parent, 0o755))
  const storage = openFsLite(base)
  await storage.setItem("signups:reset-at", 1)
  await storage.dispose()
  const reopened = openFsLite(base)
  await expect(reopened.getItem("signups:reset-at")).resolves.toBe(1)
  await reopened.setItem("signups", 2)
})

it.each([
  ["signups", "signups:reset-at"],
  ["signups:reset-at", "signups"],
])("stores %s and then %s", async (first, second) => {
  const { storage } = await fsLiteStore("vitehub-kv-layout-")
  await storage.setItem(first, 1)
  await storage.setItem(second, 2)

  await expect(storage.getItem(first)).resolves.toBe(1)
  await expect(storage.getItem(second)).resolves.toBe(2)
  await expect(storage.hasItem("signups")).resolves.toBe(true)
  await expect(storage.hasItem("signups:reset-at")).resolves.toBe(true)
  expect((await storage.getKeys()).sort()).toEqual(["signups", "signups:reset-at"])
  await expect(storage.getKeys("signups:")).resolves.toEqual(["signups:reset-at"])
  await expect(storage.listKeys({ limit: 10, prefix: "signups:" })).resolves.toEqual({ keys: ["signups:reset-at"] })

  await storage.removeItem("signups")
  await expect(storage.getKeys()).resolves.toEqual(["signups:reset-at"])
  await expect(storage.setIfAbsentItem?.("signups", 3)).resolves.toBe(true)
  await expect(storage.getItem("signups")).resolves.toBe(3)
})

it("keeps a key with an escaped colon apart from a key with a colon", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-layout-")
  await storage.setItem("a:b", "colon")
  await storage.setItem("a%3Ab", "percent")

  await expect(storage.getItem("a:b")).resolves.toBe("colon")
  await expect(storage.getItem("a%3Ab")).resolves.toBe("percent")
  expect((await storage.getKeys()).sort()).toEqual(["a%3Ab", "a:b"])
  expect((await readdir(base)).filter(name => !name.startsWith(".unstorage-tmp-vitehub-")).sort()).toEqual(["key-a%253Ab", "key-a%3Ab"])
})

it("stores long keys under a hashed file name and cleans up the key record on delete and expiry", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-layout-")
  const long = `long:${"x".repeat(500)}`
  const digest = createHash("sha256").update(long).digest("hex")
  const keysDir = join(base, ".unstorage-tmp-vitehub-flat-v1", "keys")

  await storage.setItem(long, "value", { metadata: { size: "long" } })
  expect((await readdir(base)).filter(name => !name.startsWith(".unstorage-tmp-vitehub-"))).toEqual([`hash-${digest}`])
  expect(await readdir(keysDir)).toEqual([digest])
  await expect(storage.getItem(long)).resolves.toBe("value")
  await expect(storage.hasItem(long)).resolves.toBe(true)
  await expect(storage.getKeys()).resolves.toEqual([long])
  await expect(storage.listKeys({ limit: 10, prefix: "long:" })).resolves.toEqual({
    details: new Map([[long, { metadata: { size: "long" } }]]),
    keys: [long],
  })

  await storage.removeItem(long)
  expect((await readdir(base)).filter(name => !name.startsWith(".unstorage-tmp-vitehub-"))).toEqual([])
  expect(await readdir(keysDir)).toEqual([])

  const now = Date.now()
  const clock = vi.spyOn(Date, "now").mockReturnValue(now)
  await storage.setItem(long, "expiring", { ttl: 10 })
  expect(await readdir(keysDir)).toEqual([digest])
  clock.mockReturnValue(now + 10_001)
  await expect(storage.getItem(long)).resolves.toBeNull()
  expect(await readdir(keysDir)).toEqual([])
})

it.skipIf(process.platform !== "win32")("reopens legacy Unicode filenames over 255 UTF-8 bytes", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-layout-")
  const key = `legacy${"é".repeat(130)}`
  const layout = join(base, ".unstorage-tmp-vitehub-flat-v1")
  const digest = createHash("sha256").update(key).digest("hex")
  const expiresAt = Date.now() + 60_000
  await mkdir(join(layout, "expires"), { recursive: true })
  await mkdir(join(layout, "metadata"), { recursive: true })
  await writeFile(join(layout, "expires", digest), String(expiresAt))
  await writeFile(join(layout, "metadata", digest), '{"old":true}')
  await writeFile(join(base, `key-${key}`), "9")

  await expect(storage.getItem(key)).resolves.toBe(9)
  await expect(storage.hasItem(key)).resolves.toBe(true)
  await expect(storage.listKeys({ limit: 10 })).resolves.toEqual({
    keys: [key],
    details: new Map([[key, { expiresAt, metadata: { old: true } }]]),
  })
  await expect(storage.setIfAbsentItem?.(key, 0)).resolves.toBe(false)
  await expect(storage.incrementItem?.(key, undefined)).resolves.toBe(10)
  await expect(storage.expiryItem?.(key)).resolves.toBe(expiresAt)
  await expect(storage.getAndDeleteItem?.(key)).resolves.toBe(10)
  await expect(storage.getKeys()).resolves.toEqual([])

  await writeFile(join(base, `key-${key}`), "11")
  await storage.clear("legacy")
  await expect(storage.getItem(key)).resolves.toBeNull()
  expect(await readdir(base)).not.toContain(`key-${key}`)
})

it("clears plain keys, hashed keys, and sidecars selectively by prefix and completely without prefix", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-clear-sidecars-")
  const layout = join(base, ".unstorage-tmp-vitehub-flat-v1")
  const keysDir = join(layout, "keys")
  const expiresDir = join(layout, "expires")
  const metadataDir = join(layout, "metadata")

  const userPlain = "user:plain"
  const userWithSidecars = "user:rich"
  const userLong = `user:long:${"a".repeat(300)}`
  const otherPlain = "other:plain"
  const otherLong = `other:long:${"b".repeat(300)}`
  const orphanHash = `hash-${"0".repeat(64)}`

  await storage.setItem(userPlain, "plain")
  await storage.setItem(userWithSidecars, "rich", { ttl: 60, metadata: { role: "admin" } })
  await storage.setItem(userLong, "long-user", { ttl: 60, metadata: { kind: "hashed" } })
  await storage.setItem(otherPlain, "keep-plain", { ttl: 60, metadata: { role: "member" } })
  await storage.setItem(otherLong, "keep-long", { ttl: 60, metadata: { kind: "hashed-keep" } })
  await writeFile(join(base, orphanHash), "orphan")
  await writeFile(join(base, "notes.txt"), "stray")

  const otherPlainDigest = createHash("sha256").update(otherPlain).digest("hex")
  const otherLongDigest = createHash("sha256").update(otherLong).digest("hex")
  const expectedOtherDigests = [otherPlainDigest, otherLongDigest].sort()

  await storage.clear("user:")

  expect((await storage.getKeys()).sort()).toEqual([otherLong, otherPlain].sort())
  await expect(storage.getItem(userPlain)).resolves.toBeNull()
  await expect(storage.getItem(userWithSidecars)).resolves.toBeNull()
  await expect(storage.getItem(userLong)).resolves.toBeNull()
  await expect(storage.getItem(otherPlain)).resolves.toBe("keep-plain")
  await expect(storage.getItem(otherLong)).resolves.toBe("keep-long")
  expect((await storage.listKeys({ limit: 10 })).details?.get(otherLong)?.metadata).toEqual({ kind: "hashed-keep" })
  expect(await readdir(keysDir)).toEqual([otherLongDigest])
  expect((await readdir(expiresDir)).sort()).toEqual(expectedOtherDigests)
  expect((await readdir(metadataDir)).sort()).toEqual(expectedOtherDigests)
  expect(await readdir(base)).toContain(orphanHash)
  expect(await readdir(base)).toContain("notes.txt")

  await storage.clear()

  await expect(storage.getKeys()).resolves.toEqual([])
  expect(await readdir(keysDir)).toEqual([])
  expect(await readdir(expiresDir)).toEqual([])
  expect(await readdir(metadataDir)).toEqual([])
  expect(await readdir(base)).toContain(orphanHash)
  expect(await readdir(base)).toContain("notes.txt")

  await storage.setItem("after:clear", "works")
  await expect(storage.getItem("after:clear")).resolves.toBe("works")
})

it("falls back to recursive removal when clear encounters a nested directory inside the store root", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-clear-nested-dir-")
  await storage.setItem("user:file", "value")
  await mkdir(join(base, "key-user%3Anested", "deep"), { recursive: true })
  await writeFile(join(base, "key-user%3Anested", "deep", "child.txt"), "nested")
  await mkdir(join(base, "key-other%3Anested", "deep"), { recursive: true })
  await writeFile(join(base, "key-other%3Anested", "deep", "keep.txt"), "keep")
  await mkdir(join(base, "stray-dir"), { recursive: true })
  await writeFile(join(base, "stray-dir", "keep.txt"), "stray")

  await storage.clear("user:")

  const afterPrefix = await readdir(base)
  expect(afterPrefix).not.toContain("key-user%3Afile")
  expect(afterPrefix).not.toContain("key-user%3Anested")
  expect(afterPrefix).toContain("key-other%3Anested")
  expect(afterPrefix).toContain("stray-dir")

  await storage.clear()

  const afterFull = await readdir(base)
  expect(afterFull).not.toContain("key-other%3Anested")
  expect(afterFull).toContain("stray-dir")
  expect(afterFull).toContain(".unstorage-tmp-vitehub-flat-v1")
})

it("clears plain keys cleanly when no sidecar directories exist", async () => {
  const { base, storage } = await fsLiteStore("vitehub-kv-clear-no-sidecars-")
  const layout = join(base, ".unstorage-tmp-vitehub-flat-v1")
  for (let index = 0; index < 40; index++) {
    await storage.setItem(index % 2 === 0 ? `user:${index}` : `other:${index}`, `v-${index}`)
  }
  const layoutEntries = await readdir(layout)
  expect(layoutEntries).not.toContain("expires")
  expect(layoutEntries).not.toContain("metadata")
  expect(layoutEntries).not.toContain("keys")

  await storage.clear("user:")
  expect((await storage.getKeys()).every(key => key.startsWith("other:"))).toBe(true)
  expect(await storage.getKeys()).toHaveLength(20)

  await storage.clear()
  await expect(storage.getKeys()).resolves.toEqual([])
  await storage.setItem("reused", "ok")
  await expect(storage.getItem("reused")).resolves.toBe("ok")
})
