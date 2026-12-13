import { setImmediate } from "node:timers/promises"

import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createMultipartUploader } from "../src/client.ts"

it("stops reporting progress when concurrent part replies arrive after abort (#6949)", async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 1, max: 8 }),
    fc.integer({ min: 1, max: 6 }),
    async (partCount, concurrency) => {
      const progress: number[] = []
      const actions: string[] = []
      const fetch: typeof globalThis.fetch = async (input) => {
        const url = new URL(String(input))
        const action = url.pathname.split("/")[1]!
        actions.push(action)
        if (action === "create") return Response.json({ pathname: "file.bin", uploadId: "id" })
        if (action === "abort") return Response.json({ action })
        const partNumber = Number(url.searchParams.get("partNumber"))
        await setImmediate()
        return Response.json({ part: { etag: String(partNumber), partNumber } })
      }
      const upload = createMultipartUploader("https://example.test", { concurrency, fetch, onProgress: n => progress.push(n), partSize: 1 })
      const task = upload(new File([new Uint8Array(partCount)], "file.bin"))
      await setImmediate()
      await task.abort()
      expect(await task.completed).toBeUndefined()
      await setImmediate()
      expect(actions).toEqual(["create", ...Array(Math.min(concurrency, partCount)).fill("upload"), "abort"])
      expect(progress).toEqual([0])
    },
  ), propertyRuns())
})
