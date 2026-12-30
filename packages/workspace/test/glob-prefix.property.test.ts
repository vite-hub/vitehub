import { execFile } from "node:child_process"
import { symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import fc from "fast-check"
import { Minimatch } from "minimatch"
import { afterEach, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createWorkspaceGlobMatcher } from "../src/core/glob.ts"
import { normalizeSafeWorkspacePattern, normalizeWorkspacePath } from "../src/core/path.ts"
import type { GlobOptions, WorkspaceEntry } from "../src/core/types.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { createVercelBlobWorkspaceStore } from "../src/providers/vercel/blob-store.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"
import { custom } from "../src/sources/custom.ts"
import { createLocalWorkspaceStore } from "../src/storage/local.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { tempDir } from "./support/temp.ts"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

type Globber = { glob(pattern: string | string[], options?: GlobOptions): Promise<WorkspaceEntry[]> }

const files = [
  "root.ts",
  "src/a.ts",
  "src/d1/a.ts",
  "src/d1/b.md",
  "src/d1/deep/c.ts",
  "src/d2/a.ts",
  "src/d3",
  "src/.hidden/a.ts",
  "docs/readme.md",
  "docs/src/d1/a.ts",
  "docs[1]/literal.md",
  "src/out/gen.ts",
  "src/nested/keep.ts",
  "src/nested/tmp/x.ts",
]

const segment = fc.constantFrom(
  "src", "d1", "d2", "d3", "deep", "docs", "docs[1]", ".hidden", "a.ts", "root.ts", "missing", "SRC", "D1", "link", "vendor", "out", "nested", "tmp",
  ".", "..", "", ".git", ".vitehub", "sources",
  "*", "**", "*.ts", "?1", "d[12]", "{d1,d2}", "{src,docs}", "{,d1}", "{**,a.ts}", "{d1/deep,d2}", "+(d1|d2)", "!(d1)", "@(src)", "d\\1",
)
const onePattern = fc.tuple(fc.constantFrom("", "", "", "/", "!", "#"), fc.array(segment, { minLength: 1, maxLength: 5 }), fc.constantFrom("", "", "/"))
  .map(([start, parts, end]) => `${start}${parts.join("/")}${end}`)
const patterns = fc.oneof(onePattern, fc.array(onePattern, { minLength: 1, maxLength: 3 }))
const cwds = fc.constantFrom(undefined, undefined, ".", "src", "src/d1/", "docs", "docs[1]", "src/d3", "missing", "vendor", "link", "src/out", "src/nested")

function fullWalkMatches(pattern: string | string[], cwd = ""): (path: string) => boolean {
  const folder = normalizeWorkspacePath(cwd === "." ? "" : cwd)
  const prefix = folder ? `${folder}/` : ""
  const matchers = pattern ? [pattern].flat().map(value => new Minimatch(normalizeWorkspacePath(value), { dot: true })) : undefined
  return path => path.startsWith(prefix) && (!matchers || matchers.some(matcher => matcher.match(path.slice(prefix.length))))
}

async function outcome(run: () => Promise<WorkspaceEntry[]>): Promise<unknown> {
  return await run().then(entries => entries.map(entry => entry.path), error => String(error))
}

async function expectFullWalkResult(store: Globber, pattern: string | string[], cwd: string | undefined, safePatterns = false): Promise<void> {
  const options = cwd === undefined ? undefined : { cwd }
  const actual = await outcome(() => store.glob(pattern, options))
  const matches = fullWalkMatches(pattern, cwd)
  const expected = await outcome(async () => {
    if (safePatterns) [pattern].flat().forEach(normalizeSafeWorkspacePattern)
    return (await store.glob("", options)).filter(entry => matches(entry.path))
  })
  expect(actual).toEqual(expected)
}

function stubVercelBlob(lists: string[] = []): string[] {
  vi.stubEnv("BLOB_STORE_ID", "test-store")
  const keys = files.map(path => `_vitehub/workspaces/test/docs/files/${path}`)
  vi.stubGlobal("__vitehubWorkspaceImportVercelBlobPeer", async () => ({
    async list({ prefix }: { prefix: string }) {
      lists.push(prefix)
      return { blobs: keys.filter(key => key.startsWith(prefix)).map(pathname => ({ pathname })) }
    },
  }))
  return lists
}

async function seededLocalStoreWithLinksAndIgnoredFolders(options: { ignore?: "git", locks?: "process" } = {}, directory?: string) {
  const root = directory ?? await tempDir("vitehub-glob-prefix-")
  const store = createLocalWorkspaceStore(root, options)
  for (const path of files) await store.writeFile(path, { path, content: path })
  await symlink(join(root, "src/d1"), join(root, "src/link"))
  await symlink(join(root, "src"), join(root, "link"))
  for (const [folder, rule] of [["", "src/out/"], ["src/nested", "tmp/"]] as const) {
    if (!folder && !options.ignore) continue
    await promisify(execFile)("git", ["init", "-q", join(root, folder)])
    await writeFile(join(root, folder, ".gitignore"), `${rule}\n`)
  }
  return store
}

describe("Workspace glob walks only the folder its patterns name", () => {
  it("matches the same paths as the full walk", () => {
    const path = fc.array(fc.constantFrom("src", "d1", "d2", "d3", "deep", "docs", ".hidden", "a.ts", "root.ts", "SRC", "x"), { minLength: 1, maxLength: 5 })
      .map(parts => parts.join("/"))
    fc.assert(fc.property(patterns, cwds, fc.array(path, { maxLength: 20 }), (pattern, cwd, paths) => {
      const { cwd: folder, root, matches } = createWorkspaceGlobMatcher(pattern, { cwd })
      expect(root === folder || root.startsWith(folder ? `${folder}/` : "")).toBe(true)
      expect([...files, ...paths].filter(matches)).toEqual([...files, ...paths].filter(fullWalkMatches(pattern, cwd)))
    }), propertyRuns())
  })

  it("returns the full walk's files from the Memory Store, bundled assets and Vercel Blob", async () => {
    const memory = createMemoryWorkspaceStore()
    for (const path of files) await memory.writeFile(path, { path, content: path })
    const assets = createWorkspaceAssets(Object.fromEntries(files.map(path => [path, { load: async () => path }])))
    stubVercelBlob()
    const blob = createVercelBlobWorkspaceStore({ driver: "vercel", prefix: "test" }, "docs")
    await fc.assert(fc.asyncProperty(patterns, cwds, async (pattern, cwd) => {
      await expectFullWalkResult(memory, pattern, cwd)
      await expectFullWalkResult(assets, pattern, cwd)
      await expectFullWalkResult(blob, pattern, cwd, true)
    }), propertyRuns())
  })

  it.each([undefined, "git"] as const)("returns the full walk's files from the Local Store, past symbolic links and names in another case (ignore: %s)", async (ignore) => {
    const store = await seededLocalStoreWithLinksAndIgnoredFolders({ ignore, locks: "process" })
    await fc.assert(fc.asyncProperty(patterns, cwds, async (pattern, cwd) => {
      await expectFullWalkResult(store, pattern, cwd)
    }), propertyRuns())
  }, 120_000)

  it("returns the full walk's files when the first glob materializes a lazy Source", async () => {
    const create = async () => {
      const workspace = createWorkspace({
        name: "glob-prefix",
        store: { driver: "memory" },
        sources: { vendor: custom({ mount: "vendor", materialize: "lazy", files: files.map(path => ({ path, content: path })) }) },
      })
      await workspace.writeFile("src/d1/a.ts", "local")
      await workspace.writeFile("docs/readme.md", "local")
      return workspace
    }
    await fc.assert(fc.asyncProperty(patterns, cwds, async (pattern, cwd) => {
      fc.pre(pattern !== "")
      const options = cwd === undefined ? undefined : { cwd }
      const actual = await outcome(async () => (await create()).glob(pattern, options))
      const matches = fullWalkMatches(pattern, cwd)
      const expected = await outcome(async () => (await (await create()).glob("**", options)).filter(entry => matches(entry.path)))
      expect(actual).toEqual(expected)
    }), propertyRuns())
  })

  it("keeps nested Git exclusions with default Local Store options", async () => {
    const store = await seededLocalStoreWithLinksAndIgnoredFolders()
    expect((await store.glob("**/*.ts")).map(entry => entry.path)).not.toContain("src/nested/tmp/x.ts")
    expect(await store.glob("src/nested/tmp/*.ts")).toEqual([])
    expect(await store.glob("tmp/*.ts", { cwd: "src/nested" })).toEqual([])
  })

  it("does not read Git metadata inside an ignored folder", async () => {
    const root = await tempDir("vitehub-glob-ignored-")
    const store = await seededLocalStoreWithLinksAndIgnoredFolders({ ignore: "git" }, root)
    await writeFile(join(root, "src/out/.git"), "invalid")
    expect(await store.glob("src/out/*.ts")).toEqual([])
  })

  it("lists one folder for a pattern that names it", async () => {
    const local = await seededLocalStoreWithLinksAndIgnoredFolders()
    const list = vi.spyOn(local, "list")
    expect((await local.glob("src/d1/*.ts")).map(entry => entry.path)).toEqual(["src/d1/a.ts"])
    expect((await local.glob(["d1/*.ts", "d1/deep/**"], { cwd: "src" })).map(entry => entry.path)).toEqual(["src/d1/a.ts", "src/d1/deep/c.ts"])
    expect((await local.glob("src/missing/*.ts"))).toEqual([])
    expect(list.mock.calls.map(([path]) => path)).toEqual(["src/d1", "src/d1"])

    const lists = stubVercelBlob()
    const blob = createVercelBlobWorkspaceStore({ driver: "vercel", prefix: "test" }, "docs")
    expect((await blob.glob("src/d1/*.ts")).map(entry => entry.path)).toEqual(["src/d1/a.ts"])
    expect(lists.filter(prefix => prefix.includes("/files/"))).toEqual(["_vitehub/workspaces/test/docs/files/src/d1/"])
  })
})
