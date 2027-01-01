import { gzipSync } from "node:zlib"
import { afterEach, describe, expect, it, vi } from "vitest"

import { resetWorkspaceAssetsRegistry, setWorkspaceAssetsRegistry } from "../src/asset-registry.ts"
import { createMatchesAny, matchesAny } from "../src/core/glob.ts"
import { createWorkspaceWritePolicy, resolveWorkspaceAutoCommit } from "../src/core/rules.ts"
import { syncWorkspaceDefinition } from "../src/lifecycle.ts"
import { files as filesLoader } from "../src/loaders/files.ts"
import { custom } from "../src/sources/custom.ts"
import { readWorkspaceFileOwner } from "../src/sources/file-ownership.ts"
import { github } from "../src/sources/github.ts"
import { materializeWorkspaceSources, sourceSnapshotMetaKey } from "../src/sources/materialization.ts"
import { createLocalWorkspaceStore } from "../src/storage/local.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"

import { tempDir } from "./support/temp.ts"

import type { LoaderContext, WorkspaceAssets, WorkspaceFile, WorkspaceStore } from "../src/core/types.ts"

const pause = (ms = 2) => new Promise<void>(resolve => setTimeout(resolve, ms))

afterEach(() => {
  resetWorkspaceAssetsRegistry()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("compiled glob and write rule matchers", () => {
  it("matches dot files, globstars, negated patterns, braces, and empty patterns identically to matchesAny", () => {
    const patternSets: Array<string | string[] | undefined> = [
      undefined,
      "",
      [],
      "**",
      "docs/**",
      ["**/*.md", ".github/workflows/*.yml"],
      ["notes/{draft,final}.md", "packages/*/src/**/*.{ts,tsx}"],
      ["!*.tmp"],
      ["!docs/private/**"],
      ["#comment", "docs/*.md"],
    ]
    const paths = [
      "docs",
      "docs/readme.md",
      "docs/.hidden/note.md",
      "docs/private/secret.md",
      ".env",
      ".github/workflows/ci.yml",
      "notes/draft.md",
      "notes/final.md",
      "notes/other.md",
      "packages/core/src/nested/index.ts",
      "packages/core/src/nested/app.tsx",
      "scratch.tmp",
      "#comment",
      "/docs/readme.md/",
    ]

    for (const patterns of patternSets) {
      const compiled = createMatchesAny(patterns)
      for (const path of paths) {
        expect(compiled(path), `pattern=${JSON.stringify(patterns)} path=${path}`).toBe(matchesAny(path, patterns))
      }
    }
  })

  it("enforces dotfile, globstar directory, brace, and cascading rules via compiled matchers", () => {
    const policy = createWorkspaceWritePolicy({
      name: "compiled-rules",
      rules: {
        "**": { maxBytes: 100, write: false },
        "docs/**": { write: true },
        "docs/{a,b}.md": { maxBytes: 4 },
        ".github/**": { mediaType: "text/yaml", write: true },
      },
    })

    expect(() => policy.check({ content: "x", operation: "writeFile", path: ".env", workspace: "compiled-rules" })).toThrow("does not allow writeFile")
    expect(policy.check({ content: "ok", operation: "mkdir", path: "docs", workspace: "compiled-rules" }).rule?.pattern).toBe("docs/**")
    expect(policy.check({ content: "ok", operation: "writeFile", path: "docs/.hidden.md", workspace: "compiled-rules" }).rule?.pattern).toBe("docs/**")
    expect(policy.check({ content: "1234", operation: "writeFile", path: "docs/a.md", workspace: "compiled-rules" }).rule?.maxBytes).toBe(4)
    expect(() => policy.check({ content: "12345", operation: "writeFile", path: "docs/b.md", workspace: "compiled-rules" })).toThrow("limits writes to 4 bytes")
    expect(policy.check({ content: "name: ci\n", operation: "writeFile", path: ".github/workflows/ci.yml", workspace: "compiled-rules" }).mediaType).toBe("text/yaml")
    expect(() => policy.check({ content: "{}", operation: "writeFile", path: ".github/config.json", workspace: "compiled-rules" })).toThrow("does not allow media type application/json")

    expect(resolveWorkspaceAutoCommit({
      name: "compiled-rules",
      rules: {
        ".github/**": { commit: "ci: update workflows", write: true },
        "docs/**": { commit: true, write: true },
      },
    }, {
      entries: [
        { after: { type: "file" }, path: ".github/workflows/ci.yml", type: "modified" },
        { after: { type: "file" }, path: "docs/.hidden.md", type: "added" },
      ],
      to: "next",
    })).toEqual({
      message: "ci: update workflows",
      paths: [".github/workflows/ci.yml", "docs/.hidden.md"],
    })
  })

  it("filters github().subset() keys with precompiled sourceInclude patterns", async () => {
    const repoFiles: Record<string, string> = {
      ".github/workflows/ci.yml": "name: ci\n",
      "docs/guide.md": "# Guide\n",
      "docs/internal/secret.md": "# Secret\n",
      "src/index.ts": "export {}\n",
    }
    const blocks: Buffer[] = []
    for (const [path, value] of Object.entries(repoFiles)) {
      const content = Buffer.from(value)
      const header = Buffer.alloc(512)
      header.write(`archive-main/${path}`, 0, 100)
      header.write("0000644\0", 100, 8)
      header.write("0000000\0", 108, 8)
      header.write("0000000\0", 116, 8)
      header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, 12)
      header.write("00000000000\0", 136, 12)
      header.fill(" ", 148, 156)
      header.write("0", 156, 1)
      header.write("ustar\0", 257, 6)
      header.write("00", 263, 2)
      const checksum = [...header].reduce((sum, byte) => sum + byte, 0)
      header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8)
      blocks.push(header, content)
      const padding = (512 - (content.length % 512)) % 512
      if (padding) blocks.push(Buffer.alloc(padding))
    }
    blocks.push(Buffer.alloc(1024))
    const archive = gzipSync(Buffer.concat(blocks))

    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl.startsWith("https://codeload.github.com/")) {
        return new Response(archive, { status: 200 })
      }
      if (requestUrl.includes("/tarball/")) {
        return new Response(null, {
          headers: { location: "https://codeload.github.com/acme/app/legacy.tar.gz/abc123" },
          status: 302,
        })
      }
      if (requestUrl.includes("/repos/acme/app") && !requestUrl.includes("/commits/") && !requestUrl.includes("/git/trees/")) {
        return new Response(JSON.stringify({ default_branch: "main", full_name: "acme/app" }), { status: 200 })
      }
      if (requestUrl.includes("/commits/")) {
        return new Response(JSON.stringify({ sha: "abc123" }), { status: 200 })
      }
      return new Response("not found", { status: 404 })
    }))

    const source = github({
      auth: false,
      include: ["docs/*.md", ".github/**"],
      repo: "acme/app",
    })
    const sub = source.subset!(["**/*"])
    const keys = await sub.getKeys({ rootDir: process.cwd(), workspace: "gh-subset" })
    expect(keys).toEqual([".github/workflows/ci.yml", "docs/guide.md"])
  })
})

