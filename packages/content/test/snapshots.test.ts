import { readdir, writeFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"

import { VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { defineSource, files } from "@vite-hub/source"
import type { ContentFile, ContentPlugin } from "comark-content"
import json from "comark-content/plugins/json"
import type { Plugin as RolldownPlugin } from "vite/rolldown"

import { buildContentSnapshots, defineContent, registerContentSnapshots } from "../src/index.ts"
import { withContentSnapshot } from "../src/snapshots.ts"
import { buildContentSnapshotModules, hubContent } from "../src/vite.ts"
import { createTempDir, servedSnapshot as served } from "./support/temp.ts"

const docs = {
  "guide/index.md": "---\ntitle: Guide\n---\n# Guide\n\nStart here.\n",
  "guide/install.md": "---\ntitle: Install\n---\n# Install\n\nRun the installer.\n",
}

function recorder() {
  const record = { parsed: 0, bulk: [] as ContentFile[][] }
  const plugin: ContentPlugin = {
    name: "recorder",
    setup(content) {
      content.hooks.hook("file:parsed", () => {
        record.parsed++
      })
      content.hooks.hook("file:bulk:load", (_source, items) => {
        record.bulk.push(items)
      })
    },
  }
  return { record, plugin }
}

async function snapshotOf(entries: Record<string, string>) {
  const { snapshots } = await buildContentSnapshots(defineContent({ sources: { docs: files(entries) } }))
  return snapshots.docs!
}

afterEach(() => {
  registerContentSnapshots({})
})

describe("Content snapshots", () => {
  it("keeps frontmatter keys in the manifest and document shards", async () => {
    const entries = { "guide.md": "---\nprototype: V2\nconstructor: guide\n---\n# Guide\n" }
    const snapshot = await snapshotOf(entries)
    registerContentSnapshots({ docs: served(snapshot) })
    const content = defineContent({ sources: { docs: files(entries) } })
    const expected = { prototype: "V2", constructor: "guide" }

    expect((await content.list("docs"))[0]?.data).toMatchObject(expected)
    expect((await content.get("/guide"))?.data).toMatchObject(expected)
  })

  it("serves a JSON document whose data is a primitive", async () => {
    const entries = { "count.json": "42" }
    const live = defineContent({ plugins: [json()], sources: { docs: files(entries) } })
    const { snapshots } = await buildContentSnapshots(defineContent({ plugins: [json()], sources: { docs: files(entries) } }))
    registerContentSnapshots({ docs: served(snapshots.docs!) })
    const content = defineContent({ plugins: [json()], sources: { docs: files(entries) } })

    expect((await live.get("/count"))?.data).toBe(42)
    expect(await content.get("/count")).toEqual(await live.get("/count"))
    expect((await content.list("docs")).map(item => [item.path, item.data])).toEqual([["/count", 42]])
  })

  it("serves a files() Source from its build-time snapshot without parsing Markdown", async () => {
    const live = defineContent({ sources: { docs: files(docs) } })
    const snapshot = await snapshotOf(docs)
    const { record, plugin } = recorder()
    registerContentSnapshots({ docs: served(snapshot) })
    const content = defineContent({ plugins: [plugin], sources: { docs: files(docs) } })

    expect(await content.get("/guide/install")).toEqual(await live.get("/guide/install"))
    expect(await content.navigation()).toEqual(await live.navigation())
    expect((await content.list("docs")).map(item => [item.path, item.data])).toEqual((await live.list("docs")).map(item => [item.path, item.data]))
    expect(record.parsed).toBe(0)
    expect(record.bulk).toEqual([])
    expect((await content.handler(new Request("http://localhost/api/content/snapshot/docs.json"))).status).toBe(200)
    expect(record.parsed).toBe(0)
    expect(record.bulk).toHaveLength(1)
    expect(record.bulk[0]!.map(item => [item.path, item.nodes.length > 0])).toEqual([["/guide", true], ["/guide/install", true]])
  })

  it("lists from the index and reads one shard for get()", async () => {
    const large = Object.fromEntries(["a", "b", "c"].map(name => [`${name}.md`, `---\ntitle: ${name}\n---\n# ${name}\n\n${"word ".repeat(80_000)}\n`]))
    const snapshot = await snapshotOf(large)
    expect(snapshot.shards).toHaveLength(3)
    const loaded: number[] = []
    registerContentSnapshots({ docs: served(snapshot, loaded) })
    const content = defineContent({ sources: { docs: files(large) } })

    expect((await content.list("docs")).map(item => item.data.title)).toEqual(["a", "b", "c"])
    expect(await content.navigation()).toHaveLength(3)
    expect(loaded).toEqual([])
    const getBuiltinModule = vi.spyOn(process, "getBuiltinModule").mockReturnValue(undefined)
    expect((await content.get("/b"))?.data.title).toBe("b")
    expect(getBuiltinModule).toHaveBeenCalledWith("node:zlib")
    vi.restoreAllMocks()
    expect(loaded).toEqual([1])
    await content.handler(new Request("http://localhost/api/content/snapshot/docs.json"))
    expect(loaded.sort()).toEqual([0, 1, 2])
  })

  it("loads the snapshot and a shard again after a failed load", async () => {
    const snapshot = await snapshotOf(docs)
    const serve = served(snapshot)
    let failShard = true
    const load = vi.fn()
      .mockRejectedValueOnce(new Error("transient snapshot failure"))
      .mockImplementation(async () => {
        const loaded = await serve()
        return {
          ...loaded,
          shards: loaded.shards.map(shard => async () => {
            if (!failShard) return await shard()
            failShard = false
            throw new Error("transient shard failure")
          }),
        }
      })
    const parsed = withContentSnapshot({} as never, load, async () => Object.keys(docs))

    await expect(parsed.manifest!()).rejects.toThrow("transient snapshot failure")
    await expect(parsed.manifest!()).resolves.toBeDefined()
    await expect(parsed.get!("guide/install.md")).rejects.toThrow("transient shard failure")
    await expect(parsed.get!("guide/install.md")).resolves.toMatchObject({ path: "/guide/install" })
  })

  it("serves indexed shard lookups by key and returns undefined for missing keys", async () => {
    const entries = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`guide/doc-${String(index).padStart(2, "0")}.md`, `---\ntitle: Doc ${index}\n---\n# Doc ${index}\n`]),
    )
    const snapshot = await snapshotOf(entries)
    const parsed = withContentSnapshot({} as never, served(snapshot), async () => Object.keys(entries))

    expect((await parsed.get!("guide/doc-00.md"))?.data).toMatchObject({ title: "Doc 0" })
    expect((await parsed.get!("guide/doc-39.md"))?.data).toMatchObject({ title: "Doc 39" })
    expect(await parsed.get!("guide/missing.md")).toBeUndefined()
    expect((await parsed.snapshot!())?.items).toHaveLength(40)
  })

  it("reads no file of the Source until refresh()", async () => {
    const snapshot = await snapshotOf(docs)
    const reads: string[] = []
    const lazy = Object.fromEntries(Object.entries(docs).map(([key, text]) => [key, async () => (reads.push(key), text)]))
    registerContentSnapshots({ docs: served(snapshot) })
    const content = defineContent({ sources: { docs: files(lazy) } })

    expect((await content.list("docs")).map(item => item.path)).toEqual(["/guide", "/guide/install"])
    expect((await content.get("/guide/install"))?.data.title).toBe("Install")
    await content.handler(new Request("http://localhost/api/content/snapshot/docs.json"))
    expect(reads).toEqual([])
    await content.cache.refresh("docs")
    expect(reads.sort()).toEqual(Object.keys(docs))
  })

  it("keeps the Source as the authority for refresh()", async () => {
    const snapshot = await snapshotOf(docs)
    const { record, plugin } = recorder()
    registerContentSnapshots({ docs: served(snapshot) })
    const content = defineContent({ plugins: [plugin], sources: { docs: files(docs) } })

    await content.list("docs")
    expect(record.parsed).toBe(0)
    await content.cache.refresh("docs")
    expect(record.parsed).toBe(2)
  })

  it("parses the Source when the snapshot holds other keys", async () => {
    const snapshot = await snapshotOf({ "guide/index.md": docs["guide/index.md"] })
    const { record, plugin } = recorder()
    registerContentSnapshots({ docs: served(snapshot) })
    const content = defineContent({ plugins: [plugin], sources: { docs: files(docs) } })

    expect((await content.list("docs")).map(item => item.path)).toEqual(["/guide", "/guide/install"])
    expect(record.parsed).toBeGreaterThan(0)
  })

  it("ignores snapshots for Sources that are not files()", async () => {
    const snapshot = await snapshotOf(docs)
    const { record, plugin } = recorder()
    const remote = defineSource({
      name: "remote",
      getKeys: async () => Object.keys(docs),
      getItem: async (key: string) => ({ key, path: key, content: docs[key as keyof typeof docs] }),
    })
    registerContentSnapshots({ docs: served(snapshot) })
    const content = defineContent({ plugins: [plugin], sources: { docs: remote } })

    await content.list("docs")
    expect(record.parsed).toBeGreaterThan(0)
  })

  it("gives registered snapshots to the next defineContent() call only", async () => {
    const snapshot = await snapshotOf(docs)
    registerContentSnapshots({ docs: served(snapshot) })
    defineContent({ sources: { docs: files(docs) } })
    const { record, plugin } = recorder()
    const later = defineContent({ plugins: [plugin], sources: { docs: files(docs) } })

    await later.list("docs")
    expect(record.parsed).toBeGreaterThan(0)
  })

  it("does not run index plugins while the build parses", async () => {
    const { record, plugin } = recorder()
    const content = defineContent({ plugins: [plugin], sources: { docs: files(docs) } })

    const { snapshots, skipped } = await buildContentSnapshots(content)
    expect(Object.keys(snapshots)).toEqual(["docs"])
    expect(skipped).toEqual({})
    expect(record.parsed).toBe(2)
    expect(record.bulk).toEqual([])
    await content.cache.refresh("docs")
    expect(record.bulk).toHaveLength(1)
  })

  it("snapshots only read-only glob() and files() Sources", async () => {
    const remote = defineSource({
      name: "remote",
      getKeys: async () => Object.keys(docs),
      getItem: async (key: string) => ({ key, path: key, content: docs[key as keyof typeof docs] }),
    })
    const content = defineContent({ sources: { docs: files(docs), remote } })

    expect(Object.keys((await buildContentSnapshots(content)).snapshots)).toEqual(["docs"])
  })

  it("does not snapshot colliding public paths or run index hooks", async () => {
    const { record, plugin } = recorder()
    const source = files({ "guide.md": "# Guide", "guide/index.md": "# Index" })
    const content = defineContent({ sources: { docs: source }, plugins: [plugin] })
    const { snapshots, skipped } = await buildContentSnapshots(content)
    expect(snapshots).toEqual({})
    expect(skipped.docs).toContain('public path "/guide": "guide.md" and "guide/index.md"')
    expect(record.bulk).toEqual([])
    await expect(content.check()).resolves.toMatchObject({
      ok: false,
      findings: [expect.objectContaining({ message: expect.stringContaining('public path "/guide": "guide.md" and "guide/index.md"') })],
    })
    expect(record.bulk).toEqual([])
    await content.dispose()
  })
})

