// @ts-expect-error cloudflare:workers is provided by the workerd test runtime.
import { env } from "cloudflare:workers"
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createDriver, getOptionalBucket } from "../src/drivers/cloudflare-native.ts"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "../src/runtime/state.ts"
import { createBlobStorage } from "../src/storage.ts"

import type { BlobPutBody, BlobPutCondition, BlobPutOptions, BlobStorage } from "../src/types.ts"

const encoder = new TextEncoder()

function writeInto(stream: TransformStream<Uint8Array, Uint8Array>, chunks: Uint8Array[]) {
  const writer = stream.writable.getWriter()
  void (async () => {
    try {
      for (const chunk of chunks) await writer.write(chunk)
      await writer.close()
    }
    catch {
      // Closed or aborted by the consumer on mismatch or conflict.
    }
  })()
  return stream.readable
}

const unknownLengthStream = (...texts: string[]) =>
  writeInto(new TransformStream<Uint8Array, Uint8Array>(), texts.map(text => encoder.encode(text)))

function fixedLengthReadable(text: string) {
  const bytes = encoder.encode(text)
  const FixedLengthStream = Reflect.get(globalThis, "FixedLengthStream") as new (length: number) => TransformStream<Uint8Array, Uint8Array>
  return writeInto(new FixedLengthStream(bytes.byteLength), [bytes])
}

function identityReadable(text: string) {
  const IdentityTransformStream = Reflect.get(globalThis, "IdentityTransformStream") as new () => TransformStream<Uint8Array, Uint8Array>
  return writeInto(new IdentityTransformStream(), [encoder.encode(text)])
}

function delayedStream(first: string | undefined, afterDelay: () => Uint8Array | Error) {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      if (first !== undefined) controller.enqueue(encoder.encode(first))
      await new Promise(resolve => setTimeout(resolve, 20))
      const next = afterDelay()
      if (next instanceof Error) controller.error(next)
      else {
        controller.enqueue(next)
        controller.close()
      }
    },
  })
}

const r2Storage = () => createBlobStorage(createDriver({ binding: "BLOB", driver: "cloudflare" }), "default", { images: false })
const readText = async (storage: BlobStorage, pathname: string) => await (await storage.get(pathname))[1]?.text()

async function expectFailedPut(
  storage: BlobStorage,
  pathname: string,
  body: BlobPutBody,
  options: BlobPutOptions & BlobPutCondition,
  expectedCause: { code?: string, message?: string },
) {
  const [error] = await storage.put(pathname, body, { contentType: "text/plain", ...options })
  expect(error?.code).toBe("BLOB_OPERATION_FAILED")
  if (expectedCause.code) expect(error?.cause).toMatchObject({ code: expectedCause.code })
  if (expectedCause.message) expect(String((error?.cause as Error | undefined)?.message)).toContain(expectedCause.message)
  expect((await storage.head(pathname))[1]).toBeNull()
}

