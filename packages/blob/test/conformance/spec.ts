import { expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"

import type { CapabilityCall } from "../../../internal/test-utils/conformance.ts"
import type { BlobCapabilities } from "../../src/capabilities.ts"
import type { BlobStorage } from "../../src/types.ts"

const path = (name: string) => `conformance/${name}`

function operations(storage: () => BlobStorage): Record<keyof BlobCapabilities, CapabilityCall> {
  return {
    cacheControl: () => storage().put(path("cache-control.txt"), "a", { cacheControl: "no-store" }),
    createOnly: () => storage().put(path("create-only.txt"), "a", { overwrite: false }),
    metadata: () => storage().put(path("metadata.txt"), "a", { metadata: { owner: "conformance" } }),
    ifMatch: () => storage().put(path("if-match.txt"), "a", { ifMatch: "\"missing\"" }),
    multipart: async () => {
      const result = await storage().createMultipartUpload(path("multipart.bin"))
      await result[1]?.abort()
      return result
    },
    signContentLength: () => storage().sign(path("a.txt"), { contentLength: 1, expiresIn: 60, method: "PUT" }),
    signCreateOnly: () => storage().sign(path("a.txt"), { createOnly: true, expiresIn: 60, method: "PUT" }),
    signGet: () => storage().sign(path("a.txt"), { expiresIn: 60, method: "GET" }),
    signMaxSize: () => storage().sign(path("a.txt"), { expiresIn: 60, maxSize: "1MB", method: "PUT" }),
    signPut: () => storage().sign(path("a.txt"), { expiresIn: 60, method: "PUT" }),
  }
}

export function defineBlobConformance(capabilities: BlobCapabilities, storage: () => BlobStorage): void {
  it("exposes the declared capabilities on the store", () => {
    expect(storage().capabilities).toBe(capabilities)
  })
  defineCapabilityConformance({ capabilities, operations: operations(storage), primitive: "BLOB" })
}
