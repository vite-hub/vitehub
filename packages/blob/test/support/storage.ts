import { createHash } from "node:crypto"

import { expect, onTestFinished, vi } from "vitest"

import { createDriver as createFsDriver } from "../../src/drivers/fs.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { tempRoot } from "./temp-root.ts"

import type { Result } from "@vite-hub/runtime"

import type { BlobDriverAdapter, BlobErrorCode } from "../../src/types.ts"

export const r2Config = {
  accountId: "account",
  accessKeyId: "access-key",
  binding: "BLOB",
  bucketName: "private-audio",
  driver: "cloudflare" as const,
  secretAccessKey: "secret-key",
}

export async function fsDriver(prefix = "vitehub-blob-fs-", parent?: string) {
  const base = await tempRoot(prefix, parent)
  return { base, driver: createFsDriver({ base, driver: "fs" }) }
}

export async function fsStorage(
  prefix = "vitehub-blob-",
  options: Parameters<typeof createBlobStorage>[2] = { images: false },
  store = "default",
) {
  const { base, driver } = await fsDriver(prefix)
  return { base, driver, storage: createBlobStorage(driver, store, options) }
}

export function ok<TResult>(result: Result<TResult, BlobErrorCode>): TResult {
  const [error, value] = result
  expect(error).toBeUndefined()
  if (error) throw error
  return value
}

export function stubDriver(overrides: Partial<BlobDriverAdapter<object>> = {}): BlobDriverAdapter<object> {
  return {
    name: "custom",
    options: {},
    async delete() {},
    get: async () => null,
    getArrayBuffer: async () => null,
    head: async () => null,
    list: async () => ({ cursor: null, folders: [], items: [] }),
    async put() {
      throw new Error("unused")
    },
    ...overrides,
  }
}

export function stubEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
}

export function sha256(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex")
}

export function createGate() {
  let release!: () => void
  let reached!: () => void
  const paused = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    reached = resolve
  })
  return { paused, reached, release, started }
}

export function cliStream() {
  let value = ""
  const bytes: Uint8Array[] = []
  return {
    bytes: () => bytes,
    output: () => value,
    write(chunk: string | Uint8Array) {
      if (typeof chunk !== "string") bytes.push(chunk)
      else value += chunk
      return true
    },
  }
}
