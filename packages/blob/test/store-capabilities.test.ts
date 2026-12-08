import { afterEach, describe, expect, it, vi } from "vitest"

import { fsCapabilities } from "../src/capabilities.ts"
import { blobStoreCapabilities } from "../src/internal/store-capabilities.ts"

import type { ResolvedBlobStoreConfig } from "../src/types.ts"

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
    vi.unstubAllGlobals()
  })
})
