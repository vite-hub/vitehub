import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

export const testDir = join(import.meta.dirname, "..")
export const packageRoot = join(import.meta.dirname, "../..")
export const vitestTmpDir = join(import.meta.dirname, "../../../../.vitest-tmp")

export async function tempDir(prefix: string, baseDir = tmpdir()): Promise<string> {
  if (baseDir !== tmpdir()) await mkdir(baseDir, { recursive: true })
  const dir = await mkdtemp(join(baseDir, prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}

export async function writeProjectFile(file: string, content: string | readonly string[]): Promise<string> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, typeof content === "string" ? content : [...content, ""].join("\n"))
  return file
}

export async function writeMigrations(dir: string, migrations: Record<string, string>): Promise<void> {
  for (const [tag, sql] of Object.entries(migrations)) {
    await writeProjectFile(join(dir, tag, "migration.sql"), sql)
  }
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
