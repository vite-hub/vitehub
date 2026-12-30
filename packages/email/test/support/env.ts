import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished, vi } from "vitest"

export const outboxStateSymbol = Symbol.for("vitehub.email.outbox")
export const captureStateSymbol = Symbol.for("vitehub.email.devCapture")

export function clearOutboxGlobals(): void {
  Reflect.deleteProperty(globalThis, outboxStateSymbol)
  Reflect.deleteProperty(globalThis, captureStateSymbol)
}

export async function tempDir(prefix = "vitehub-email-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  await Promise.all(Object.entries(files).map(async ([relative, content]) => {
    const file = join(root, relative)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }))
}

export async function createTempProject(prefix = "vitehub-email-", files?: Record<string, string>): Promise<string> {
  const root = await tempDir(prefix)
  await writeFiles(root, { "package.json": JSON.stringify({ private: true }), ...files })
  return root
}

export function useFakeTimers(config?: Parameters<typeof vi.useFakeTimers>[0]): void {
  vi.useFakeTimers(config)
  onTestFinished(() => {
    vi.useRealTimers()
  })
}

export function stubGlobal(name: string, value: unknown): void {
  vi.stubGlobal(name, value)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
}

export function stubEnv(name: string, value: string | undefined): void {
  vi.stubEnv(name, value)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
}
