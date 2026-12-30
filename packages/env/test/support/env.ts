import { mkdtempSync, rmSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished, vi } from "vitest"

import { createSourceContext, resolveBuildConfig, resolveEnvEntries } from "../../src/core/resolve.ts"

type EnvRecord = Parameters<typeof resolveBuildConfig>[0]
type ResolveEnvOptions = Parameters<typeof resolveEnvEntries>[1]
type ResolveDefineOptions = Parameters<typeof resolveBuildConfig>[1]

export async function tempDir(prefix = "vitehub-env-", parent?: string): Promise<string> {
  if (parent) await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent ?? tmpdir(), prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}

export function tempDirSync(prefix = "vitehub-env-", parent?: string): string {
  const dir = mkdtempSync(join(parent ?? tmpdir(), prefix))
  onTestFinished(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  await Promise.all(Object.entries(files).map(async ([relative, content]) => {
    const file = join(root, relative)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content, "utf8")
  }))
}

export function stubEnv(name: string, value: string | undefined): void {
  vi.stubEnv(name, value)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
}

export function useFakeTimers(config?: Parameters<typeof vi.useFakeTimers>[0]): void {
  vi.useFakeTimers(config)
  onTestFinished(() => {
    vi.useRealTimers()
  })
}

export function captureError<T = Error>(operation: () => unknown): T {
  try {
    operation()
  }
  catch (error) {
    return error as T
  }
  throw new Error("Expected operation to throw.")
}

export function flipBase64UrlByte(sealed: string, index: number): string {
  const bytes = Uint8Array.from(atob(sealed.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0))
  bytes[index]! ^= 1
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function resolvePublicEnv(
  declarations: EnvRecord,
  env: Record<string, string | undefined>,
  options: Partial<ResolveEnvOptions> = {},
) {
  return resolveEnvEntries(declarations as Parameters<typeof resolveEnvEntries>[0], {
    context: createSourceContext({ env, mode: "build", rootDir: process.cwd() }),
    exposure: "build public",
    section: "env.public",
    timing: "test",
    ...options,
  })
}

export function resolveDefineEnv(
  declarations: EnvRecord,
  env: Record<string, string | undefined>,
  options: Partial<ResolveDefineOptions> = {},
) {
  return resolveBuildConfig(declarations, {
    context: createSourceContext({ env, mode: "build", rootDir: process.cwd() }),
    exposure: "compile-time replacement",
    section: "env.define",
    timing: "test",
    ...options,
  })
}
