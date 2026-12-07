import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, vi } from "vitest"

import { fsCapabilities } from "../../src/capabilities.ts"
import { createDriver } from "../../src/drivers/fs.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { defineBlobConformance, defineBlobRoundTrips } from "./spec.ts"

import type { BlobStorage } from "../../src/types.ts"

let base: string
let storage: BlobStorage

beforeAll(async () => {
  vi.stubEnv("VITEHUB_SECRET", "conformance-secret-that-is-long-enough-for-blob")
  base = await mkdtemp(join(tmpdir(), "vitehub-blob-conformance-"))
  storage = createBlobStorage(createDriver({ base, driver: "fs" }), "default", { images: false })
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await rm(base, { force: true, recursive: true })
})

defineBlobConformance(fsCapabilities, () => storage)
defineBlobRoundTrips(fsCapabilities, () => storage, { signedLinksReachable: false })
