import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { gzipSync } from "node:zlib"
import { onTestFinished } from "vitest"

import type { BuiltContentSnapshot, ContentSnapshot } from "../../src/index.ts"

export const brokenFrontmatter = "---\ntitle: [unclosed\n---\nBody\n"

export function markdownPage(title: string, body = "Body\n", extra = ""): string {
  return `---\ntitle: ${title}\n${extra}---\n${body}`
}

export async function pageTitle(source: { get(path: string): Promise<{ data: Record<string, unknown> } | null | undefined> }, path: string): Promise<unknown> {
  return (await source.get(path))?.data.title
}

export async function tempDir(prefix = "vitehub-content-", parent = tmpdir()): Promise<string> {
  if (parent !== tmpdir()) await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, prefix))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, text)
  }
}

export async function createTempDir(prefix: string, files: Record<string, string>, parent?: string): Promise<string> {
  const root = await tempDir(prefix, parent)
  await writeFiles(root, files)
  return root
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  }
  catch (error) {
    return error
  }
  throw new Error("Expected the call to fail.")
}

export function servedSnapshot(built: BuiltContentSnapshot, loaded: number[] = []): () => Promise<ContentSnapshot> {
  const gzip = (text: string) => gzipSync(text).toString("base64")
  return async () => ({
    index: gzip(built.index),
    shards: built.shards.map((shard, number) => async () => {
      loaded.push(number)
      return gzip(shard)
    }),
  })
}
