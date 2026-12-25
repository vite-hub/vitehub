import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

export type FixtureFiles = Record<string, string | Uint8Array>

export function writeFilesSync(dir: string, files: FixtureFiles): void {
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), contents)
  }
}

export async function writeFileAt(dir: string, path: string, contents: string | Uint8Array = ""): Promise<void> {
  const target = join(dir, path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, contents)
}

export async function writeFiles(dir: string, files: FixtureFiles): Promise<void> {
  for (const [file, contents] of Object.entries(files)) {
    await writeFileAt(dir, file, contents)
  }
}

export function tempDirSync(prefix: string, files?: FixtureFiles, parent = process.env.TMPDIR ?? tmpdir()): string {
  const dir = mkdtempSync(join(parent, prefix))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  if (files) writeFilesSync(dir, files)
  return dir
}

export async function tempDir(prefix: string, files?: FixtureFiles, options: { parent?: string, keep?: boolean } = {}): Promise<string> {
  const dir = await mkdtemp(join(options.parent ?? tmpdir(), prefix))
  if (!options.keep) onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
  if (files) await writeFiles(dir, files)
  return dir
}
