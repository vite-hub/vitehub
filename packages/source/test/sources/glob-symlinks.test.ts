import { mkdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

import { describe, expect, it } from "vitest"

import { tempRoot } from "../support/temp-root.ts"
import { glob } from "../../src/index.ts"

async function createRoot() {
  const root = await tempRoot("vitehub-source-glob-symlinks-", tmpdir())
  return root
}

describe("@vite-hub/source glob symbolic links", () => {
  it.each([
    ["the default options", {}],
    ["followSymlinks: false", { followSymlinks: false }],
    ["keyCache: false", { keyCache: false }],
  ])("rejects a file replaced by a symbolic link with %s", async (_name, options) => {
    const root = await createRoot()
    const outside = await createRoot()
    await writeFile(join(root, "doc.md"), "public")
    await writeFile(join(outside, "secret.md"), "secret")

    const docs = glob({ include: "**/*.md", ...options })
    const ctx = { rootDir: root }
    await expect(docs.getKeys(ctx)).resolves.toEqual(["doc.md"])

    await rm(join(root, "doc.md"))
    await symlink(join(outside, "secret.md"), join(root, "doc.md"))

    await expect(docs.getItem("doc.md", ctx)).rejects.toThrow("glob could not find")
    await expect(docs.getMeta?.("doc.md", ctx)).rejects.toThrow("glob could not find")
  })

  it.each([
    { cwd: ".", key: "docs/guide.md", error: "glob could not find" },
    { cwd: "docs", key: "guide.md", error: "glob cwd escapes the source root" },
  ])("rechecks directory links after reading metadata for $key", async ({ cwd, key, error }) => {
    const root = await createRoot()
    const outside = await createRoot()
    const dir = join(root, "docs")
    await mkdir(dir)
    await writeFile(join(dir, "guide.md"), "public")
    await writeFile(join(outside, "guide.md"), "secret")

    const docs = glob({ cwd, include: "**/*.md" })
    const ctx = { rootDir: root }
    await expect(docs.getMeta?.(key, ctx)).resolves.toBeDefined()

    await rm(dir, { recursive: true })
    await symlink(outside, dir, "dir")
    await expect(docs.getItem(key, ctx)).rejects.toThrow(error)
    await expect(docs.getMeta?.(key, ctx)).rejects.toThrow(error)
  })

  it("rejects a file whose parent directory becomes a symbolic link", async () => {
    const root = await createRoot()
    const outside = await createRoot()
    await mkdir(join(root, "docs"))
    await writeFile(join(root, "docs", "guide.md"), "public")
    await writeFile(join(outside, "guide.md"), "secret")

    const docs = glob({ include: "**/*.md" })
    const ctx = { rootDir: root }
    await expect(docs.getKeys(ctx)).resolves.toEqual(["docs/guide.md"])

    await rm(join(root, "docs"), { recursive: true })
    await symlink(outside, join(root, "docs"))

    await expect(docs.getItem("docs/guide.md", ctx)).rejects.toThrow("glob could not find")
    await expect(docs.getMeta?.("docs/guide.md", ctx)).rejects.toThrow("glob could not find")
  })

  it("rejects a file replaced by a dangling symbolic link", async () => {
    const root = await createRoot()
    await writeFile(join(root, "doc.md"), "public")

    const docs = glob({ include: "**/*.md" })
    const ctx = { rootDir: root }
    await expect(docs.getKeys(ctx)).resolves.toEqual(["doc.md"])

    await rm(join(root, "doc.md"))
    await symlink(join(root, "missing.md"), join(root, "doc.md"))

    await expect(docs.getItem("doc.md", ctx)).rejects.toThrow("glob could not find")
    await expect(docs.getMeta?.("doc.md", ctx)).rejects.toThrow("glob could not find")
  })

  it("rejects a symbolic link whose target stays inside the source root", async () => {
    const root = await createRoot()
    await writeFile(join(root, "doc.md"), "public")
    await writeFile(join(root, "target.md"), "target")

    const docs = glob({ include: "doc.md" })
    const ctx = { rootDir: root }
    await expect(docs.getKeys(ctx)).resolves.toEqual(["doc.md"])

    await rm(join(root, "doc.md"))
    await symlink(join(root, "target.md"), join(root, "doc.md"))

    await expect(docs.getItem("doc.md", ctx)).rejects.toThrow("glob could not find")
    await expect(docs.getMeta?.("doc.md", ctx)).rejects.toThrow("glob could not find")
  })

  it("rejects include patterns that select a parent path", async () => {
    const root = await createRoot()
    const outside = await createRoot()
    await writeFile(join(outside, "secret.md"), "secret")

    const include = relative(root, join(outside, "secret.md")).replaceAll("\\", "/")

    await expect(glob({ include }).getKeys({ rootDir: root }))
      .rejects.toThrow("Source path escapes the source root")
  })

  it("follows only root-confined symbolic links when followSymlinks is true", async () => {
    const root = await createRoot()
    const outside = await createRoot()
    await mkdir(join(root, "workspace"))
    await mkdir(join(root, "shared"))
    await writeFile(join(root, "shared", "inside.md"), "inside")
    await writeFile(join(outside, "outside.md"), "outside")
    await writeFile(join(root, "workspace", "replace-inside.md"), "public")
    await writeFile(join(root, "workspace", "replace-outside.md"), "public")
    await symlink(join(root, "shared", "inside.md"), join(root, "workspace", "inside.md"))
    await symlink(join(outside, "outside.md"), join(root, "workspace", "outside.md"))

    const docs = glob({ cwd: "workspace", followSymlinks: true, include: "**/*.md" })
    const ctx = { rootDir: root }

    await expect(docs.getKeys(ctx)).resolves.toEqual([
      "inside.md",
      "replace-inside.md",
      "replace-outside.md",
    ])

    await rm(join(root, "workspace", "replace-inside.md"))
    await rm(join(root, "workspace", "replace-outside.md"))
    await symlink(join(root, "shared", "inside.md"), join(root, "workspace", "replace-inside.md"))
    await symlink(join(outside, "outside.md"), join(root, "workspace", "replace-outside.md"))

    await expect(docs.getItem("inside.md", ctx)).resolves.toMatchObject({
      content: new TextEncoder().encode("inside"),
    })
    await expect(docs.getItem("replace-inside.md", ctx)).resolves.toMatchObject({
      content: new TextEncoder().encode("inside"),
    })
    await expect(docs.getMeta?.("replace-inside.md", ctx)).resolves.toMatchObject({
      digest: expect.any(String),
    })
    await expect(docs.getItem("replace-outside.md", ctx)).rejects.toThrow("glob could not find")
    await expect(docs.getMeta?.("replace-outside.md", ctx)).rejects.toThrow("glob could not find")
  })

  it("separates cached keys for different source roots with the same cwd", async () => {
    const root = await createRoot()
    const workspace = join(root, "workspace")
    await mkdir(workspace)
    await writeFile(join(root, "shared.md"), "shared")
    await symlink(join(root, "shared.md"), join(workspace, "linked.md"))

    const docs = glob({ cwd: workspace, followSymlinks: true, include: "**/*.md" })

    await expect(docs.getKeys({ rootDir: root })).resolves.toEqual(["linked.md"])
    await expect(docs.getKeys({ rootDir: workspace })).resolves.toEqual([])
  })

  it("rejects leaf symlink swaps after sibling reads", async () => {
    const root = await createRoot()
    const outside = await createRoot()
    await mkdir(join(root, "a", "b", "c"), { recursive: true })
    await writeFile(join(root, "a", "b", "c", "first.md"), "first")
    await writeFile(join(root, "a", "b", "c", "second.md"), "second")
    await writeFile(join(outside, "secret.md"), "secret")

    const docs = glob({ include: "**/*.md" })
    const ctx = { rootDir: root }
    await expect(docs.getKeys(ctx)).resolves.toEqual(["a/b/c/first.md", "a/b/c/second.md"])
    await expect(docs.getItem("a/b/c/first.md", ctx)).resolves.toMatchObject({
      content: new TextEncoder().encode("first"),
    })

    await rm(join(root, "a", "b", "c", "second.md"))
    await symlink(join(outside, "secret.md"), join(root, "a", "b", "c", "second.md"))

    await expect(docs.getItem("a/b/c/second.md", ctx)).rejects.toThrow("glob could not find")
    await expect(docs.getMeta?.("a/b/c/second.md", ctx)).rejects.toThrow("glob could not find")
  })

  it("refreshes keys on prepare and retries rejected cwd path resolution", async () => {
    const root = await createRoot()
    const outside = await createRoot()
    await writeFile(join(outside, "guide.md"), "secret")

    const missingCwd = glob({ cwd: "docs", include: "**/*.md" })
    const ctx = { rootDir: root }
    await expect(missingCwd.getKeys(ctx)).rejects.toMatchObject({ code: "SOURCE_GLOB_CWD_MISSING" })

    await mkdir(join(root, "docs", "nested"), { recursive: true })
    await writeFile(join(root, "docs", "nested", "guide.md"), "public")
    await expect(missingCwd.getKeys(ctx)).resolves.toEqual(["nested/guide.md"])
    await expect(missingCwd.getItem("nested/guide.md", ctx)).resolves.toMatchObject({
      content: new TextEncoder().encode("public"),
    })

    await rm(join(root, "docs", "nested"), { recursive: true })
    await symlink(outside, join(root, "docs", "nested"))
    await missingCwd.prepare?.(ctx)
    await expect(missingCwd.getKeys(ctx)).resolves.toEqual([])
    await expect(missingCwd.getItem("nested/guide.md", ctx)).rejects.toThrow("glob could not find")
  })

  it("validates many followSymlinks entries concurrently in sorted order while filtering escapes", async () => {
    const root = await createRoot()
    const outside = await createRoot()
    await mkdir(join(root, "workspace"), { recursive: true })
    await mkdir(join(root, "shared"), { recursive: true })

    for (let i = 0; i < 40; i++) {
      const name = `file-${String(i).padStart(2, "0")}.md`
      await writeFile(join(root, "workspace", name), `content-${i}`)
    }
    for (let i = 0; i < 10; i++) {
      const name = `inside-${String(i).padStart(2, "0")}.md`
      await writeFile(join(root, "shared", name), `inside-${i}`)
      await symlink(join(root, "shared", name), join(root, "workspace", name))
    }
    for (let i = 0; i < 10; i++) {
      const name = `escape-${String(i).padStart(2, "0")}.md`
      await writeFile(join(outside, name), `secret-${i}`)
      await symlink(join(outside, name), join(root, "workspace", name))
    }

    const docs = glob({ cwd: "workspace", followSymlinks: true, include: "**/*.md" })
    const ctx = { rootDir: root }
    const keys = await docs.getKeys(ctx)
    expect(keys).toHaveLength(50)
    expect(keys.some(k => k.startsWith("escape-"))).toBe(false)
    expect(keys).toEqual([...keys].sort((left, right) => left.localeCompare(right)))
    await expect(docs.getItem("inside-05.md", ctx)).resolves.toMatchObject({
      content: new TextEncoder().encode("inside-5"),
      metadata: { mtime: expect.any(Number) },
    })
  })
})
