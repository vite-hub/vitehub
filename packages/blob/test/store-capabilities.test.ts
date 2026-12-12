import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { afterEach, describe, expect, it, vi } from "vitest"

import { azureCapabilities, cloudflareCapabilities, fsCapabilities, gcsCapabilities, minioCapabilities, netlifyBlobsCapabilities, s3Capabilities, vercelCapabilities } from "../src/capabilities.ts"
import { cloudflareHttpCapabilities } from "../src/internal/capability-variants.ts"
import { blobDriverCapabilities } from "../src/internal/driver-capabilities.ts"
import { blobStoreCapabilities } from "../src/internal/store-capabilities.ts"

import type { BlobDriverAdapter, ResolvedBlobStoreConfig } from "../src/types.ts"

const fsStore = { base: "/tmp/blob", driver: "fs" } as ResolvedBlobStoreConfig

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("blobStoreCapabilities", () => {
  it("reports no signing for an Azure SAS-only store", () => {
    const store = { container: "assets", driver: "azure", secretEnv: { sasToken: "TEST_AZURE_SAS" } } as const
    expect(blobStoreCapabilities(store)).toMatchObject({ multipart: true, signGet: false, signPut: false })
    expect(blobStoreCapabilities({ ...store, secretEnv: { ...store.secretEnv, accountKey: "TEST_AZURE_KEY" } })).toMatchObject({ signGet: true, signPut: true })
  })

  it("turns signing off for a Vercel store without a token", () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "")
    const flags = blobStoreCapabilities({ access: "public", driver: "vercel" } as ResolvedBlobStoreConfig)
    expect(flags.signPut).toBe(false)
    expect(flags.multipart).toBe(true)
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_x")
    expect(blobStoreCapabilities({ access: "public", driver: "vercel" } as ResolvedBlobStoreConfig).signPut).toBe(true)
  })

  it("reports fs flags for the Cloudflare dev fallback and no signing for a binding without credentials", () => {
    const base = { binding: "BLOB_NOT_THERE", driver: "cloudflare" }
    expect(blobStoreCapabilities({ ...base, localFallback: fsStore } as unknown as ResolvedBlobStoreConfig)).toBe(fsCapabilities)
    vi.stubGlobal("BLOB_BOUND", {})
    const unsigned = blobStoreCapabilities({ binding: "BLOB_BOUND", driver: "cloudflare" } as unknown as ResolvedBlobStoreConfig)
    expect(unsigned.signGet).toBe(false)
    expect(unsigned.createOnly).toBe(true)
    expect(unsigned.nativeRange).toBe(true)
    vi.unstubAllGlobals()
  })

  it("reports nativeRange accurately across all built-in drivers and variants", () => {
    expect(fsCapabilities.nativeRange).toBe(false)
    expect(cloudflareCapabilities.nativeRange).toBe(true)
    expect(cloudflareHttpCapabilities.nativeRange).toBe(false)
    expect(s3Capabilities.nativeRange).toBe(true)
    expect(minioCapabilities.nativeRange).toBe(true)
    expect(gcsCapabilities.nativeRange).toBe(true)
    expect(azureCapabilities.nativeRange).toBe(true)
    expect(vercelCapabilities.nativeRange).toBe(false)
    expect(netlifyBlobsCapabilities.nativeRange).toBe(false)

    for (const capabilities of [fsCapabilities, cloudflareHttpCapabilities, vercelCapabilities, netlifyBlobsCapabilities]) {
      expect(inspectCapabilities(capabilities)?.reasons.nativeRange).toBeTruthy()
    }

    expect(blobStoreCapabilities({ driver: "netlify-blobs" } as ResolvedBlobStoreConfig).nativeRange).toBe(false)
    expect(blobStoreCapabilities({ bucket: "assets", driver: "s3" } as ResolvedBlobStoreConfig).nativeRange).toBe(true)
    expect(blobStoreCapabilities({ access: "public", driver: "vercel" } as ResolvedBlobStoreConfig).nativeRange).toBe(false)
    expect(blobStoreCapabilities({ binding: "BLOB_HTTP", driver: "cloudflare" } as ResolvedBlobStoreConfig).nativeRange).toBe(false)
  })

  it("requires custom drivers to declare nativeRange even if they implement getStream()", () => {
    const baseDriver: BlobDriverAdapter<unknown> = {
      delete: async () => {},
      get: async () => null,
      getArrayBuffer: async () => null,
      head: async () => null,
      list: async () => ({ cursor: null, folders: [], items: [] }),
      name: "memory",
      options: {},
      put: async pathname => ({ contentType: "application/octet-stream", etag: "", metadata: {}, pathname, size: 0, uploadedAt: new Date() }),
    }

    const buffered = blobDriverCapabilities(baseDriver)
    expect(buffered.nativeRange).toBe(false)

    const streamingDriver = { ...baseDriver, getStream: async () => null }
    const streaming = blobDriverCapabilities(streamingDriver)
    expect(streaming.nativeRange).toBe(false)
    expect(inspectCapabilities(streaming)?.reasons.nativeRange).toContain("does not declare")

    const declared = blobDriverCapabilities({ ...streamingDriver, capabilities: { ...streaming, nativeRange: true } })
    expect(declared.nativeRange).toBe(true)
  })
})
