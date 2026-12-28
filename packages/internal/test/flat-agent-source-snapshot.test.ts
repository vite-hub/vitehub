import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { flatAgentSourceSnapshotDir, snapshotFlatAgentSources } from "../src/build/colocated-agent-files.ts"
import { tempProjectSync } from "./support/temp.ts"

const project = (files: Record<string, string>) => tempProjectSync("vitehub-flat-agent-sources-", files)

describe("flat Agent Source snapshots", () => {
  it("copies only the files that literal file() and glob() Sources name", async () => {
    const root = project({
      "server/agents/support.ts": [
        "import { defineAgent } from 'vite-hub/agent'",
        "import { file, glob as files } from 'vite-hub/source'",
        "export default defineAgent({ workspace: { sources: {",
        "  guide: file('guide.md'),",
        "  docs: files({ cwd: 'docs', include: ['**/*.md'], ignore: ['drafts/**'] }),",
        "  data: files('data/*.json'),",
        "  computed: file(process.env.PATH_TO_FILE),",
        "} } })",
      ].join("\n"),
      "data/a.json": "{}",
      "data/b.txt": "b",
      "docs/.env": "SECRET=1",
      "docs/drafts/wip.md": "wip",
      "docs/intro.md": "intro",
      "docs/nested/deep.md": "deep",
      "docs/node_modules/pkg/readme.md": "pkg",
      "guide.md": "guide",
      "notes/private.txt": "private",
    })
    const handler = join(root, "server/agents/support.ts")
    const target = flatAgentSourceSnapshotDir(join(root, ".out"), handler, root)

    await snapshotFlatAgentSources(handler, root, target)

    expect(target).toBe(join(root, ".out/agent-sources/server/agents/support"))
    expect(readFileSync(join(target, "guide.md"), "utf8")).toBe("guide")
    expect(readFileSync(join(target, "docs/intro.md"), "utf8")).toBe("intro")
    expect(readFileSync(join(target, "docs/nested/deep.md"), "utf8")).toBe("deep")
    expect(existsSync(join(target, "data/a.json"))).toBe(true)
    for (const path of ["data/b.txt", "docs/.env", "docs/drafts/wip.md", "docs/node_modules", "notes", "server"]) {
      expect(existsSync(join(target, path)), path).toBe(false)
    }
  })

  it("copies literal entries of a sources object", async () => {
    const root = project({
      "server/agents/support.ts": [
        "export default {",
        "  workspace: {",
        "    sources: {",
        "      context: 'context.md',",
        "      docs: { cwd: 'docs', include: '*.md' },",
        "      bound: { source: { path: 'bound.md' }, workspacePath: 'bound.md' },",
        "      inline: { path: 'inline.md', content: 'inline' },",
        "      remote: { url: 'https://example.com/remote.md' },",
        "    },",
        "  },",
        "}",
      ].join("\n"),
      "bound.md": "bound",
      "context.md": "context",
      "docs/guide.md": "guide",
      "docs/nested/skip.md": "nested",
      "inline.md": "not read",
      "notes/private.txt": "private",
    })
    const handler = join(root, "server/agents/support.ts")
    const target = flatAgentSourceSnapshotDir(join(root, ".out"), handler, root)

    await snapshotFlatAgentSources(handler, root, target)

    expect(readdirSync(target).sort()).toEqual(["bound.md", "context.md", "docs"])
    expect(readdirSync(join(target, "docs"))).toEqual(["guide.md"])
  })

  it("ignores Sources outside the project root", async () => {
    const parent = project({
      "app/server/agents/outside.ts": "import { file } from 'vite-hub/source'\nexport const sources = { secret: file('../secret.txt') }",
      "secret.txt": "secret",
    })
    const root = join(parent, "app")
    const handler = join(root, "server/agents/outside.ts")
    const target = flatAgentSourceSnapshotDir(join(root, ".out"), handler, root)

    await snapshotFlatAgentSources(handler, root, target)

    expect(readdirSync(target)).toEqual([])
  })

  it("excludes protected directories and out-of-root links from the snapshot", async () => {
    const parent = project({
      "app/server/agents/support.ts": [
        "import { file, glob } from 'vite-hub/source'",
        "export const sources = {",
        "  git: file('.git/config'),",
        "  dependencies: glob({ cwd: 'node_modules/pkg', include: '*.md' }),",
        "  external: glob({ cwd: 'linked', include: '*.md' }),",
        "  environment: file('settings.md'),",
        "}",
      ].join("\n"),
      "app/.env.local": "private",
      "app/.git/config": "private",
      "app/node_modules/pkg/readme.md": "dependency",
      "outside/private.md": "private",
    })
    const root = join(parent, "app")
    symlinkSync(join(parent, "outside"), join(root, "linked"), "junction")
    symlinkSync(join(root, ".env.local"), join(root, "settings.md"), "file")
    const handler = join(root, "server/agents/support.ts")
    const target = flatAgentSourceSnapshotDir(join(root, ".out"), handler, root)

    await snapshotFlatAgentSources(handler, root, target)

    expect(readdirSync(target)).toEqual([])
  })

  it("keeps empty glob roots without copying files the glob does not match", async () => {
    const root = project({
      "server/agents/support.ts": [
        "import { glob } from 'vite-hub/source'",
        "export const sources = { docs: glob('docs'), empty: glob('data/*.json') }",
      ].join("\n"),
      "data/draft.txt": "draft",
      "docs/.draft.md": "draft",
      "docs/guide.md": "guide",
    })
    const handler = join(root, "server/agents/support.ts")
    const target = flatAgentSourceSnapshotDir(join(root, ".out"), handler, root)

    await snapshotFlatAgentSources(handler, root, target)

    expect(readdirSync(join(target, "data"))).toEqual([])
    expect(readdirSync(join(target, "docs"))).toEqual(["guide.md"])
  })
})
