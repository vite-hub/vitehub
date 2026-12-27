import { symlink } from "node:fs/promises"
import { join, relative } from "node:path"

import { expect, it, onTestFinished } from "vitest"

import { fsLiteStore, openFsLite, tempDir } from "./fixtures/setup.ts"

it("does not report filesystem directories as stored keys", async () => {
  const { storage } = await fsLiteStore("vitehub-kv-existence-")
  await storage.setItem("team:member", { name: "Ada" })

  await expect(storage.hasItem("team:member")).resolves.toBe(true)
  await expect(storage.getItem("team")).resolves.toBeNull()
  await expect(storage.hasItem("team")).resolves.toBe(false)
  await expect(storage.hasItem("missing")).resolves.toBe(false)
  await expect(storage.hasItem("team:member:missing")).resolves.toBe(false)
  await expect(storage.getItem("team:member:missing")).resolves.toBeNull()

  await storage.setItem("empty", "")
  await expect(storage.hasItem("empty")).resolves.toBe(true)

  await storage.removeItem("team:member")
  await expect(storage.hasItem("team:member")).resolves.toBe(false)
  await expect(storage.hasItem("team")).resolves.toBe(false)
})

it("keeps a relative filesystem base after the working directory changes", async () => {
  const cwd = process.cwd()
  const base = await tempDir("vitehub-kv-relative-existence-")
  const storage = openFsLite(relative(cwd, base))
  onTestFinished(() => process.chdir(cwd))

  await storage.setItem("team:member", { name: "Ada" })
  process.chdir(base)

  await expect(storage.getItem("team:member")).resolves.toEqual({ name: "Ada" })
  await expect(storage.hasItem("team:member")).resolves.toBe(true)
  await expect(storage.hasItem("team")).resolves.toBe(false)
  await expect(storage.listKeys({ limit: 10 })).resolves.toEqual({ keys: ["team:member"] })
})

it("rejects filesystem read failures instead of returning them as stored values", async () => {
  const base = await tempDir(".kv-read-error-", import.meta.dirname)
  const storage = openFsLite(base)
  await symlink("key-loop", join(base, "key-loop"))
  await expect(storage.getItem("loop")).rejects.toMatchObject({ code: "ELOOP" })

  const value = { code: "ELOOP", message: "stored data" }
  await storage.setItem("record", value)
  await expect(storage.getItem("record")).resolves.toEqual(value)
})
