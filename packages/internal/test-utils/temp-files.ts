import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

export async function createTempDir(prefix = "vitehub-internal-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}

export async function writeFiles(files: ReadonlyArray<readonly [path: string, contents: string]>): Promise<void> {
  await Promise.all(files.map(async ([path, contents]) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents, "utf8")
  }))
}
