import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"

import { onTestFinished } from "vitest"

import type { SetupLinkFile } from "../../src/setup/index.ts"

export const pnpmManifest: string = JSON.stringify({ name: "app", packageManager: "pnpm@10.0.0", type: "module" })

export function viteConfig(options: string): string {
  return `import { defineConfig } from "vite"\nimport { vitehub } from "vite-hub"\n\nexport default defineConfig({\n  plugins: [vitehub(${options})],\n})\n`
}

export async function tempDir(prefix = "vitehub-cli-", baseDir = tmpdir()): Promise<string> {
  const dir = await mkdtemp(join(baseDir, prefix))
  onTestFinished(async () => {
    await rm(dir, { force: true, recursive: true })
  })
  return dir
}

export async function createProject(files: Record<string, string> = {}, prefix = "vitehub-cli-setup-", baseDir = tmpdir()): Promise<string> {
  const root = await tempDir(prefix, baseDir)
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), content)
  }
  return root
}

export function viteProject(options = '{ host: "node" }', files: Record<string, string> = {}): Promise<string> {
  return createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(options), ...files })
}

export function nuxtProject(config: string, files: Record<string, string> = {}): Promise<string> {
  return createProject({ "package.json": pnpmManifest, "nuxt.config.ts": `export default defineNuxtConfig({ ${config} })\n`, ...files })
}

export async function snapshot(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  return Object.fromEntries(await Promise.all(files.map(async file => [relative(root, file), await readFile(file, "utf8")] as const)))
}

export function readText(root: string, file: string): Promise<string> {
  return readFile(join(root, file), "utf8")
}

export async function readJson<T = Record<string, unknown>>(root: string, file: string): Promise<T> {
  return JSON.parse(await readText(root, file)) as T
}

export function readLink<T = SetupLinkFile>(root: string): Promise<T> {
  return readJson<T>(root, ".vitehub/link.json")
}
