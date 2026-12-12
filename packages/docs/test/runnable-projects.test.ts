import { readFileSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"

import { decodePlaygroundDiff } from "@vite-hub/internal/playground"
import { decodePlaygroundLink, encodePlaygroundLink } from "@vite-hub/ui/playground"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { docsPageSchema } from "../src/schema.ts"
import { writeProjectManifests } from "../src/runnable/projects.ts"
import { renderExamples, workspacePageModule, workspacePageSlug } from "../src/runnable/workspaces.ts"

import type { ProjectIndex, ProjectManifest } from "../src/runnable/projects.ts"
import type { DocsPlaygroundData } from "../src/runnable/steps.ts"
import type { WorkspacePage } from "../src/runnable/workspaces.ts"

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(resolve(tmpdir(), "runnable-projects-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function write(path: string, contents: string | Uint8Array) {
  await mkdir(dirname(resolve(dir, path)), { recursive: true })
  await writeFile(resolve(dir, path), contents)
}

const pagePath = "/playground"
const slug = workspacePageSlug(pagePath)
const page: WorkspacePage = { path: pagePath, layout: "playground", workspace: { start: false, env: { VITEHUB_ADMIN_CLAIM: "sha256:demo" }, examples: [{ id: "kv", label: "KV", dir: "examples/kv" }, { id: "blob", label: "Blob", dir: "examples/blob" }] } }

async function setup() {
  await write("examples/kv/package.json", JSON.stringify({ name: "kv", dependencies: { "vite-hub": "^1.0.0" } }))
  await write("examples/kv/server/kv.ts", "export default 1\n")
  await write("examples/blob/package.json", JSON.stringify({ name: "blob", dependencies: { "vite-hub": "^1.0.0" } }))
  await write("examples/blob/model.bin", new Uint8Array([0xFF, 0xFE, 0x00, 0x80]))
  const examples = await renderExamples(page, dir)
  const projects = resolve(dir, "projects")
  await writeProjectManifests(projects, [{ page: pagePath, examples }], "/_tutorials/projects")
  const read = <T>(name: string) => JSON.parse(readFileSync(resolve(projects, name), "utf8")) as T
  const moduleSource = workspacePageModule({ layout: "playground", examples, port: 3000, env: page.workspace.env, start: page.workspace.start })
  const data = JSON.parse(/^const data = (.*)$/m.exec(moduleSource)![1]!) as DocsPlaygroundData
  return { read, data, moduleSource }
}

describe("static project manifests", () => {
  it("writes a manifest per example with the exact files of the page module, and a page index", async () => {
    const { read, data } = await setup()
    const index = read<ProjectIndex>(`${slug}.json`)
    expect(index).toEqual({
      schemaVersion: 1,
      page: pagePath,
      defaultExample: "kv",
      examples: [
        { id: "kv", label: "KV", manifest: `/_tutorials/projects/${slug}--kv.json` },
        { id: "blob", label: "Blob", manifest: `/_tutorials/projects/${slug}--blob.json` },
      ],
    })
    for (const example of data.examples) {
      const manifest = read<ProjectManifest>(`${slug}--${example.id}.json`)
      expect(manifest.files).toEqual(example.files)
      expect(manifest).toMatchObject({ schemaVersion: 1, page: pagePath, id: example.id, label: example.label })
    }
    const kv = read<ProjectManifest>(`${slug}--kv.json`)
    expect(kv.assets).toBeUndefined()
    expect(JSON.stringify([index, kv, read<ProjectManifest>(`${slug}--blob.json`)])).not.toContain("VITEHUB_ADMIN_CLAIM")
    expect(Object.keys(kv.files)).toContain("server/kv.ts")
    expect(read<ProjectManifest>(`${slug}--blob.json`).assets).toEqual({ "model.bin": Buffer.from([0xFF, 0xFE, 0x00, 0x80]).toString("base64") })
  })

  it("rebuilds a modified project from a share link and the emitted manifest", async () => {
    const { read } = await setup()
    const manifest = read<ProjectManifest>(`${slug}--kv.json`)
    const modified: Record<string, string> = { ...manifest.files, "server/kv.ts": "export default 2\n", "extra.ts": "export {}\n" }
    delete modified["package.json"]
    const code = await encodePlaygroundLink({ template: "kv", files: modified }, manifest.files)
    expect(await decodePlaygroundLink(code, [{ id: "kv", files: manifest.files }])).toEqual({ template: "kv", files: modified })
    const diff = await decodePlaygroundDiff(code)
    expect(diff).toEqual({ template: "kv", files: { "server/kv.ts": "export default 2\n", "extra.ts": "export {}\n" }, deleted: ["package.json"] })
  })

  it("carries start: false into the page data", async () => {
    const { data, moduleSource } = await setup()
    expect(data.start).toBe(false)
    expect(data.env).toEqual({ VITEHUB_ADMIN_CLAIM: "sha256:demo" })
    expect(moduleSource).toContain(`"start":false`)
    expect(docsPageSchema.safeParse({ title: "Try", layout: "playground", start: false, examples: [{ id: "kv", label: "KV", dir: "examples/kv" }] }).success).toBe(true)
    expect(docsPageSchema.safeParse({ title: "Guide", start: false }).success).toBe(false)
    expect(workspacePageModule({ layout: "playground", examples: [], port: 3000, start: true })).toContain(`"start":true`)
  })
})
