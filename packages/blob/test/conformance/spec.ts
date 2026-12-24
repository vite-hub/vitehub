import { describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"

import type { CapabilityCall } from "../../../internal/test-utils/conformance.ts"
import type { Result } from "@vite-hub/runtime"
import type { BlobCapabilities } from "../../src/capabilities.ts"
import type { BlobErrorCode, BlobStorage } from "../../src/types.ts"

const defaultPath = (name: string) => `conformance/${name}`

function operations(storage: () => BlobStorage, path: typeof defaultPath): Omit<Record<keyof BlobCapabilities, CapabilityCall>, "nativeRange"> {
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

export function defineBlobConformance(capabilities: BlobCapabilities, storage: () => BlobStorage, options: { path?: typeof defaultPath } = {}): void {
  const path = options.path ?? defaultPath
  it("exposes the declared capabilities on the store", () => {
    expect(storage().capabilities).toBe(capabilities)
  })
  it.runIf(capabilities.nativeRange)("keeps the object metadata when the range selects no bytes", async () => {
    const key = path("empty-range.txt")
    expectOk(await storage().put(key, "abc"))
    for (const range of [{ offset: 1, length: 0 }, { suffix: 0 }, { offset: 3, length: 1 }]) {
      const stream = expectOk(await storage().stream(key, { range }))
      expect(stream?.object.size).toBe(3)
      expect(await new Response(stream?.body).text()).toBe("")
    }
  })
  it.runIf(capabilities.nativeRange)("answers a bounded range starting at the end with 416", async () => {
    const key = path("empty-object.txt")
    expectOk(await storage().put(key, ""))
    const request = new Request("https://example.test/file", { headers: { range: "bytes=0-1" } })
    const response = await storage().serve(request, key)
    expect(response.status).toBe(416)
    expect(response.headers.get("content-range")).toBe("bytes */0")
  })
  defineCapabilityConformance({ capabilities, facts: ["nativeRange"], operations: operations(storage, path), primitive: "BLOB" })
}

const partSize = 5 * 1024 * 1024

function expectOk<T>(result: Result<T, BlobErrorCode>): T {
  const [error, data] = result
  expect(error).toBeUndefined()
  return data as T
}

export function defineBlobRoundTrips(capabilities: BlobCapabilities, storage: () => BlobStorage, options: { path?: typeof defaultPath, signedLinksReachable?: boolean, signsContentType?: boolean } = {}): void {
  const path = options.path ?? defaultPath
  describe("round trips", () => {
    it.runIf(capabilities.createOnly && capabilities.ifMatch)("writes only when the condition holds", async () => {
      const key = path("condition.txt")
      const code = async (body: string, options: Parameters<BlobStorage["put"]>[2]) => (await storage().put(key, body, options))[0]?.code
      expect(await code("zero", { ifMatch: "\"missing\"" })).toBe("BLOB_CONFLICT")
      const created = expectOk(await storage().put(key, "one", { cacheControl: "no-store", contentType: "text/x-note", metadata: { owner: "ana" }, overwrite: false }))
      expect(expectOk(await storage().head(key))).toMatchObject({ contentType: "text/x-note", etag: created.etag, metadata: { owner: "ana" }, size: 3 })
      expect(await code("two", { overwrite: false })).toBe("BLOB_CONFLICT")
      const attempts = await Promise.all(["a", "b", "c"].map(body => code(body, { ifMatch: created.etag })))
      expect(attempts.toSorted()).toEqual(["BLOB_CONFLICT", "BLOB_CONFLICT", undefined])
      expect(await code("late", { ifMatch: created.etag })).toBe("BLOB_CONFLICT")
      expect(await expectOk(await storage().get(key))?.text()).toBe(["a", "b", "c"][attempts.indexOf(undefined)])
    })

    it.runIf(capabilities.multipart)("uploads two parts, resumes the upload, and completes it", async () => {
      const first = new Uint8Array(partSize).fill(1)
      const upload = expectOk(await storage().createMultipartUpload(path("multipart-round-trip.bin"), { contentType: "application/octet-stream" }))
      const firstPart = expectOk(await upload.uploadPart(1, first))
      const resumed = expectOk(await storage().resumeMultipartUpload(upload.pathname, upload.uploadId))
      const secondPart = expectOk(await resumed.uploadPart(2, "tail"))
      const object = expectOk(await resumed.complete([secondPart, firstPart]))
      expect(object.size).toBe(partSize + 4)
      const body = expectOk(await storage().get(upload.pathname))
      expect(body?.size).toBe(partSize + 4)
      expect(new Uint8Array(await body!.arrayBuffer()).at(-1)).toBe("l".charCodeAt(0))
    })

    it.runIf(capabilities.multipart)("aborts a multipart upload and stores no object", async () => {
      const upload = expectOk(await storage().createMultipartUpload(path("multipart-abort.bin")))
      expectOk(await upload.uploadPart(1, "part"))
      expectOk(await upload.abort())
      expect(expectOk(await storage().head(upload.pathname))).toBeNull()
    })

    it("reads only the requested range", async () => {
      expectOk(await storage().put(path("range.txt"), "abcdefghij", { contentType: "text/plain" }))
      const read = async (range?: { offset: number, length?: number } | { suffix: number }) => {
        const stream = expectOk(await storage().stream(path("range.txt"), { range }))
        expect(stream?.object.size).toBe(10)
        return await new Response(stream?.body).text()
      }
      expect(await read()).toBe("abcdefghij")
      expect(await read({ offset: 2, length: 3 })).toBe("cde")
      expect(await read({ offset: 7 })).toBe("hij")
      expect(await read({ suffix: 4 })).toBe("ghij")
      expect(await read({ offset: 20 })).toBe("")
      expect(expectOk(await storage().stream(path("range-missing.txt"), { range: { offset: 0, length: 1 } }))).toBeNull()
    })

    it("gives a public URL or null", async () => {
      const url = expectOk(await storage().url(path("range.txt")))
      expect(url === null || typeof url === "string").toBe(true)
    })

    it.runIf(capabilities.signPut && capabilities.signGet && options.signedLinksReachable !== false)("uploads and reads through signed links", async () => {
      const put = expectOk(await storage().sign(path("signed.txt"), { contentType: options.signsContentType === false ? undefined : "text/plain", expiresIn: 60, method: "PUT" }))
      const uploaded = await fetch(put.url, { body: "signed body", headers: put.headers, method: "PUT" })
      expect(uploaded.ok).toBe(true)
      const get = expectOk(await storage().sign(path("signed.txt"), { expiresIn: 60, method: "GET" }))
      expect(await (await fetch(get.url, { headers: get.headers })).text()).toBe("signed body")
    })
  })
}
