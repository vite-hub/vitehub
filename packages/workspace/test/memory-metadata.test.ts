import { describe, expect, it } from "vitest"

import { createMemoryWorkspaceStore, forkMemoryWorkspaceStore } from "../src/storage/memory.ts"

describe("Memory Store metadata isolation", () => {
  it.each([false, true])("detaches metadata on writes (conditional: %s)", async (conditional) => {
    const store = createMemoryWorkspaceStore()
    const metadata = { source: "docs", nested: { tags: ["original"] } }
    const file = { path: "doc.md", content: "content", metadata }
    if (conditional) await store.writeFileConditional!(file.path, file, null)
    else await store.writeFile(file.path, file)

    metadata.source = "other"
    metadata.nested.tags.push("changed")
    expect((await store.readFile(file.path))?.metadata).toEqual({ source: "docs", nested: { tags: ["original"] } })
  })

  it("detaches metadata returned by reads and traversals", async () => {
    const store = createMemoryWorkspaceStore()
    const metadata = { source: "docs", nested: { tags: ["original"] } }
    await store.writeFile("doc.md", { path: "doc.md", content: "content", metadata })
    const outputs = [
      (await store.readFile("doc.md"))?.metadata,
      (await store.stat("doc.md"))?.metadata,
      (await store.list())[0]?.metadata,
      (await store.glob("*.md"))[0]?.metadata,
      (await store.snapshot()).entries["doc.md"]?.metadata,
    ]
    for (const output of outputs) {
      output!.source = 123
      output!.cycle = output
      ;(output!.nested as { tags: string[] }).tags.push("changed")
    }
    expect((await store.readFile("doc.md"))?.metadata).toEqual(metadata)
    expect((await store.stat("doc.md"))?.metadata).toEqual(metadata)
  })

  it("accepts nested URL metadata that the local Store persists as text", async () => {
    const store = createMemoryWorkspaceStore()
    await store.setMeta!("app:source", { url: new URL("https://example.com/docs") })
    expect(await store.getMeta!("app:source")).toEqual({ url: "https://example.com/docs" })
  })

  it("detaches Store metadata on writes and reads", async () => {
    const store = createMemoryWorkspaceStore()
    const state = { configHash: "a", paths: { "doc.md": { digest: "1" } } }
    await store.setMeta!("sync", state)
    state.paths["doc.md"].digest = "2"

    const read = await store.getMeta!("sync") as typeof state
    read.configHash = "b"

    expect(await store.getMeta!("sync")).toEqual({ configHash: "a", paths: { "doc.md": { digest: "1" } } })
  })

  it("deletes a metadata key set to undefined and keeps null", async () => {
    const store = createMemoryWorkspaceStore()
    await store.setMeta!("cursor", "a")
    await store.setMeta!("cursor", undefined)
    await expect(store.getMeta!("cursor")).resolves.toBeUndefined()
    await store.setMeta!("cursor", null)
    await expect(store.getMeta!("cursor")).resolves.toBeNull()
  })
})

it("keeps the files and metadata of a fork apart from its source", async () => {
  const source = createMemoryWorkspaceStore()
  await source.writeFile("docs/a.txt", { path: "docs/a.txt", content: new Uint8Array([1, 2]), metadata: { tags: ["old"] } })
  await source.writeFile("docs/b.txt", { path: "docs/b.txt", content: "b" })
  await source.setMeta!("state", { step: 1 })

  const fork = forkMemoryWorkspaceStore(source)
  await fork.writeFile("docs/a.txt", { path: "docs/a.txt", content: "changed", metadata: { tags: ["new"] } })
  await fork.rm("docs/b.txt")
  await fork.setMeta!("state", { step: 2 })
  await source.writeFile("docs/c.txt", { path: "docs/c.txt", content: "c" })

  expect(await source.readFile("docs/a.txt")).toMatchObject({ content: new Uint8Array([1, 2]), metadata: { tags: ["old"] } })
  expect(await source.getMeta!("state")).toEqual({ step: 1 })
  expect((await source.list("docs")).map(entry => entry.path)).toEqual(["docs/a.txt", "docs/b.txt", "docs/c.txt"])
  expect((await fork.list("docs")).map(entry => entry.path)).toEqual(["docs/a.txt"])
})
