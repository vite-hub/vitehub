import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createDriver } from "../src/drivers/cloudflare-native.ts"
import { createBlobStorage } from "../src/storage.ts"

it("leaves onBeforeUpload to the form when R2 cannot sign a PUT (#6950)", async () => {
  const storage = createBlobStorage(createDriver({ binding: "BLOB", driver: "cloudflare" }))
  expect(storage.capabilities.signPut).toBe(false)
  await fc.assert(fc.asyncProperty(
    fc.stringMatching(/^[a-z]{1,12}$/),
    fc.nat({ max: 1024 }),
    async (name, size) => {
      const request = new Request("https://example.test/files", {
        body: JSON.stringify({ action: "sign", contentType: "text/plain", name, size }),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
      const before: string[] = []
      const result = await storage.handleUpload(request, {
        direct: true,
        ensure: { maxSize: "1KB" },
        onBeforeUpload({ pathname }) { before.push(pathname) },
      })
      expect(result).toEqual([undefined, { action: "form" }])
      expect(before).toEqual([])
    },
  ), propertyRuns())
})
