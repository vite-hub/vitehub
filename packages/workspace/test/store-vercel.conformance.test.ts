import { afterEach, vi } from "vitest"

import { vercelStoreCapabilities } from "../src/core/capabilities.ts"
import { createVercelBlobWorkspaceStore } from "../src/providers/vercel/blob-store.ts"
import { defineStoreConformance } from "./store-conformance.ts"

declare global {
  var __vitehubWorkspaceImportVercelBlobPeer: (() => Promise<unknown>) | undefined
}

const blobs = new Map<string, { body: Uint8Array, uploadedAt: Date }>()
const pathname = (input: string) => (input.startsWith("https://blob.example/") ? input.slice("https://blob.example/".length) : input).split("?")[0] ?? input
const url = (path: string) => `https://blob.example/${path}`

class BlobNotFoundError extends Error {}

const vercelBlob = {
  BlobNotFoundError,
  del: vi.fn(async (input: string | string[]) => {
    for (const item of Array.isArray(input) ? input : [input]) blobs.delete(pathname(item))
  }),
  get: vi.fn(async (input: string) => {
    const current = blobs.get(pathname(input))
    return current
      ? { blob: { contentType: "application/octet-stream", size: current.body.byteLength }, statusCode: 200, stream: new Response(current.body).body }
      : null
  }),
  head: vi.fn(async (path: string) => {
    const current = blobs.get(path)
    if (!current) throw new BlobNotFoundError()
    return { pathname: path, size: current.body.byteLength, uploadedAt: current.uploadedAt, url: url(path) }
  }),
  list: vi.fn(async ({ prefix = "" }: { prefix?: string }) => ({
    blobs: [...blobs.entries()]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, value]) => ({ pathname: path, size: value.body.byteLength, uploadedAt: value.uploadedAt, url: url(path) })),
    cursor: undefined as string | undefined,
    hasMore: false,
  })),
  put: vi.fn(async (path: string, body: Blob | Uint8Array | string) => {
    const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body
    blobs.set(path, { body: bytes, uploadedAt: new Date("2026-01-01T00:00:00.000Z") })
    return { pathname: path, size: bytes.byteLength, url: url(path) }
  }),
}

globalThis.__vitehubWorkspaceImportVercelBlobPeer = async () => vercelBlob

afterEach(() => {
  blobs.clear()
  delete process.env.BLOB_READ_WRITE_TOKEN
})

defineStoreConformance({
  title: "vercel Workspace Store conformance",
  capabilities: vercelStoreCapabilities,
  create: () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    return createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "conformance")
  },
})