describe("files() loader compiled globs and bounded concurrency", () => {
  it("lets a build Source read files written for earlier keys", async () => {
    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "dependent-files",
      sources: {
        docs: custom({
          materialize: "build",
          mount: "docs",
          files: [
            { path: "first.md", content: "first" },
            { path: "second.md", content: ctx => ctx.workspaceFiles!.readFile("docs/first.md", { encoding: "utf8" }) },
          ],
        }),
      },
    }, store)
    await expect(store.readFile("docs/second.md")).resolves.toMatchObject({ content: "first" })
  })

  it("loads matching items with bounded concurrency, preserves transform order, and handles duplicate target paths", async () => {
    const store = createMemoryWorkspaceStore()
    const keys = Array.from({ length: 24 }, (_, i) => i % 6 === 0 ? `skip/file-${i}.md` : `docs/file-${String(i).padStart(2, "0")}.md`)
    keys.push("docs/dup-a.md", "docs/dup-b.md", "docs/.hidden.md")

    let activeReads = 0
    let maxActiveReads = 0
    const transformOrder: string[] = []
    const loader = filesLoader({
      include: ["docs/**/*.md"],
      exclude: ["skip/**"],
      async transform(item) {
        if (item.key === "docs/dup-b.md") {
          await expect(store.readFile("docs/merged.md")).resolves.toMatchObject({ content: "from:docs/dup-a.md" })
        }
        transformOrder.push(item.key)
        if (item.key === "docs/dup-a.md" || item.key === "docs/dup-b.md") {
          return { ...item, path: "docs/merged.md", content: `from:${item.key}` }
        }
        return item
      },
    })

    const ctx: LoaderContext = {
      workspace: "loader-perf",
      rootDir: process.cwd(),
      sources: [{
        independentReads: true,
        key: "docs",
        async getKeys() { return keys },
        async getItem(key) {
          activeReads++
          maxActiveReads = Math.max(maxActiveReads, activeReads)
          await pause(2)
          activeReads--
          return { key, path: key, content: `body:${key}` }
        },
      }],
      store,
      parseData: async input => input.data,
      generateDigest: input => JSON.stringify(input),
      logger: console,
    }

    await loader.load(ctx)

    expect(maxActiveReads).toBeGreaterThan(1)
    expect(maxActiveReads).toBeLessThanOrEqual(16)
    expect(transformOrder).toEqual(keys.filter(key => !key.startsWith("skip/")))
    await expect(store.readFile("docs/merged.md")).resolves.toMatchObject({ content: "from:docs/dup-b.md" })
    await expect(store.readFile("docs/.hidden.md")).resolves.toMatchObject({ content: "body:docs/.hidden.md" })
    await expect(store.readFile("skip/file-0.md")).resolves.toBeUndefined()
  })
})

