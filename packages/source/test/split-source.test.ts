import { describe, expect, it, vi } from "vitest"

import { useSource, defineSource, splitSource, file, glob } from "../src/index.ts"

import type { SourceContext } from "../src/index.ts"

const docs = defineSource({
  name: "docs",
  async getKeys() {
    return ["bars.md", "empty.md"]
  },
  async getItem(key: string) {
    return {
      key,
      path: `docs/${key}`,
      content: key === "bars.md" ? "## Bars\none\n## Lines\ntwo" : "no sections",
    }
  },
})

function sections(content: string) {
  return content.split(/^## /m).slice(1).map((part) => {
    const [title = "", ...body] = part.split("\n")
    return { key: title.toLowerCase(), data: { title, body: body.join("\n").trim() } }
  })
}

describe("splitSource()", () => {
  it("reuses cached glob parents when enumerating parts again", async () => {
    const getItem = vi.fn(async (key: string) => ({ key, content: "docs" }))
    const source = { ...glob("*.md"), async getKeys() { return ["a.md"] }, getItem }
    const parts = splitSource({ source, split: () => [{ key: "intro", content: "docs" }] })
    const ctx = { rootDir: "/" }
    expect(await parts.getKeys(ctx)).toEqual(["a.md#intro"])
    expect(await parts.getItems(ctx)).toHaveLength(1)
    expect(getItem).toHaveBeenCalledTimes(1)
  })

  it("keeps split parts and metadata checks within each reader's revision", async () => {
    let revision = "old"
    const source = defineSource({
      name: "revisions",
      async resolveRevision() { return { id: revision, immutable: true } },
      async getKeys() { return ["entry"] },
      async getItem(key: string, ctx: SourceContext) {
        return { key, content: ctx.revision!.id }
      },
      async getMeta(_key: string, ctx: SourceContext) {
        return { revision: ctx.revision!.id }
      },
    })
    const split = vi.fn((item: { content: string }) => [{ key: item.content, content: item.content }])
    const definition = splitSource({ source, split })
    const oldReader = useSource(definition)
    await expect(oldReader.keys()).resolves.toEqual([undefined, ["entry#old"]])

    revision = "new"
    const newReader = useSource(definition)
    await expect(newReader.meta("entry#new")).resolves.toEqual([undefined, { revision: "new" }])
    await expect(newReader.items()).resolves.toEqual([undefined, [{ key: "entry#new", content: "new" }]])
    await expect(newReader.get("entry#new")).resolves.toEqual([undefined, { key: "entry#new", content: "new" }])
    await expect(oldReader.get("entry#old")).resolves.toEqual([undefined, { key: "entry#old", content: "old" }])
    await expect(oldReader.meta("entry#new")).resolves.toMatchObject([{ why: expect.stringContaining("could not find") }, undefined])
    expect(split).toHaveBeenCalledTimes(2)
  })

  it("does not reuse a failed split when opening another reader", async () => {
    const split = vi.fn<() => Promise<{ key: string, content: string }[]>>()
      .mockRejectedValueOnce(new Error("split failed"))
      .mockResolvedValue([{ key: "part", content: "recovered" }])
    const definition = splitSource({ source: docs, split })

    await expect(useSource(definition).get("bars.md#part")).resolves.toMatchObject([{ code: "SOURCE_FAILED", cause: { message: "split failed" } }, undefined])
    await expect(useSource(definition).get("bars.md#part")).resolves.toMatchObject([undefined, { content: "recovered" }])
    expect(split).toHaveBeenCalledTimes(2)
  })

  it("lists one item per part, keyed by the parent key and the part key", async () => {
    const reader = useSource(splitSource({
      source: docs,
      split: item => sections(String(item.content)),
    }))

    await expect(reader.keys()).resolves.toEqual([undefined, ["bars.md#bars", "bars.md#lines"]])
    await expect(reader.items()).resolves.toEqual([undefined, [
      { key: "bars.md#bars", path: "docs/bars.md", data: { title: "Bars", body: "one" } },
      { key: "bars.md#lines", path: "docs/bars.md", data: { title: "Lines", body: "two" } },
    ]])
    await expect(reader.get("bars.md#lines")).resolves.toEqual([undefined, {
      key: "bars.md#lines",
      path: "docs/bars.md",
      data: { title: "Lines", body: "two" },
    }])
  })

  it("keeps row order and scopes repeated row keys to the full parent key", async () => {
    const parents = ["z#data.csv", "a.csv"]
    const rows = Array.from({ length: 10_000 }, (_, i) => String(10_000 - i))
    const reader = useSource(splitSource({
      source: defineSource({
        name: "tables",
        async getKeys() { return parents },
        async getItem(key: string) { return { key } },
        async getMeta(key: string) { return { table: key } },
      }),
      split: item => rows.map(key => ({ key, content: item.key })),
    }))

    await expect(reader.keys()).resolves.toEqual([undefined, parents.flatMap(parent => rows.map(row => `${parent}#${row}`))])
    await expect(reader.read("a.csv#1")).resolves.toEqual([undefined, "a.csv"])
    await expect(reader.read("z#data.csv#1")).resolves.toEqual([undefined, "z#data.csv"])
    await expect(reader.meta("z#data.csv#1")).resolves.toEqual([undefined, { table: "z#data.csv" }])
    await expect(reader.get("a.csv#0")).resolves.toMatchObject([{ code: "SOURCE_FAILED" }, undefined])
  })

  it("reads only the parent item for one part", async () => {
    const getItem = vi.fn(docs.getItem)
    const reader = useSource(splitSource({
      source: { ...docs, getItem },
      split: item => sections(String(item.content)),
    }))

    await reader.get("bars.md#bars")
    expect(getItem).toHaveBeenCalledOnce()
    expect(getItem.mock.calls[0]?.[0]).toBe("bars.md")
  })

  it("shares one parent read across concurrent sections and later listings", async () => {
    const getItem = vi.fn(docs.getItem)
    const reader = useSource(splitSource({
      source: { ...docs, getItem },
      split: item => sections(String(item.content)).map(part => ({ key: part.key, content: part.data.body })),
    }))

    await expect(Promise.all([reader.read("bars.md#bars"), reader.read("bars.md#lines")])).resolves.toEqual([
      [undefined, "one"],
      [undefined, "two"],
    ])
    await expect(reader.keys()).resolves.toEqual([undefined, ["bars.md#bars", "bars.md#lines"]])
    await expect(reader.read("bars.md#bars")).resolves.toEqual([undefined, "one"])
    expect(getItem.mock.calls.map(([key]) => key)).toEqual(["bars.md", "empty.md"])
  })

  it("can retry a failed parent read in the same reader", async () => {
    const getItem = vi.fn(docs.getItem).mockRejectedValueOnce(new Error("offline"))
    const reader = useSource(splitSource({
      source: { ...docs, getItem },
      split: item => sections(String(item.content)),
    }))

    await expect(reader.get("bars.md#bars")).resolves.toMatchObject([{ cause: { message: "offline" } }, undefined])
    await expect(reader.get("bars.md#bars")).resolves.toMatchObject([undefined, { key: "bars.md#bars" }])
  })

  it("preserves parent metadata and delegates composite metadata lookups", async () => {
    const getMeta = vi.fn(async () => ({ digest: "parent", shared: "parent" }))
    const source = defineSource({
      name: "metadata",
      async getKeys() { return ["entry"] },
      async getItem(key: string) {
        return { key, metadata: { shared: "parent", inherited: true } }
      },
      getMeta,
    })
    const reader = useSource(splitSource({
      source,
      split: () => [{ key: "part", metadata: { shared: "part" } }],
    }))

    await expect(reader.items()).resolves.toEqual([undefined, [{
      key: "entry#part",
      metadata: { shared: "part", inherited: true },
    }]])
    await expect(reader.meta("entry#part")).resolves.toEqual([undefined, { digest: "parent", shared: "parent" }])
    expect(getMeta).toHaveBeenCalledWith("entry", expect.any(Object))
    await expect(reader.meta("entry#missing")).resolves.toMatchObject([{ why: expect.stringContaining("could not find \"entry#missing\"") }, undefined])
    expect(getMeta).toHaveBeenCalledOnce()
  })

  it("does not split parent content for an uncached metadata lookup", async () => {
    const split = vi.fn(() => [{ key: "part" }])
    const getMeta = vi.fn(async () => ({ digest: "parent" }))
    const reader = useSource(splitSource({
      source: defineSource({
        name: "metadata-only",
        async getKeys() { return ["entry"] },
        async getItem(key: string) { return { key, content: "content" } },
        getMeta,
      }),
      split,
    }))

    await expect(reader.meta("entry#part")).resolves.toEqual([undefined, { digest: "parent" }])
    expect(split).not.toHaveBeenCalled()
    expect(getMeta).toHaveBeenCalledWith("entry", expect.any(Object))
  })

  it("keeps file methods when every part has content", async () => {
    const reader = useSource(splitSource({
      source: file({ workspacePath: "guide.md", content: "## Start\nHi\n## End\nBye" }),
      split: item => sections(String(item.content)).map(part => ({ key: part.key, content: part.data.body })),
    }))

    await expect(reader.keys()).resolves.toEqual([undefined, ["guide.md#start", "guide.md#end"]])
    await expect(reader.read("guide.md#end")).resolves.toEqual([undefined, "Bye"])
  })

  it("rejects part keys that are empty, contain #, or repeat", async () => {
    const reader = (keys: string[]) => useSource(splitSource({
      source: docs,
      split: item => item.key === "bars.md" ? keys.map(key => ({ key })) : [],
    }))

    await expect(reader([""]).items()).resolves.toMatchObject([{ why: expect.stringContaining("must be a non-empty string without \"#\"") }, undefined])
    await expect(reader(["a#b"]).items()).resolves.toMatchObject([{ why: expect.stringContaining("must be a non-empty string without \"#\"") }, undefined])
    await expect(reader(["a", "a"]).items()).resolves.toMatchObject([{ why: expect.stringContaining("returned the part key \"a\" twice") }, undefined])
  })

  it("names a missing part", async () => {
    const reader = useSource(splitSource({ source: docs, split: () => [] }))

    await expect(reader.get("bars.md#area")).resolves.toMatchObject([{ why: expect.stringContaining("could not find \"bars.md#area\"") }, undefined])
  })
})
