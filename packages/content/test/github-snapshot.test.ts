import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { kv } from "@vite-hub/kv"
import { github } from "@vite-hub/source"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { buildContentSnapshots, contentSource, registerContentKV, registerContentSnapshots } from "../src/index.ts"
import { hubContent } from "../src/vite.ts"
import { useGitHubSourceTest } from "./support/github.ts"
import { createTempDir, markdownPage as page, servedSnapshot as served } from "./support/temp.ts"
import { createContent } from "./support/workspace.ts"

const { downloads, fake } = useGitHubSourceTest({
  prefix: "vitehub-content-github-snapshot-",
  registerKV: false,
  resetSnapshots: true,
})

function server() {
  return createContent({ access: "public", sources: { docs: contentSource(github({ repo: "acme/docs", ref: "main" }), { url: "/:id" }) } })
}

async function build() {
  return await buildContentSnapshots(server())
}

describe("build snapshots of github() Sources", () => {
  it("serves the build commit on a cold server with no archive download", async () => {
    const sha = fake.commit("main", { "guide.md": page("Guide"), "intro.md": page("Intro") })
    const { snapshots, skipped } = await build()
    expect(skipped).toEqual({})
    expect(JSON.parse(snapshots.docs!.index)).toEqual({ commit: { sha, ref: "main", origin: expect.any(String) } })
    const atBuild = downloads()
    expect(atBuild).toBe(1)

    const loaded: number[] = []
    registerContentSnapshots({ docs: served(snapshots.docs!, loaded) })
    registerContentKV(kv)
    const content = server()
    expect((await content.get("/guide"))?.data.title).toBe("Guide")
    expect((await content.list()).length).toBe(2)
    expect(downloads()).toBe(atBuild)
    expect(loaded).toEqual([0])
    expect(await content.sources.head("docs")).toMatchObject({ sha, cache: { hits: { build: 1, kv: 0 }, misses: 0 } })
  })

  it("downloads once when the head moved after the build, and never loads the snapshot commit", async () => {
    fake.commit("main", { "guide.md": page("Guide") })
    const { snapshots } = await build()
    const next = fake.commit("main", { "guide.md": page("Guide v2") })

    const loaded: number[] = []
    registerContentSnapshots({ docs: served(snapshots.docs!, loaded) })
    registerContentKV(kv)
    const content = server()
    const before = downloads()
    expect((await content.get("/guide"))?.data.title).toBe("Guide v2")
    expect(downloads()).toBe(before + 1)
    expect(loaded).toEqual([])
    expect(await content.sources.head("docs")).toMatchObject({ sha: next, cache: { hits: { build: 0 }, misses: 1 } })
  })

  it("serves the build commit again when the head moves back to it", async () => {
    const first = fake.commit("main", { "guide.md": page("Guide") })
    const { snapshots } = await build()
    fake.commit("main", { "guide.md": page("Guide v2") })
    registerContentSnapshots({ docs: served(snapshots.docs!) })
    registerContentKV(kv)
    const content = server()
    expect((await content.get("/guide"))?.data.title).toBe("Guide v2")
    const before = downloads()
    await content.sources.pin(first, "docs")
    expect((await content.get("/guide"))?.data.title).toBe("Guide")
    expect(downloads()).toBe(before)
  })

  it("makes no snapshot and no warning without a token at build", async () => {
    fake.commit("main", { "guide.md": page("Guide") })
    vi.stubEnv("VITEHUB_GITHUB_TOKEN", "")
    expect(await build()).toEqual({ snapshots: {}, skipped: {} })
    expect(fake.requests).toEqual([])

    vi.stubEnv("VITEHUB_GITHUB_TOKEN", "token")
    registerContentKV(kv)
    const content = server()
    expect((await content.get("/guide"))?.data.title).toBe("Guide")
    expect(downloads()).toBe(1)
    expect((await content.sources.head("docs")).cache).toMatchObject({ hits: { build: 0 }, misses: 1 })
  })

  it("ignores a snapshot of another repository", async () => {
    fake.commit("main", { "guide.md": page("Guide") })
    const { snapshots } = await build()
    const index = JSON.parse(snapshots.docs!.index)
    index.commit.origin = JSON.stringify({ repo: "acme/other" })
    registerContentSnapshots({ docs: served({ ...snapshots.docs!, index: JSON.stringify(index) }) })
    registerContentKV(kv)
    const content = server()
    const before = downloads()
    expect((await content.get("/guide"))?.data.title).toBe("Guide")
    expect(downloads()).toBe(before + 1)
  })

  it("reports a build commit that does not parse and ships no snapshot", async () => {
    fake.commit("main", { "broken.md": "---\ntitle: [unclosed\n---\n" })
    const { snapshots, skipped } = await build()
    expect(snapshots).toEqual({})
    expect(skipped.docs).toMatch(/failed validation: broken\.md/)
  })
})

describe("github() snapshot in a server build", () => {
  it("ships the build commit as a lazy module and serves it with no download", async () => {
    const sha = fake.commit("main", { "guide.md": page("Guide") })
    const importBase = join(import.meta.dirname, "../src/index.ts")
    const root = await createTempDir("github-snapshot-app-", {
      "package.json": "{ \"type\": \"module\" }\n",
      "server/entry.ts": "export { default } from \"./content.ts\"\n",
      "server/content.ts": [
        `import { contentSource, defineContent, registerContentKV } from ${JSON.stringify(importBase)}`,
        "import { github } from \"@vite-hub/source\"",
        "import { kv } from \"@vite-hub/kv\"",
        "",
        "registerContentKV(kv)",
        "export default defineContent({ access: 'public', sources: { docs: contentSource(github({ repo: \"acme/docs\", ref: \"main\" }), { url: \"/:id\" }) }, logger: false })",
        "",
      ].join("\n"),
    }, join(import.meta.dirname, ".vitest-tmp"))
    const { build: viteBuild } = await import("vite")
    await viteBuild({
      configFile: false,
      logLevel: "silent",
      root,
      plugins: [hubContent({ importBase })],
      build: { ssr: "server/entry.ts", outDir: "dist", rollupOptions: { external: ["@vite-hub/kv"], output: { entryFileNames: "entry.mjs" } } },
    })
    const output = await readdir(join(root, "dist"), { recursive: true })
    expect(output.filter(file => file.includes("vitehub-content-snapshot_"))).toEqual([expect.stringMatching(/vitehub-content-snapshot_docs-/), expect.stringMatching(/vitehub-content-snapshot_docs_0-/)])
    const atBuild = downloads()
    expect(atBuild).toBe(1)

    const { default: content } = await import(pathToFileURL(join(root, "dist/entry.mjs")).href)
    onTestFinished(() => content.dispose())
    expect((await content.get("/guide"))?.data.title).toBe("Guide")
    expect(downloads()).toBe(atBuild)
    expect(await content.sources.head("docs")).toMatchObject({ sha, cache: { hits: { build: 1 }, misses: 0 } })
  })
})
