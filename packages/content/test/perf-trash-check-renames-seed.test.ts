import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"

import { parseContentFiles } from "../src/check.ts"
import { documents } from "../src/collections.ts"
import { createContentCollections } from "../src/collections-runtime.ts"
import { pendingRenames } from "../src/renames.ts"
import { createContentTrash } from "../src/trash.ts"
import { createHistoryWorkspace } from "./support/workspace.ts"

import type { ContentTrashEntry } from "../src/trash.ts"

const sha256Hex = (text: string) => createHash("sha256").update(text).digest("hex")

describe("10WH trash direct lookups and bounded reads", () => {
  function createMockTrash(options: {
    rawFiles: Record<string, string>
    draftPaths?: string[]
  }) {
    const files = new Map(Object.entries(options.rawFiles).map(([path, text]) => [path, sha256Hex(text)]))
    const draft = new Map((options.draftPaths ?? []).map(path => [path, "digest"]))
    const reads: string[] = []
    const preloads: string[][] = []
    const commits: Array<{ delete?: string[], put?: Record<string, unknown>, message?: string }> = []
    const revision = { id: "trash-1", ref: "trash", createdAt: "2026-12-01T00:00:00.000Z", message: "" }
    const trash = createContentTrash({
      workspace: "test",
      supported: async () => true,
      history: async () => ({
        head: async () => revision,
        commit: async (input: { changes?: { delete?: string[], put?: Record<string, unknown> }, message?: string }) => {
          commits.push({ delete: input.changes?.delete, put: input.changes?.put, message: input.message })
          return revision
        },
      }) as never,
      open: async () => ({
        files,
        async preload(paths: readonly string[]) {
          preloads.push([...paths])
        },
        async read(path: string) {
          reads.push(path)
          return options.rawFiles[path]!
        },
      }),
      draftFiles: async () => draft,
    })
    return { trash, reads, preloads, commits }
  }

  function trashJson(entry: ContentTrashEntry): string {
    return `${JSON.stringify(entry, null, 2)}\n`
  }

  const entryA: ContentTrashEntry = { collection: "posts", id: "a", path: "posts/a.md", revision: "rev-a", removedAt: "2026-12-01T00:00:00.000Z", published: true }
  const entryB: ContentTrashEntry = { collection: "posts", id: "b", path: "posts/b.md", revision: "rev-b", removedAt: "2026-12-02T00:00:00.000Z", published: false }
  const entryC: ContentTrashEntry = { collection: "posts", id: "c", path: "posts/c.md", revision: "rev-c", removedAt: "2026-12-03T00:00:00.000Z", published: true }

  it("performs O(1) reads on forgetPath, forget, and entry and handles corrupt trash files safely", async () => {
    const { trash, reads, commits } = createMockTrash({
      rawFiles: {
        "posts/a.md.trash": trashJson(entryA),
        "posts/b.md.trash": trashJson(entryB),
        "posts/corrupt.md.trash": "{not valid json",
        "posts/mismatch.md.trash": trashJson({ ...entryC, path: "posts/other.md" }),
        "notes.txt": "ignore me",
      },
      draftPaths: ["posts/b.md"],
    })

    await trash.forgetPath("posts/missing.md")
    expect(reads).toEqual([])
    expect(commits).toEqual([])

    await trash.forgetPath("posts/corrupt.md")
    expect(reads).toEqual(["posts/corrupt.md.trash"])
    expect(commits).toEqual([])

    reads.length = 0
    await trash.forgetPath("posts/mismatch.md")
    expect(reads).toEqual(["posts/mismatch.md.trash"])
    expect(commits).toEqual([])

    reads.length = 0
    await trash.forgetPath("posts/a.md")
    expect(reads).toEqual(["posts/a.md.trash"])
    expect(commits).toEqual([{ delete: ["posts/a.md.trash"], put: {}, message: "Drop posts/a.md from the trash" }])

    reads.length = 0
    commits.length = 0
    await trash.forget([{ ...entryA, removedAt: "2026-11-01T00:00:00.000Z" }])
    expect(reads).toEqual(["posts/a.md.trash"])
    expect(commits).toEqual([])

    reads.length = 0
    await trash.forget([entryA])
    expect(reads).toEqual(["posts/a.md.trash"])
    expect(commits).toHaveLength(1)

    reads.length = 0
    await expect(trash.entry("posts", "b", undefined, "posts/b.md")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
    await expect(trash.entry("posts", "missing", undefined, "posts/missing.md")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
    expect(reads).toEqual([])

    await expect(trash.entry("posts", "corrupt", undefined, "posts/corrupt.md")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
    expect(reads).toEqual(["posts/corrupt.md.trash"])

    reads.length = 0
    expect(await trash.entry("posts", "a", undefined, "posts/a.md")).toEqual(entryA)
    expect(reads).toEqual(["posts/a.md.trash"])
  })

  it("filters draft paths and non-.trash files before preloading and reading in list()", async () => {
    const { trash, reads, preloads } = createMockTrash({
      rawFiles: {
        "posts/a.md.trash": trashJson(entryA),
        "posts/b.md.trash": trashJson(entryB),
        "posts/c.md.trash": trashJson(entryC),
        "posts/corrupt.md.trash": "not-json",
        "readme.md": "not a trash file",
      },
      draftPaths: ["posts/b.md"],
    })

    const listed = await trash.list("posts")
    expect(listed).toEqual([entryA, entryC])
    expect(preloads).toEqual([["posts/a.md.trash", "posts/c.md.trash", "posts/corrupt.md.trash"]])
    expect(reads).toEqual(["posts/a.md.trash", "posts/c.md.trash", "posts/corrupt.md.trash"])
  })
})

describe("10WH parseContentFiles divide-and-conquer error isolation", () => {
  const validDoc = (i: number) => `---\ntitle: Document ${i}\n---\nBody ${i}\n`
  const brokenDoc = "---\ntitle: [unclosed\n---\nBody\n"

  it("isolates first or all failing files in O(log N) parses while preserving file order", async () => {
    const files = Array.from({ length: 32 }, (_, i) => ({
      key: `doc-${String(i).padStart(2, "0")}.md`,
      path: `doc-${String(i).padStart(2, "0")}.md`,
      content: i === 5 || i === 22 ? brokenDoc : validDoc(i),
    }))

    let calls = 0
    const counter = { name: "counter", setup() { calls++ } }

    const firstOnly = await parseContentFiles("docs", files, {}, { plugins: [counter] }, false)
    expect(firstOnly.failures.map(f => f.path)).toEqual(["doc-05.md"])
    expect(firstOnly.commit).toBeUndefined()
    expect(calls).toBeLessThan(15)

    calls = 0
    const allFailures = await parseContentFiles("docs", files, {}, { plugins: [counter] }, true)
    expect(allFailures.failures.map(f => f.path)).toEqual(["doc-05.md", "doc-22.md"])
    expect(allFailures.commit?.items).toHaveLength(30)
    expect(calls).toBeLessThan(25)
  })

  it("falls back to source-level failure on cross-file collision when every file parses individually", async () => {
    const files = Array.from({ length: 16 }, (_, i) => ({
      key: `doc-${String(i).padStart(2, "0")}.md`,
      path: `doc-${String(i).padStart(2, "0")}.md`,
      content: validDoc(i),
    }))

    let calls = 0
    const collisionPlugin = {
      name: "collision",
      setup(ctx: { hooks: { hook: (name: string, fn: (arg: { file?: { meta?: { key?: string } } }) => void) => void } }) {
        calls++
        const seen = new Set<string>()
        ctx.hooks.hook("file:parsed", (payload) => {
          const key = payload?.file?.meta?.key ?? ""
          seen.add(key)
          if (seen.has("docs/doc-02.md") && seen.has("docs/doc-13.md")) {
            throw new Error("Cross-file duplicate slug")
          }
        })
      },
    }

    const result = await parseContentFiles("docs", files, {}, { plugins: [collisionPlugin as never] }, true)
    expect(result.commit).toBeUndefined()
    expect(result.failures).toEqual([{ path: "", message: "Cross-file duplicate slug" }])
    expect(calls).toBeLessThan(10)
  })
})

describe("10WH pendingRenames linear reverse-map semantics", () => {
  it("handles same-revision chains without chaining, swaps, duplicates, removes, and multi-step chains", async () => {
    const revisions = [
      {
        metadata: {
          content: {
            action: "rename",
            documents: [
              { collection: "posts", id: "b", renamedFrom: "a" },
              { collection: "posts", id: "a", renamedFrom: "old-a" },
              { collection: "posts", id: "swap-1", renamedFrom: "swap-2" },
              { collection: "posts", id: "swap-2", renamedFrom: "swap-1" },
              { collection: "posts", id: "dup-save" },
              { collection: "posts", id: "dup-save", renamedFrom: "old-dup-save" },
              { collection: "posts", id: "dup-rename", renamedFrom: "old-dup-rename" },
              { collection: "posts", id: "dup-rename", removed: true },
              { collection: "posts", id: "removed-doc", removed: true },
              { collection: "posts", id: "chain-end", renamedFrom: "chain-mid" },
            ],
          },
        },
      },
      {
        metadata: {
          content: {
            action: "rename",
            documents: [
              { collection: "posts", id: "swap-2", renamedFrom: "old-swap-1" },
              { collection: "posts", id: "removed-doc", renamedFrom: "old-removed" },
              { collection: "posts", id: "chain-mid", renamedFrom: "old-chain" },
              { collection: "posts", id: "a", renamedFrom: "old-b" },
            ],
          },
        },
      },
    ]

    const list = async () => ({ revisions, cursor: undefined })
    const added = ["a", "b", "swap-1", "swap-2", "dup-save", "dup-rename", "removed-doc", "chain-end"]
    const deleted = new Set(["old-a", "old-b", "old-swap-1", "old-dup-save", "old-dup-rename", "old-removed", "old-chain"])

    const result = await pendingRenames(list, "posts", undefined, undefined, added, deleted, 100)
    expect(Object.fromEntries([...result.entries()].sort())).toEqual({
      "a": "old-a",
      "b": "old-b",
      "chain-end": "old-chain",
      "dup-rename": "old-dup-rename",
      "swap-1": "old-swap-1",
    })
  })
})

describe("10WH updateSeed digest-skip/fallback and schedules.validate preload", { timeout: 30_000 }, () => {
  const fields = { title: z.string().min(1) }

  it("skips readFile for unchanged seed files with SHA-256 digests and falls back cleanly without digests", async () => {
    let omitDigests = false
    const reads: string[] = []
    let track = false
    const workspace = await createHistoryWorkspace({
      wrap(store) {
        const open = store.history.open.bind(store.history)
        store.history.open = async (id: string) => {
          const view = await open(id)
          return {
            ...view,
            list: async (prefix?: string, options?: { recursive?: boolean }) => {
              const items = await view.list(prefix, options)
              return omitDigests ? items.map(({ digest: _digest, ...rest }) => rest) : items
            },
            readFile: (async (path: string, options?: unknown) => {
              if (track) reads.push(path)
              return await view.readFile(path, options as never)
            }) as typeof view.readFile,
          }
        }
      },
    })

    const seed: Record<string, string> = {
      "pages/a.md": "---\ntitle: A\n---\nBody A\n",
      "pages/b.md": "---\ntitle: B\n---\nBody B\n",
      "pages/c.md": "---\ntitle: C\n---\nBody C\n",
    }
    const collections = { pages: documents({ path: "pages/*.md", fields, tenants: "override" }) }

    const first = createContentCollections({ workspace, collections, seed })
    await first.head("published")
    first.dispose()

    reads.length = 0
    track = true
    const second = createContentCollections({ workspace, collections, seed })
    await second.head("published")
    track = false
    expect(reads).toEqual([])
    second.dispose()

    reads.length = 0
    track = true
    const updatedSeed = { ...seed, "pages/b.md": "---\ntitle: B Updated\n---\nBody B\n" }
    const third = createContentCollections({ workspace, collections, seed: updatedSeed })
    await third.head("published")
    track = false
    expect(reads).toEqual(["pages/b.md"])
    expect((await third.collection("pages").get("b"))?.data.title).toBe("B Updated")
    third.dispose()

    omitDigests = true
    reads.length = 0
    track = true
    const fourth = createContentCollections({ workspace, collections, seed: { ...updatedSeed, "pages/c.md": "---\ntitle: C Updated\n---\nBody C\n" } })
    await fourth.head("published")
    track = false
    expect(reads.length).toBeGreaterThanOrEqual(3)
    expect((await fourth.collection("pages").get("c"))?.data.title).toBe("C Updated")
    fourth.dispose()
  })

  it("preloads draft paths and preserves invalid document order in schedules.validate()", async () => {
    const preloadCalls: string[][] = []
    const workspace = await createHistoryWorkspace({
      wrap(store) {
        const open = store.history.open.bind(store.history)
        store.history.open = async (id: string) => {
          const view = await open(id)
          return {
            ...view,
            preload: async (paths: readonly string[]) => {
              preloadCalls.push([...paths])
            },
          }
        }
      },
    })

    const files = openWorkspaceFiles(workspace as never, { mode: "write" })
    const docs: Record<string, string> = {
      "posts/p1.md": "---\ntitle: \"\"\n---\nInvalid 1\n",
      "posts/p2.md": "---\ntitle: Valid 2\n---\nValid 2\n",
      "posts/p3.md": "---\ntitle: \"\"\n---\nInvalid 3\n",
    }
    await files.history.commit({ ref: "draft", ifHead: null, changes: { put: docs }, message: "Seed drafts" })

    const runtime = createContentCollections({
      workspace,
      collections: { posts: documents({ path: "posts/*.md", fields }) },
    })
    try {
      const expectList = [
        { collection: "posts", id: "p1", digest: sha256Hex(docs["posts/p1.md"]!) },
        { collection: "posts", id: "p2", digest: sha256Hex(docs["posts/p2.md"]!) },
        { collection: "posts", id: "p3", digest: sha256Hex(docs["posts/p3.md"]!) },
      ]
      preloadCalls.length = 0
      const error = await runtime.schedule({ at: new Date(Date.now() + 3_600_000), expect: expectList }).catch((err: unknown) => err)
      expect(error).toMatchObject({
        code: "CONTENT_INVALID",
        details: {
          documents: [
            expect.objectContaining({ collection: "posts", id: "p1", path: "posts/p1.md" }),
            expect.objectContaining({ collection: "posts", id: "p3", path: "posts/p3.md" }),
          ],
        },
      })
      expect(preloadCalls).toEqual([["posts/p1.md", "posts/p2.md", "posts/p3.md"]])
    }
    finally {
      runtime.dispose()
    }
  })
})
