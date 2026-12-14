import fc from "fast-check"
import { memory } from "files-sdk/memory"
import { expect, it } from "vitest"

import { hostileJson, propertyRuns } from "../../internal/test-utils/property.ts"
import { createFilesSdkDriver } from "../src/drivers/files-sdk.ts"
import { createBlobStorage } from "../src/storage.ts"

it("deduplicates uploads again after the indexed file is deleted or replaced (#6942)", async () => {
  await fc.assert(fc.asyncProperty(hostileJson, fc.boolean(), async (value, remove) => {
    const storage = createBlobStorage(createFilesSdkDriver({ bucket: "assets", driver: "s3" }, () => memory()))
    const body = JSON.stringify(value)
    expect((await storage.media.put("first.json", body))[0]).toBeUndefined()
    const [error] = remove ? await storage.delete("first.json") : await storage.put("first.json", body + "\n")
    expect(error).toBeUndefined()

    const [uploadError, upload] = await storage.media.put("second.json", body, { dedupe: true })
    expect(uploadError).toBeUndefined()
    expect(upload?.pathname).toBe("second.json")
    const [repeatError, repeat] = await storage.media.put("third.json", body, { dedupe: true })
    expect(repeatError).toBeUndefined()
    expect(repeat?.pathname).toBe("second.json")
    expect(await storage.head("third.json")).toEqual([undefined, null])
  }), propertyRuns())
})