describe("batched materialization incremental listing, concurrency, conflicts, and abort", () => {
  function createBatchTrackingStore() {
    const base = createMemoryWorkspaceStore()
    let listCalls = 0
    let statCalls = 0
    let activeStats = 0
    let maxActiveStats = 0
    let writeFilesCalls = 0
    let onWriteFilesBatch: ((batchIndex: number) => Promise<void>) | undefined

    const origList = base.list.bind(base)
    const origStat = base.stat.bind(base)
    const origWriteFile = base.writeFile.bind(base)
    const origSetMeta = base.setMeta!.bind(base)

    const store: WorkspaceStore = Object.assign(base, {
      async list(prefix?: string, options?: { recursive?: boolean }) {
        listCalls++
        return await origList(prefix, options)
      },
      async stat(path: string) {
        statCalls++
        activeStats++
        maxActiveStats = Math.max(maxActiveStats, activeStats)
        await pause(1)
        activeStats--
        return await origStat(path)
      },
      async writeFiles(files: readonly WorkspaceFile[], meta?: Readonly<Record<string, unknown>>, onWrite?: (path: string) => void) {
        const batchIndex = writeFilesCalls++
        for (const file of files) {
          await origWriteFile(file.path, file)
          onWrite?.(file.path)
        }
        if (meta) {
          for (const [key, value] of Object.entries(meta)) await origSetMeta(key, value)
        }
        await onWriteFilesBatch?.(batchIndex)
      },
    })

    return {
      get listCalls() { return listCalls },
      get maxActiveStats() { return maxActiveStats },
      resetStatPeak() { maxActiveStats = 0 },
      set onWriteFilesBatch(fn: ((batchIndex: number) => Promise<void>) | undefined) { onWriteFilesBatch = fn },
      get statCalls() { return statCalls },
      store,
      get writeFilesCalls() { return writeFilesCalls },
    }
  }

  it("skips replacements when the fresh batch cancels materialization", async () => {
    const tracked = createBatchTrackingStore()
    const abort = new AbortController()
    await tracked.store.writeFile("repo/old", { path: "repo/old", content: "original" })
    tracked.onWriteFilesBatch = async () => abort.abort()
    const files = [{ path: "new", content: "fresh" }, { path: "old", content: "replacement" }]
    await expect(materializeWorkspaceSources({
      name: "mixed",
      sources: { repo: custom({ files, materialize: "startup", mount: "repo" }) },
    }, tracked.store, { signal: abort.signal })).rejects.toThrow()
    expect((await tracked.store.readFile("repo/old"))?.content).toBe("original")
  })

  it("lists mount once across multiple 512-file batches, stats concurrently, and detects pre-existing and racing conflicts", async () => {
    const tracked = createBatchTrackingStore()
    await tracked.store.writeFile("repo/dir-0/file-0.md", {
      path: "repo/dir-0/file-0.md",
      content: "pre-existing\n",
    })
    tracked.onWriteFilesBatch = async (batchIndex) => {
      if (batchIndex === 0) {
        await tracked.store.writeFile("repo/dir-2/file-550.md", {
          path: "repo/dir-2/file-550.md",
          content: "raced-between-batches\n",
        })
      }
    }

    const files = Array.from({ length: 600 }, (_, i) => ({
      content: `content ${i}\n`,
      path: `dir-${i % 4}/file-${i}.md`,
    }))
    const result = await materializeWorkspaceSources({
      name: "multi-batch",
      sources: {
        repo: custom({ files, materialize: "startup", mount: "repo" }),
      },
    }, tracked.store)

    expect(result.sources[0]).toMatchObject({
      counts: { added: 598, updated: 2 },
      files: 600,
      status: "ready",
    })
    expect(tracked.writeFilesCalls).toBe(2)
    expect(tracked.listCalls).toBe(2)
    expect(tracked.maxActiveStats).toBeGreaterThan(1)
    expect(tracked.maxActiveStats).toBeLessThanOrEqual(16)
    await expect(tracked.store.readFile("repo/dir-0/file-0.md")).resolves.toMatchObject({ content: "content 0\n" })
    await expect(tracked.store.readFile("repo/dir-2/file-550.md")).resolves.toMatchObject({ content: "content 550\n" })
    await expect(tracked.store.readFile("repo/dir-3/file-599.md")).resolves.toMatchObject({ content: "content 599\n" })
    await expect(readWorkspaceFileOwner(tracked.store, "repo/dir-3/file-599.md")).resolves.toMatchObject({
      source: "repo",
      workspace: "multi-batch",
    })

    tracked.resetStatPeak()
    const refreshed = await materializeWorkspaceSources({
      name: "multi-batch",
      sources: {
        repo: custom({ files: files.slice(0, 550), materialize: "startup", mount: "repo" }),
      },
    }, tracked.store)
    expect(refreshed.sources[0]).toMatchObject({ counts: { removed: 50, unchanged: 550 }, files: 550, status: "ready" })
    expect(tracked.maxActiveStats).toBeGreaterThan(1)
    expect(tracked.maxActiveStats).toBeLessThanOrEqual(16)
    await expect(tracked.store.readFile("repo/dir-3/file-599.md")).resolves.toBeUndefined()
  })

  it("keeps unrelated writes when a directory becomes a file between batches", async () => {
    const tracked = createBatchTrackingStore()
    await tracked.store.mkdir("repo/parent", { recursive: true })
    tracked.onWriteFilesBatch = async (index) => {
      if (index !== 0) return
      await tracked.store.rm("repo/parent")
      await tracked.store.writeFile("repo/parent", { path: "repo/parent", content: "blocked" })
    }
    const files = Array.from({ length: 512 }, (_, index) => ({ path: `file-${index}`, content: "ok" }))
    files.push({ path: "parent/child", content: "blocked" }, { path: "other", content: "ok" })
    const result = await materializeWorkspaceSources({
      name: "changed-parent",
      sources: { repo: custom({ files, materialize: "startup", mount: "repo" }) },
    }, tracked.store)
    expect(result.sources[0]).toMatchObject({ status: "error", error: expect.stringContaining("parent is not a directory") })
    await expect(tracked.store.readFile("repo/other")).resolves.toMatchObject({ content: "ok" })
  })

  it.each(["stat", "readFile"] as const)("keeps stale files when a refresh is canceled during %s", async (method) => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const refresh = (files: { path: string, content: string }[]) => materializeWorkspaceSources({
      name: "cancel-refresh",
      sources: { repo: custom({ files, materialize: "startup", mount: "repo" }) },
    }, store, { signal: abort.signal })
    await refresh(Array.from({ length: 40 }, (_, index) => ({ path: `file-${index}`, content: "ok" })))
    let checks = 0
    const beforeCheck = (path: string) => {
      if (path.startsWith("repo/file-")) {
        checks++
        abort.abort()
      }
    }
    if (method === "stat") {
      const stat = store.stat.bind(store)
      store.stat = async (path) => {
        beforeCheck(path)
        return await stat(path)
      }
    }
    else {
      const readFile = store.readFile.bind(store)
      store.readFile = async (path) => {
        beforeCheck(path)
        return await readFile(path)
      }
    }
    await expect(refresh([])).rejects.toThrow()
    expect(checks).toBe(1)
    await expect(store.readFile("repo/file-0")).resolves.toMatchObject({ content: "ok" })
  })

  it("restores shared mount ownership when the transfer is canceled", async () => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    for (const name of ["first", "second"]) {
      await materializeWorkspaceSources({
        name,
        sources: { repo: custom({ files: [{ path: name, content: name }], materialize: "startup", mount: "repo" }) },
      }, store)
    }
    const key = sourceSnapshotMetaKey("first", "repo")
    const setMeta = store.setMeta!.bind(store)
    store.setMeta = async (path, value) => {
      await setMeta(path, value)
      if (path === key && value && typeof value === "object" && "ownsMount" in value && value.ownsMount === false) abort.abort()
    }
    await expect(syncWorkspaceDefinition({ name: "first" }, store, abort.signal)).rejects.toThrow()
    expect(await store.getMeta!(key)).toMatchObject({ ownsMount: true })
  })

  it("skips mount creation when canceled during the mount stat", async () => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const stat = store.stat.bind(store)
    store.stat = async (path) => {
      const result = await stat(path)
      if (path === "repo") abort.abort()
      return result
    }
    await expect(materializeWorkspaceSources({
      name: "mount",
      sources: { repo: custom({ files: [], materialize: "startup", mount: "repo" }) },
    }, store, { signal: abort.signal })).rejects.toThrow()
    expect(abort.signal.aborted).toBe(true)
    expect(await stat("repo")).toBeFalsy()
  })

  it("keeps stale ownership metadata when canceled during checkpoint lookup", async () => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const owner = { workspace: "docs", source: "repo", checkpoint: "pending" }
    await store.setMeta!("workspace-file-owner:file", owner)
    const getMeta = store.getMeta!.bind(store)
    store.getMeta = async (key) => {
      if (key === "workspace-file-checkpoint:file") abort.abort()
      return getMeta(key)
    }
    await expect(readWorkspaceFileOwner(store, "file", true, abort.signal)).rejects.toThrow()
    expect(abort.signal.aborted).toBe(true)
    expect(await getMeta("workspace-file-owner:file")).toEqual(owner)
  })

  it.each(["memory", "local"])("keeps the original file when canceled during a streamed replacement on %s", async (kind) => {
    const store = kind === "local"
      ? createLocalWorkspaceStore(await tempDir("vitehub-stream-"), { locks: "process" })
      : createMemoryWorkspaceStore()
    const abort = new AbortController()
    let continued = false
    async function* replacement() {
      yield new TextEncoder().encode("new")
      abort.abort()
      yield new Uint8Array([1])
      continued = true
    }
    const refresh = (replace: boolean) => materializeWorkspaceSources({
      name: "buffer",
      sources: { repo: custom({
        materialize: "startup",
        mount: "repo",
        async getKeys() { return ["file"] },
        async getItem(key) { return replace ? { key, contentStream: replacement() } : { key, content: "ok" } },
      }) },
    }, store, { signal: abort.signal })
    await refresh(false)
    const original = await store.readFile("repo/file")
    expect(original).toBeDefined()
    await expect(refresh(true)).rejects.toThrow()
    expect(continued).toBe(false)
    expect(abort.signal.aborted).toBe(true)
    await expect(store.readFile("repo/file")).resolves.toEqual(original)
  })

  it("keeps the original file when canceled during replacement checkpoint setup", async () => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const refresh = (content: string) => materializeWorkspaceSources({
      name: "replacement",
      sources: { repo: custom({ files: [{ path: "file", content }], materialize: "startup", mount: "repo" }) },
    }, store, { signal: abort.signal })
    await refresh("ok")
    const owner = await readWorkspaceFileOwner(store, "repo/file")
    const setMeta = store.setMeta!.bind(store)
    store.setMeta = async (key, value) => {
      await setMeta(key, value)
      if (key.startsWith("workspace-file-checkpoint:")) abort.abort()
    }
    await expect(refresh("new")).rejects.toThrow()
    expect(abort.signal.aborted).toBe(true)
    await expect(store.readFile("repo/file")).resolves.toMatchObject({ content: "ok" })
    await expect(readWorkspaceFileOwner(store, "repo/file")).resolves.toEqual(owner)
  })

  it.each(["readFile", "owner"])("cancels sync without waiting for a stalled cleanup read of %s", async (method) => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const name = "stalled"
    await materializeWorkspaceSources({
      name,
      sources: { repo: custom({ files: [{ path: "file", content: "ok" }], materialize: "startup", mount: "repo" }) },
    }, store)
    const readFile = store.readFile.bind(store)
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const getMeta = store.getMeta!.bind(store)
    let owners = 0
    store.getMeta = async (key) => {
      if (method === "owner" && key.startsWith("workspace-file-owner:") && ++owners === 2) {
        abort.abort()
        await gate
      }
      return getMeta(key)
    }
    store.readFile = async (path) => {
      if (method === "readFile") {
        abort.abort()
        await gate
      }
      return readFile(path)
    }
    try {
      await expect(syncWorkspaceDefinition({ name }, store, abort.signal)).rejects.toThrow()
      store.readFile = readFile
      store.getMeta = getMeta
      await syncWorkspaceDefinition({ name }, store, AbortSignal.timeout(2000))
      expect(await store.readFile("repo/file")).toBeUndefined()
    }
    finally {
      release()
    }
  })

  it.each(["sync", "materialize"])("keeps the startup mount for retry when %s is canceled during its removal checkpoint", async (mode) => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const name = "cancel-mount"
    await materializeWorkspaceSources({
      name,
      sources: { repo: custom({ files: [{ path: "file", content: "ok" }], materialize: "startup", mount: "repo" }) },
    }, store)
    const setMeta = store.setMeta!.bind(store)
    store.setMeta = async (key, value) => {
      await setMeta(key, value)
      if (value && typeof value === "object" && "ownsMount" in value && value.ownsMount === false) abort.abort()
    }
    const removal = mode === "sync"
      ? syncWorkspaceDefinition({ name }, store, abort.signal)
      : materializeWorkspaceSources({ name }, store, { signal: abort.signal })
    await expect(removal).rejects.toThrow()
    await expect(store.stat("repo")).resolves.toMatchObject({ type: "directory" })
    expect(await store.getMeta!(sourceSnapshotMetaKey(name, "repo"))).toMatchObject({ ownsMount: true })
    await materializeWorkspaceSources({ name }, store)
    expect(await store.stat("repo")).toBeFalsy()
  })

  it.each(["file", "source", "sync"])("restores ownership when canceled during %s removal", async (removed) => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const refresh = (files: { path: string, content: string }[]) => materializeWorkspaceSources({
      name: "cancel-removal",
      sources: { repo: custom({ files, materialize: "startup", mount: "repo" }) },
    }, store, { signal: abort.signal })
    await refresh([{ path: "file", content: "ok" }])
    const owner = await readWorkspaceFileOwner(store, "repo/file")
    const setMeta = store.setMeta!.bind(store)
    let removalKey = ""
    store.setMeta = async (key, value) => {
      await setMeta(key, value)
      if (value && typeof value === "object" && "removing" in value && value.removing === true) {
        removalKey = key
        abort.abort()
      }
    }
    const removal = removed === "sync"
      ? syncWorkspaceDefinition({ name: "cancel-removal" }, store, abort.signal)
      : removed === "file" ? refresh([]) : materializeWorkspaceSources({ name: "cancel-removal" }, store, { signal: abort.signal })
    await expect(removal).rejects.toThrow()
    expect(removalKey).toBeTruthy()
    await expect(store.readFile("repo/file")).resolves.toMatchObject({ content: "ok" })
    expect(await store.getMeta!(removalKey)).toEqual(owner)
  })

  it("routes pre-existing directory and file-as-ancestor conflicts in flush() through writeOne", async () => {
    const tracked = createBatchTrackingStore()
    await tracked.store.mkdir("repo/conflict-dir", { recursive: true })
    await tracked.store.writeFile("repo/blocked-parent", {
      path: "repo/blocked-parent",
      content: "i am a file",
    })

    const dirConflict = await materializeWorkspaceSources({
      name: "dir-conflict",
      sources: {
        repo: custom({
          files: [
            { path: "ok.md", content: "ok" },
            { path: "conflict-dir", content: "cannot overwrite dir" },
          ],
          materialize: "startup",
          mount: "repo",
        }),
      },
    }, tracked.store)
    expect(dirConflict.sources[0]).toMatchObject({
      error: expect.stringContaining("Cannot write a file over directory"),
      status: "error",
    })

    const ancestorConflict = await materializeWorkspaceSources({
      name: "ancestor-conflict",
      sources: {
        repo: custom({
          files: [
            { path: "blocked-parent/child.md", content: "blocked" },
          ],
          materialize: "startup",
          mount: "repo",
        }),
      },
    }, tracked.store)
    expect(ancestorConflict.sources[0]).toMatchObject({
      error: expect.stringContaining("parent is not a directory"),
      status: "error",
    })
  })

  it("keeps ownership when canceled while reading a modified startup file", async () => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const name = "edited"
    await materializeWorkspaceSources({
      name,
      sources: { repo: custom({ files: [{ path: "file", content: "ok" }], materialize: "startup", mount: "repo" }) },
    }, store)
    const path = "repo/file"
    const owner = await readWorkspaceFileOwner(store, path)
    expect(owner).toBeTruthy()
    await store.writeFile(path, { path, content: "edited" })
    const read = store.readFile.bind(store)
    store.readFile = async (...args) => {
      const file = await read(...args)
      abort.abort()
      return file
    }
    await expect(materializeWorkspaceSources({ name }, store, { signal: abort.signal })).rejects.toThrow()
    expect(await readWorkspaceFileOwner(store, path)).toEqual(owner)
  })

  it("stops bulk metadata reads when canceled outside the requested path", async () => {
    const abort = new AbortController()
    const fetched: string[] = []
    const files = ["a", "b", "c"].map(path => ({ path, content: path }))
    await expect(materializeWorkspaceSources({
      name: "bulk",
      sources: {
        docs: {
          ...custom({ files, materialize: "lazy", mount: "docs" }),
          async getMeta(key: string) {
            fetched.push(key)
            abort.abort()
            return undefined
          },
        },
      },
    }, createMemoryWorkspaceStore(), { path: "docs/c", signal: abort.signal })).rejects.toThrow()
    expect(fetched).toEqual(["a"])
  })

  it.each(["getMeta", "getItem"])("stops fetching keyed entries when canceled during %s", async (method) => {
    const store = createMemoryWorkspaceStore()
    const abort = new AbortController()
    const fetched: string[] = []
    const reason = new DOMException("Canceled", "AbortError")

    await expect(materializeWorkspaceSources({
      name: "abort-iterate",
      sources: {
        docs: custom({
          materialize: "lazy",
          mount: "docs",
          async getKeys() { return ["a.md", "b.md", "c.md", "d.md"] },
          async getMeta(key) {
            if (method === "getMeta" && key === "b.md") abort.abort(reason)
            return undefined
          },
          async getItem(key) {
            fetched.push(key)
            if (key === "b.md") abort.abort(reason)
            return { key, path: key, content: key }
          },
        }),
      },
    }, store, { signal: abort.signal })).rejects.toBe(reason)

    expect(fetched).toEqual(method === "getMeta" ? ["a.md"] : ["a.md", "b.md"])
  })
})

