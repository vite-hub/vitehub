import { afterEach, describe, expect, it } from "vitest"

import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"

afterEach(() => resetWorkspaceRegistry())

describe("memory Workspace directory writes", () => {
  it.each([false, true])("preserves a directory through the public API (populated: %s)", async (populated) => {
    registerWorkspace("directory-write", defineWorkspace({ store: { driver: "memory" } }))
    const fs = useWorkspaceFacade("directory-write", { mode: "write" }).fs
    await fs.mkdir("notes")
    if (populated) await fs.writeFile("notes/keep.md", "keep")

    await expect(fs.writeFile("notes", "replacement")).rejects.toThrow("Cannot write a file over directory")

    await expect(fs.stat("notes")).resolves.toMatchObject({ type: "directory" })
    if (populated) await expect(fs.readFile("notes/keep.md")).resolves.toBe("keep")
    await fs.writeFile("notes/new.md", "new")
    await expect(fs.readFile("notes/new.md")).resolves.toBe("new")
  })

  it.each(["writeFile", "writeFileConditional"] as const)("preserves directory targets in Store %s", async (operation) => {
    const store = createMemoryWorkspaceStore()
    await store.writeFile("notes/keep.md", { path: "notes/keep.md", content: "keep" })

    for (const path of ["notes", ""]) {
      const file = { path, content: "replacement" }
      const write = operation === "writeFile"
        ? store.writeFile(path, file)
        : store.writeFileConditional!(path, file, null)
      await expect(write).rejects.toThrow("Cannot write a file over directory")
      await expect(store.stat(path)).resolves.toMatchObject({ type: "directory" })
    }
    await expect(store.readFile("notes/keep.md")).resolves.toMatchObject({ content: "keep" })
  })
})

it("removes a single file only after checking its digest and preserves siblings", async () => {
  const store = createMemoryWorkspaceStore()
  for (const path of ["notes/a", "notes/ab"]) await store.writeFile(path, { path, content: "keep" })
  const digest = (await store.stat("notes/a"))!.digest!
  await expect(store.rm("notes/a", { ifDigest: "stale" })).rejects.toThrow()
  await store.rm("notes/a", { ifDigest: digest, recursive: true })
  expect(await store.stat("notes/a")).toBeUndefined()
  expect(await store.stat("notes/ab")).toMatchObject({ type: "file" })
  expect(await store.stat("notes")).toMatchObject({ type: "directory" })
})

it("removes descendants of raw file keys containing repeated separators", async () => {
  const store = createMemoryWorkspaceStore()
  for (const path of ["a//b", "a//b/c"]) await store.writeFile(path, { path, content: "draft" })
  await store.rm("a//b", { recursive: true })
  expect(await store.stat("a//b/c")).toBeUndefined()
})