describe("Content snapshot build", () => {
  function fixture(contentModule: string, serverDir = "server") {
    return createTempDir("snapshot-app-", {
      "package.json": "{ \"type\": \"module\" }\n",
      [`${serverDir}/content.ts`]: contentModule,
      [`${serverDir}/entry.ts`]: "export { default } from \"./content.ts\"\n",
    }, join(import.meta.dirname, ".vitest-tmp"))
  }

  const importBase = join(import.meta.dirname, "../src/index.ts")
  const externalPackage = (id: string) => !id.startsWith(".") && !id.startsWith("\0") && !isAbsolute(id)
  const contentModule = [
    `import { defineContent } from ${JSON.stringify(importBase)}`,
    "import { files } from \"@vite-hub/source\"",
    "",
    `export default defineContent({ sources: { docs: files(${JSON.stringify(docs)}) } })`,
    "",
  ].join("\n")

  it("reports a Content module that cannot load in Node and ships no snapshot", async () => {
    const project = await fixture(`import "missing-module"\n${contentModule}`)
    const result = await buildContentSnapshotModules({ file: join(project, "server/content.ts"), projectRoot: project, importBase })
    expect(result.snapshots).toEqual({})
    expect(result.warnings).toEqual([expect.stringContaining("The build could not load server/content.ts")])
  })

  it("ships the parsed Sources in a server build and loads them on the first read", async () => {
    const project = await fixture(contentModule)
    const { build } = await import("vite")
    await build({
      configFile: false,
      logLevel: "silent",
      root: project,
      plugins: [hubContent({ importBase })],
      build: { ssr: "server/entry.ts", outDir: "dist", rollupOptions: { output: { entryFileNames: "entry.mjs" } } },
    })

    const output = await readdir(join(project, "dist"), { recursive: true })
    expect(output).toContain("entry.mjs")
    expect(output.filter(file => file.includes("vitehub-content-snapshot_"))).toEqual([expect.stringMatching(/vitehub-content-snapshot_docs-/), expect.stringMatching(/vitehub-content-snapshot_docs_0-/)])

    const { default: content } = await import(pathToFileURL(join(project, "dist/entry.mjs")).href)
    const live = defineContent({ sources: { docs: files(docs) } })
    expect((await live.list("docs")).map(item => item.meta.partial)).toEqual([true, true])
    expect((await content.list("docs")).map((item: ContentFile) => item.meta.partial)).toEqual([false, false])
    expect(await content.get("/guide/install")).toEqual(await live.get("/guide/install"))
    expect(await content.navigation()).toEqual(await live.navigation())
  })

  it.each(["server", "node_modules/test-layer/server"])("ships the parsed Sources from %s in a Nitro build outside Vite", { timeout: 30_000 }, async (serverDir) => {
    const project = await fixture(contentModule, serverDir)
    const entry = join(project, serverDir, "entry.ts")
    const kvModule = join(import.meta.dirname, "../src/kv.ts")
    await writeFile(entry, `export { default } from "./content.ts"\nexport { contentKV } from ${JSON.stringify(kvModule)}\n`)
    const plugin = hubContent({ importBase })
    Reflect.apply(plugin.configResolved as (config: object) => void, {}, [{ root: project, [VITEHUB_SERVER_DIRS]: [serverDir], resolve: { alias: [] }, plugins: [{ name: "@vite-hub/kv/vite" }] }])
    const options = { dev: false, rollupConfig: { plugins: [] as RolldownPlugin[] } }
    plugin.nitro.setup({ options })
    const { rolldown } = await import("vite/rolldown")
    const bundle = await rolldown({ input: entry, cwd: project, platform: "node", external: externalPackage, plugins: options.rollupConfig.plugins })
    await bundle.write({ dir: join(project, "dist"), entryFileNames: "entry.mjs" })
    await bundle.close()

    const output = await readdir(join(project, "dist"), { recursive: true })
    expect(output.filter(file => file.includes("vitehub-content-snapshot_"))).toEqual([expect.stringMatching(/vitehub-content-snapshot_docs-/), expect.stringMatching(/vitehub-content-snapshot_docs_0-/)])
    const { default: content, contentKV } = await import(pathToFileURL(join(project, "dist/entry.mjs")).href)
    expect(contentKV()).toEqual(expect.objectContaining({ get: expect.any(Function), set: expect.any(Function) }))
    expect((await content.list("docs")).map((item: ContentFile) => item.meta.partial)).toEqual([false, false])
  })

  it("parses live in a Nitro dev build outside Vite", async () => {
    const project = await fixture(contentModule)
    const plugin = hubContent({ importBase })
    Reflect.apply(plugin.configResolved as (config: object) => void, {}, [{ root: project, resolve: { alias: [] }, plugins: [] }])
    const options = { dev: true, rollupConfig: { plugins: [] as RolldownPlugin[] } }
    plugin.nitro.setup({ options })
    const { rolldown } = await import("vite/rolldown")
    const bundle = await rolldown({ input: join(project, "server/entry.ts"), cwd: project, platform: "node", external: externalPackage, plugins: options.rollupConfig.plugins })
    const { output } = await bundle.generate({})
    await bundle.close()
    expect(output.map(chunk => chunk.fileName).filter(file => file.includes("vitehub-content-snapshot_"))).toEqual([])
  })
})
