import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createDriver } from "../src/drivers/cloudflare-native.ts"
import { runWithActiveCloudflareEnv } from "../src/runtime/state.ts"
import { createBlobStorage } from "../src/storage.ts"

import type { BlobMultipartPart } from "../src/types.ts"

const permutations = fc.integer({ min: 1, max: 32 }).chain(count => {
  const ordered = Array.from({ length: count }, (_, i) => ({ etag: `part-${i + 1}`, partNumber: i + 1 }))
  return fc.shuffledSubarray(ordered, { minLength: count }).map(parts => ({ ordered, parts }))
})

it("sends R2 each part with its own ETag in numeric order without changing the caller's array (#6947)", async () => {
  const storage = createBlobStorage(createDriver({ binding: "BLOB", driver: "cloudflare" }), "default")
  await fc.assert(fc.asyncProperty(permutations, async ({ ordered, parts }) => {
    const original = [...parts]
    let received: BlobMultipartPart[] = []
    const bucket = {
      resumeMultipartUpload: (key: string, uploadId: string) => ({
        key,
        uploadId,
        async complete(input: BlobMultipartPart[]) {
          received = input
          return { key }
        },
      }),
    }
    await runWithActiveCloudflareEnv({ BLOB: bucket }, async () => {
      const [error, upload] = await storage.resumeMultipartUpload("data.bin", "upload")
      expect(error).toBeUndefined()
      expect((await upload!.complete(parts))[0]).toBeUndefined()
    })
    expect(received).toEqual(ordered)
    expect(parts).toEqual(original)
  }), propertyRuns())
})
