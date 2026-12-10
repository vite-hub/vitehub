import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vitest"

const { readFile } = vi.hoisted(() => ({ readFile: vi.fn() }))

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  readFile.mockImplementation(actual.readFile)
  return { ...actual, default: { ...actual, readFile }, readFile }
})

const { createLocalWorkspaceStore } = await import("../src/storage/local.ts")

it("does not reparse unchanged Workspace metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-metadata-cache-"))
  try {
    const store = createLocalWorkspaceStore(root)
    await store.setMeta!("key", "value")
    readFile.mockClear()
    await expect(store.getMeta!("key")).resolves.toBe("value")
    readFile.mockClear()
    await expect(store.getMeta!("key")).resolves.toBe("value")
    expect(readFile).toHaveBeenCalledTimes(0)
    await store.setMeta!("next", "value")
    await expect(store.getMeta!("next")).resolves.toBe("value")
    expect(readFile).toHaveBeenCalledTimes(1)
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("returns the same frozen metadata object until the key is written again", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-metadata-frozen-"))
  try {
    const store = createLocalWorkspaceStore(root)
    await store.setMeta!("key", { items: { a: { digest: "one" } } })
    const first = await store.getMeta!("key")
    expect(await store.getMeta!("key")).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen((first as { items: { a: object } }).items.a)).toBe(true)
    await store.setMeta!("key", { items: { a: { digest: "two" } } })
    const next = await store.getMeta!("key")
    expect(next).not.toBe(first)
    expect(next).toEqual({ items: { a: { digest: "two" } } })
    expect(first).toEqual({ items: { a: { digest: "one" } } })
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})
