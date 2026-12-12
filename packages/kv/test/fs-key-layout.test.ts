import { createHash } from "node:crypto"
import { chmod, link, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, vi } from "vitest"

import { createHostedKVStorage } from "../src/runtime/hosted-storage.ts"

async function withStore(run: (storage: ReturnType<typeof createHostedKVStorage>, base: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), "vitehub-kv-layout-"))
  const storage = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  try {
    await run(storage, base)
  }
  finally {
    await storage.dispose()
    await rm(base, { force: true, recursive: true })
  }
}

it("reopens a completed layout without losing values or their expiries", () => withStore(async (storage, base) => {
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
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60_001)
  try {
    await expect(storage.getItem("theme")).resolves.toBeNull()
  }
  finally {
    clock.mockRestore()
  }
}))

it("keeps application keys separate from layout and temporary names", () => withStore(async (storage, base) => {
  const keys = [".unstorage-tmp-vitehub-layout-v1", ".unstorage-tmp-vitehub-layout-v1:lock", ".unstorage-tmp-1234", "key-.unstorage-tmp-vitehub-layout-v1"]
  for (const key of keys) {
    await expect(storage.getItem(key)).resolves.toBeNull()
    await storage.setItem(key, `value:${key}`)
    await expect(storage.setIfAbsentItem?.(key, "replacement")).resolves.toBe(false)
  }
  expect((await storage.getKeys()).sort()).toEqual([...keys].sort())
  expect((await storage.listKeys({ limit: 20 })).keys.sort()).toEqual([...keys].sort())
  await storage.dispose()
  const reopened = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  try {
    for (const key of keys) await expect(reopened.getItem(key)).resolves.toBe(`value:${key}`)
    await reopened.removeItem(keys[0]!)
    await expect(reopened.setIfAbsentItem?.(keys[0]!, "claimed")).resolves.toBe(true)
    await reopened.clear()
    await expect(reopened.getKeys()).resolves.toEqual([])
  }
  finally {
    await reopened.dispose()
  }
  const cleared = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  try {
    for (const key of keys) await expect(cleared.getItem(key)).resolves.toBeNull()
    await cleared.setItem(keys[0]!, "after clear")
    await expect(cleared.getKeys()).resolves.toEqual([keys[0]])
  }
  finally {
    await cleared.dispose()
  }
}))

it.skipIf(process.platform === "win32")("opens a writable store under a read-only parent", async () => {
  const parent = await mkdtemp(join(tmpdir(), "vitehub-kv-readonly-parent-"))
  const base = join(parent, "store")
  await mkdir(base)
  await chmod(parent, 0o555)
  const storage = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  try {
    await storage.setItem("signups:reset-at", 1)
    await storage.dispose()
    const reopened = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
    try {
      await expect(reopened.getItem("signups:reset-at")).resolves.toBe(1)
      await reopened.setItem("signups", 2)
    }
    finally {
      await reopened.dispose()
    }
  }
  finally {
    await storage.dispose()
    await chmod(parent, 0o755)
    await rm(parent, { force: true, recursive: true })
  }
})

it.each([
  ["signups", "signups:reset-at"],
  ["signups:reset-at", "signups"],
])("stores %s and then %s", (first, second) => withStore(async (storage) => {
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
}))

it("keeps a key with an escaped colon apart from a key with a colon", () => withStore(async (storage, base) => {
  await storage.setItem("a:b", "colon")
  await storage.setItem("a%3Ab", "percent")

  await expect(storage.getItem("a:b")).resolves.toBe("colon")
  await expect(storage.getItem("a%3Ab")).resolves.toBe("percent")
  expect((await storage.getKeys()).sort()).toEqual(["a%3Ab", "a:b"])
  expect((await readdir(base)).filter(name => !name.startsWith(".unstorage-tmp-vitehub-")).sort()).toEqual(["key-a%253Ab", "key-a%3Ab"])
}))

it("stores long keys under a hashed file name and cleans up the key record on delete and expiry", () => withStore(async (storage, base) => {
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
  try {
    await storage.setItem(long, "expiring", { ttl: 10 })
    expect(await readdir(keysDir)).toEqual([digest])
    clock.mockReturnValue(now + 10_001)
    await expect(storage.getItem(long)).resolves.toBeNull()
    expect(await readdir(keysDir)).toEqual([])
  }
  finally {
    clock.mockRestore()
  }
}))

it.skipIf(process.platform !== "win32")("reopens legacy Unicode filenames over 255 UTF-8 bytes", () => withStore(async (storage, base) => {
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
}))
