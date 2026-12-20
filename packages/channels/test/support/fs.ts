import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

export const DEFAULT_CHANNEL_SOURCE = "export default { adapter: { kind: 'fixture', send: async () => ({ id: 'fixture-1' }) } }\n"

export async function tempDir(prefix = "vitehub-channels-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}

export async function tempProject(prefix = "vitehub-channels-vite-"): Promise<string> {
  const root = await tempDir(prefix)
  await writeFile(join(root, "package.json"), JSON.stringify({ private: true }))
  return root
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const file = join(root, relativePath)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}

export async function writeChannel(root: string, path: string, source = DEFAULT_CHANNEL_SOURCE): Promise<string> {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, source)
  return file
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}