describe("bundled build assets completeness and parallel reads", () => {
  function createTestAssets(
    entries: Array<{ mediaType: string, metadata: { source: string }, path: string, type: "file" }>,
    readFile: (path: string) => Promise<string>,
  ): WorkspaceAssets {
    return {
      async exists(path) { return entries.some(entry => entry.path === path) },
      async glob() { return entries },
      async list() { return entries },
      async readFile(path) { return await readFile(path) as never },
      async search() { return [] },
      async stat(path) {
        const entry = entries.find(item => item.path === path)
        if (!entry) throw new Error(`missing ${path}`)
        return entry
      },
    }
  }

  it("uses Set lookup for hasCompleteBundledBuildSource and reads bundled assets with bounded concurrency", async () => {
    const count = 40
    const keys = Array.from({ length: count }, (_, i) => `section-${i % 4}/doc-${String(i).padStart(2, "0")}.md`)
    const entries = keys.map(key => ({
      mediaType: "text/markdown",
      metadata: { source: "docs" },
      path: `docs/${key}`,
      type: "file" as const,
    }))

    let activeReads = 0
    let maxActiveReads = 0
    const assets = createTestAssets(entries, async (path) => {
      activeReads++
      maxActiveReads = Math.max(maxActiveReads, activeReads)
      await pause(2)
      activeReads--
      return `bundled:${path}`
    })
    setWorkspaceAssetsRegistry({ "bundled-complete": assets })

    const fallbackGetItem = vi.fn(async (key: string) => ({ key, content: `fallback:${key}` }))
    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "bundled-complete",
      sources: {
        docs: custom({
          materialize: "build",
          mount: "docs",
          async getKeys() { return keys },
          getItem: fallbackGetItem,
        }),
      },
    }, store)

    expect(fallbackGetItem).not.toHaveBeenCalled()
    expect(maxActiveReads).toBeGreaterThan(1)
    expect(maxActiveReads).toBeLessThanOrEqual(16)
    await expect(store.readFile(`docs/${keys[39]!}`)).resolves.toMatchObject({ content: `bundled:docs/${keys[39]!}` })
  })

  it("falls back to loading the build source when bundled assets are missing a source path", async () => {
    const keys = ["a.md", "b.md"]
    const entries = [{
      mediaType: "text/markdown",
      metadata: { source: "docs" },
      path: "docs/a.md",
      type: "file" as const,
    }]
    const assets = createTestAssets(entries, async path => `bundled:${path}`)
    setWorkspaceAssetsRegistry({ "bundled-incomplete": assets })

    const fallbackGetItem = vi.fn(async (key: string) => ({ key, content: `source:${key}` }))
    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "bundled-incomplete",
      sources: {
        docs: custom({
          materialize: "build",
          mount: "docs",
          async getKeys() { return keys },
          getItem: fallbackGetItem,
        }),
      },
    }, store)

    expect(fallbackGetItem).toHaveBeenCalledTimes(2)
    await expect(store.readFile("docs/b.md")).resolves.toMatchObject({ content: "source:b.md" })
  })
})
