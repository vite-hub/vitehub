import { describe, expect, it } from "vitest"

import { useSource, files } from "../../src/index.ts"

describe("@vite-hub/source files()", () => {
  it("serves held files by path below base, without a file system", async () => {
    const docs = files({
      "../content/docs/index.md": "# Home\n",
      "../content/docs/guide/setup.md": "# Setup\n",
      "../content/docs/logo.png": new Uint8Array([1, 2]),
    }, { base: "../content/docs" })

    const reader = useSource(docs, { rootDir: "/does-not-exist" })
    await expect(reader.keys()).resolves.toEqual([undefined, ["guide/setup.md", "index.md", "logo.png"]])
    await expect(reader.read("guide/setup.md")).resolves.toEqual([undefined, "# Setup\n"])
    await expect(docs.getItem("index.md", { rootDir: "/" })).resolves.toMatchObject({ path: "index.md", mediaType: "text/markdown" })
    await expect(docs.getItem("logo.png", { rootDir: "/" })).resolves.toMatchObject({ mediaType: "image/png", content: new Uint8Array([1, 2]) })
  })

  it("loads relative import.meta.glob() entries only when their files are read", async () => {
    const loaded: string[] = []
    const docs = files({
      "./content/index.md": async () => (loaded.push("index.md"), "# Home\n"),
      "./content/logo.png": () => (loaded.push("logo.png"), new Uint8Array([1, 2])),
    })

    const reader = useSource(docs)
    await expect(reader.keys()).resolves.toEqual([undefined, ["content/index.md", "content/logo.png"]])
    expect(loaded).toEqual([])
    await expect(reader.read("content/index.md")).resolves.toEqual([undefined, "# Home\n"])
    await expect(docs.getItem("content/logo.png", { rootDir: "/" })).resolves.toMatchObject({ path: "content/logo.png", content: new Uint8Array([1, 2]) })
    expect(loaded).toEqual(["index.md", "logo.png"])
  })

  it("keeps held files intact when a caller edits its key list", async () => {
    const docs = files({ "b.md": "B", "a.md": "A" })
    const first = useSource(docs)
    const second = useSource(docs)
    const [, keys = []] = await first.keys()
    keys.splice(0, keys.length, "missing.md")

    await expect(first.keys()).resolves.toEqual([undefined, ["a.md", "b.md"]])
    await expect(second.keys()).resolves.toEqual([undefined, ["a.md", "b.md"]])
    await expect(second.exists("a.md")).resolves.toEqual([undefined, true])
    await expect(second.exists("missing.md")).resolves.toEqual([undefined, false])
    await expect(second.list()).resolves.toEqual([undefined, { items: [
      { key: "a.md", type: "file" },
      { key: "b.md", type: "file" },
    ], cursor: null }])
    await expect(second.items()).resolves.toMatchObject([undefined, [
      { key: "a.md", content: "A" },
      { key: "b.md", content: "B" },
    ]])
  })

  it("accepts relative glob keys with base, a trailing slash or backslashes", async () => {
    await expect(files({ "docs\\a.md": "a" }, { base: "docs/" }).getKeys({ rootDir: "/" })).resolves.toEqual(["a.md"])
    await expect(files({ "./docs/a.md": () => "a" }, { base: "./docs/" }).getKeys({ rootDir: "/" })).resolves.toEqual(["a.md"])
  })

  it("rejects paths outside base, unsafe paths, and duplicates", () => {
    expect(() => files({ "../other/a.md": "a" }, { base: "../docs" })).toThrow("does not start with base")
    expect(() => files({ "../a.md": "a" })).toThrow("Source path escapes the source root")
    expect(() => files({ "./../a.md": "a" })).toThrow("Source path escapes the source root")
    expect(() => files({ "./docs/../a.md": "a" })).toThrow("Source path escapes the source root")
    expect(() => files({ "./.git/config": "a" })).toThrow("Source path escapes the source root")
    expect(() => files({ "./docs/a.md": "a", "docs/a.md": "b" })).toThrow("two files")
    expect(() => files({ "docs/a.md": "a", "docs\\a.md": "b" }, { base: "docs" })).toThrow("two files")
  })

  it("fails to read a key it does not hold", async () => {
    await expect(files({ "a.md": "a" }).getItem("b.md", { rootDir: "/" })).rejects.toThrow("could not find")
  })
})
