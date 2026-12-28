import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

export async function tempDir(prefix = "vitehub-auth-", parent = tmpdir()): Promise<string> {
  const dir = await mkdtemp(join(parent, prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}

export function tempDirSync(prefix = "vitehub-auth-", parent = tmpdir()): string {
  const dir = mkdtempSync(join(parent, prefix))
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

export async function writeFiles(root: string, files: Record<string, string | readonly string[]>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, typeof content === "string" ? content : [...content, ""].join("\n"))
  }
}

export async function writeAuthFile(root: string, body: readonly string[] = ["  appName: 'ViteHub',"], path = "server/auth.ts"): Promise<string> {
  await writeFiles(root, {
    [path]: [
      "import { defineAuth } from '@vite-hub/auth'",
      "export default defineAuth({",
      ...body,
      "})",
    ],
  })
  return join(root, path)
}

export function writeAuthSourceSync(root: string, source: string, path = "server/auth.ts"): string {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `import { defineAuth } from '@vite-hub/auth'\n${source}\n`)
  return file
}
