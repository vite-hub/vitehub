import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

export async function tempDir(prefix = "vitehub-internal-", baseDir = tmpdir()): Promise<string> {
  const dir = await mkdtemp(join(baseDir, prefix))
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

export function tempDirSync(prefix = "vitehub-internal-", baseDir = tmpdir()): string {
  const dir = mkdtempSync(join(baseDir, prefix))
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

export async function writeText(filePath: string, content: string | Uint8Array): Promise<string> {
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, content)
  return filePath
}

export async function writeJson(filePath: string, value: unknown, pretty = false): Promise<string> {
  return await writeText(filePath, pretty ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value))
}

export async function readJson<T = Record<string, unknown>>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T
}

export async function writeFiles(root: string, files: Record<string, string | Uint8Array>): Promise<string> {
  await Promise.all(Object.entries(files).map(([file, content]) => writeText(join(root, file), content)))
  return root
}

export function writeFilesSync(root: string, files: Record<string, string | Uint8Array>): string {
  for (const [file, content] of Object.entries(files)) {
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return root
}

export async function tempProject(prefix = "vitehub-internal-", files: Record<string, string | Uint8Array> = {}): Promise<string> {
  const root = await tempDir(prefix)
  return await writeFiles(root, files)
}

export function tempProjectSync(prefix = "vitehub-internal-", files: Record<string, string | Uint8Array> = {}): string {
  const root = tempDirSync(prefix)
  return writeFilesSync(root, files)
}

export async function writePackage(
  packageDir: string,
  manifest: Record<string, unknown>,
  files: Record<string, string | Uint8Array> = {},
): Promise<string> {
  await Promise.all([
    writeJson(join(packageDir, "package.json"), manifest),
    writeFiles(packageDir, files),
  ])
  return packageDir
}

export function stubProcessEnv(values: Record<string, string | undefined>): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key])
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  onTestFinished(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

export function autoClose<T extends { close: () => void, isOpen?: boolean }>(resource: T): T {
  onTestFinished(() => {
    if (resource.isOpen !== false) resource.close()
  })
  return resource
}
