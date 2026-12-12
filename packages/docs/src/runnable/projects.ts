import { Buffer } from "node:buffer"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { resolve } from "node:path"

import { workspacePageSlug } from "@vite-hub/internal/playground"

import type { DocsPlaygroundData } from "./steps.ts"

/** The files of one example in `/_tutorials/projects/<page slug>--<example id>.json`. `assets` are base64. */
export interface ProjectManifest {
  schemaVersion: 1
  page: string
  id: string
  label: string
  files: Record<string, string>
  assets?: Record<string, string>
}

/** The list of the examples of a page in `/_tutorials/projects/<page slug>.json`. */
export interface ProjectIndex {
  schemaVersion: 1
  page: string
  defaultExample: string
  examples: Array<{ id: string, label: string, manifest: string }>
}

/**
 * Writes the static JSON of each playground page into `dir`: one manifest per example, and one index per page. The
 * files and assets are those of the page module, so the CLI, a share link, and the page agree byte for byte.
 */
export async function writeProjectManifests(dir: string, pages: ReadonlyArray<{ page: string, examples: DocsPlaygroundData["examples"] }>, baseURL: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  for (const { page, examples } of pages) {
    if (examples.length === 0) continue
    const slug = workspacePageSlug(page)
    const index: ProjectIndex = { schemaVersion: 1, page, defaultExample: examples[0]!.id, examples: [] }
    for (const example of examples) {
      const name = `${slug}--${example.id}.json`
      const assets = Object.entries(example.assets ?? {}).map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")] as const)
      const manifest: ProjectManifest = { schemaVersion: 1, page, id: example.id, label: example.label, files: example.files, ...assets.length ? { assets: Object.fromEntries(assets) } : {} }
      await writeFile(resolve(dir, name), `${JSON.stringify(manifest)}\n`)
      index.examples.push({ id: example.id, label: example.label, manifest: `${baseURL}/${name}` })
    }
    await writeFile(resolve(dir, `${slug}.json`), `${JSON.stringify(index)}\n`)
  }
}
