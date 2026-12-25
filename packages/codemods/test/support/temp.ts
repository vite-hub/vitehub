import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

import { onTestFinished } from "vitest"

export const packageRoot = fileURLToPath(new URL("../..", import.meta.url))
export const fixturesDir = join(packageRoot, "test/fixtures")
const scratchRoot = join(packageRoot, ".tmp")

async function trackedDir(base: string, prefix: string): Promise<string> {
  await mkdir(base, { recursive: true })
  const directory = await mkdtemp(join(base, prefix))
  onTestFinished(async () => {
    await rm(directory, { recursive: true, force: true })
  })
  return directory
}

export function tempDir(prefix = "vitehub-codemods-"): Promise<string> {
  return trackedDir(tmpdir(), prefix)
}

export function scratchDir(prefix = "app-"): Promise<string> {
  return trackedDir(scratchRoot, prefix)
}

export async function writeFiles(cwd: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(cwd, path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content)
  }
}

export async function createApp(files: Record<string, string>, options?: { prefix?: string, inTmp?: boolean }): Promise<string> {
  const cwd = options?.inTmp ? await tempDir(options.prefix) : await scratchDir(options?.prefix)
  await writeFiles(cwd, files)
  return cwd
}

export async function copyFixture(name: string, options?: { prefix?: string, inTmp?: boolean }): Promise<string> {
  const cwd = options?.inTmp ? await tempDir(options.prefix) : await scratchDir(options?.prefix ?? `${name}-`)
  await cp(join(fixturesDir, name, "input"), cwd, { recursive: true })
  return cwd
}

export function readText(cwd: string, path: string): Promise<string> {
  return readFile(join(cwd, path), "utf8")
}

export async function readDependencies(cwd: string): Promise<Record<string, string>> {
  return JSON.parse(await readText(cwd, "package.json")).dependencies
}

export async function snapshotDir(directory: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files[relative(directory, path)] = await readFile(path, "utf8")
  }
  return files
}
