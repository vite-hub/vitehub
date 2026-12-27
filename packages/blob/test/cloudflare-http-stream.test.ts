import { memory } from "files-sdk/memory"
import { expect, it } from "vitest"

import { createDriver } from "../src/drivers/cloudflare.ts"

it("memoizes the HTTP R2 driver and streams ranged reads without buffering the full object", async () => {
  const payload = new Uint8Array(64 * 1024)
  for (let index = 0; index < 16; index++) payload[index] = index + 1
  let adapterCalls = 0
  let headCalls = 0
  let downloadCalls = 0
  let bytesRead = 0

  const driver = createDriver({
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    accountId: "0123456789abcdef0123456789abcdef",
    binding: "BLOB",
    bucketName: "bucket",
    driver: "cloudflare",
    remote: true,
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  }, async () => {
    adapterCalls++
    const base = memory()
    await base.upload("video.bin", payload, { contentType: "application/octet-stream" })
    return {
      ...base,
      async head(key) {
        headCalls++
        return await base.head(key)
      },
      async download(key, options) {
        downloadCalls++
        const result = await base.download(key, options)
        const length = options?.range
          ? (options.range.end ?? payload.byteLength - 1) - (options.range.start ?? 0) + 1
          : payload.byteLength
        bytesRead += length
        return result
      },
    }
  })

  for (let call = 0; call < 3; call++) {
    const stream = await driver.getStream!("video.bin", { range: { length: 16, offset: 0 } })
    expect(stream).toBeTruthy()
    if (!stream) throw new Error("expected stream")
    expect(stream.object.size).toBe(payload.byteLength)
    expect(new Uint8Array(await new Response(stream.body).arrayBuffer())).toEqual(payload.subarray(0, 16))
  }

  expect(adapterCalls).toBe(1)
  expect(headCalls).toBe(3)
  expect(downloadCalls).toBe(3)
  expect(bytesRead).toBe(48)
})