describe("Cloudflare R2 binding streams", () => {
  beforeEach(() => setActiveCloudflareEnv(env as Record<string, unknown>))
  afterEach(() => clearActiveCloudflareEnv())

  it("copies the R2 body stream and its metadata directly even without navigator", async () => {
    expect(globalThis.navigator).toBeUndefined()
    const storage = r2Storage()
    const options = { cacheControl: "max-age=60", contentType: "image/png", metadata: { alt: "cat" } }
    expect((await storage.put("a.png", "image", options))[0]).toBeUndefined()
    const bucket = getOptionalBucket({ binding: "BLOB", driver: "cloudflare" })!
    const put = vi.spyOn(bucket, "put")
    onTestFinished(() => put.mockRestore())

    const [error, copy] = await storage.copy("a.png", "b.png")

    expect(error).toBeUndefined()
    expect(put).toHaveBeenCalledWith("b.png", expect.any(ReadableStream), expect.anything())
    expect(copy).toMatchObject({ ...options, pathname: "b.png", size: 5 })
    expect(await readText(storage, "b.png")).toBe("image")
    expect((await storage.copy("missing.png", "c.png"))[0]?.code).toBe("BLOB_NOT_FOUND")
  })

  it("stores an unknown-length ReadableStream when contentLength is given for put() and putIf()", async () => {
    const storage = r2Storage()
    const [putError, putObject] = await storage.put("stream/normal.txt", unknownLengthStream("ab", "c"), {
      contentLength: "3",
      contentType: "text/plain",
      metadata: { source: "stream" },
    })
    expect(putError).toBeUndefined()
    expect(putObject).toMatchObject({ contentType: "text/plain", metadata: { source: "stream" }, pathname: "stream/normal.txt", size: 3 })
    expect(await readText(storage, "stream/normal.txt")).toBe("abc")

    const [identityError, identityObject] = await storage.put("stream/identity.txt", identityReadable("xyz"), { contentLength: "3", contentType: "text/plain" })
    expect(identityError).toBeUndefined()
    expect(identityObject?.size).toBe(3)
    expect(await readText(storage, "stream/identity.txt")).toBe("xyz")

    const [createError, created] = await storage.put("stream/create.txt", unknownLengthStream("abc"), { contentLength: "3", contentType: "text/plain", overwrite: false })
    expect(createError).toBeUndefined()
    expect(created?.size).toBe(3)
    expect(await readText(storage, "stream/create.txt")).toBe("abc")

    const [replaceError, replaced] = await storage.put("stream/create.txt", unknownLengthStream("wxyz"), { contentLength: "4", contentType: "text/plain", ifMatch: created!.etag })
    expect(replaceError).toBeUndefined()
    expect(replaced?.size).toBe(4)
    expect(await readText(storage, "stream/create.txt")).toBe("wxyz")
  })

  it("stores an empty ReadableStream when contentLength is \"0\" and rejects extra or non-byte chunks", async () => {
    const storage = r2Storage()
    const [error, object] = await storage.put("stream/empty.txt", unknownLengthStream(""), { contentLength: "0", contentType: "text/plain" })
    expect(error).toBeUndefined()
    expect(object?.size).toBe(0)
    expect(await readText(storage, "stream/empty.txt")).toBe("")

    await expectFailedPut(storage, "stream/empty-mismatch.txt", delayedStream(undefined, () => new Uint8Array([1])), { contentLength: "0" }, { code: "BLOB_PUT_STREAM_INVALID" })
    const nonByte = new ReadableStream({ start(controller) { controller.enqueue("x"); controller.close() } })
    await expectFailedPut(storage, "stream/empty-non-byte.txt", nonByte, { contentLength: "0" }, { code: "BLOB_PUT_STREAM_INVALID" })

    const stuckCancel = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([1])) }, cancel: () => new Promise(() => {}) })
    await expectFailedPut(storage, "stream/empty-stuck-cancel.txt", stuckCancel, { contentLength: "0" }, { code: "BLOB_PUT_STREAM_INVALID" })
  })

  it("fails without storing a truncated object when the stream length or chunk type is invalid", async () => {
    const storage = r2Storage()
    await expectFailedPut(storage, "stream/short.txt", unknownLengthStream("ab"), { contentLength: "3" }, { code: "BLOB_PUT_STREAM_INVALID" })
    await expectFailedPut(storage, "stream/long.txt", unknownLengthStream("abcd"), { contentLength: "3" }, { code: "BLOB_PUT_STREAM_INVALID" })
    await expectFailedPut(storage, "stream/delayed-long.txt", delayedStream("abc", () => encoder.encode("d")), { contentLength: "3" }, { code: "BLOB_PUT_STREAM_INVALID" })
    await expectFailedPut(storage, "stream/long-create.txt", unknownLengthStream("abcd"), { contentLength: "3", overwrite: false }, { code: "BLOB_PUT_STREAM_INVALID" })
    const nonByte = new ReadableStream({ start(controller) { controller.enqueue("abc"); controller.close() } })
    await expectFailedPut(storage, "stream/non-byte.txt", nonByte, { contentLength: "3" }, { code: "BLOB_PUT_STREAM_INVALID" })
  })

  it("returns BLOB_CONFLICT on putIf() when a condition does not hold", async () => {
    const storage = r2Storage()
    const [, existing] = await storage.put("stream/conflict.txt", "keep", { contentType: "text/plain" })

    const [createConflict] = await storage.put("stream/conflict.txt", unknownLengthStream("new"), { contentLength: "3", contentType: "text/plain", overwrite: false })
    expect(createConflict?.code).toBe("BLOB_CONFLICT")

    const [replaceConflict] = await storage.put("stream/conflict.txt", unknownLengthStream("new"), { contentLength: "3", contentType: "text/plain", ifMatch: `"wrong-${existing!.etag}"` })
    expect(replaceConflict?.code).toBe("BLOB_CONFLICT")
    expect(await readText(storage, "stream/conflict.txt")).toBe("keep")
  })

  it("leaves bodies with a known length unchanged", async () => {
    const storage = r2Storage()
    const cases: [string, BlobPutBody, BlobPutOptions, string][] = [
      ["known/string.txt", "hello", { contentLength: "5", contentType: "text/plain" }, "hello"],
      ["known/buffer.bin", encoder.encode("array").buffer, { contentLength: "5" }, "array"],
      ["known/blob.txt", new Blob(["blob"], { type: "text/plain" }), { contentLength: "4" }, "blob"],
      ["known/fixed-no-opt.txt", fixedLengthReadable("fix"), { contentType: "text/plain" }, "fix"],
      ["known/fixed-opt.txt", fixedLengthReadable("fix"), { contentLength: "3", contentType: "text/plain" }, "fix"],
    ]
    for (const [pathname, body, options, expected] of cases) {
      const [error] = await storage.put(pathname, body, options)
      expect(error).toBeUndefined()
      expect(await readText(storage, pathname)).toBe(expected)
    }
  })

  it("ignores invalid contentLength values and lets R2 reject an unknown-length stream", async () => {
    const storage = r2Storage()
    for (const contentLength of ["", " ", "-1", "1.5", "abc", "9007199254740992"]) {
      await expectFailedPut(storage, "stream/invalid.txt", unknownLengthStream("abc"), { contentLength }, { message: "known length" })
    }
  })

  it("surfaces source stream errors cleanly without storing a partial object", async () => {
    const storage = r2Storage()
    await expectFailedPut(storage, "stream/failing.txt", delayedStream("abc", () => new Error("boom")), { contentLength: "3" }, { message: "boom" })
  })

  it("returns an R2 error that comes before the body without waiting for the source", async () => {
    const storage = r2Storage()
    const [, existing] = await storage.put("stream/early.txt", "keep", { contentType: "text/plain" })
    let cancelled = false
    const waiting = new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
    const [error] = await storage.put("stream/early.txt", waiting, { contentLength: "3", ifMatch: `"${existing!.etag}"` })
    expect(error).toBeDefined()
    await vi.waitFor(() => expect(cancelled).toBe(true))
    expect(await readText(storage, "stream/early.txt")).toBe("keep")
  })
})
