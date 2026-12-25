import { readFile } from "node:fs/promises"

import * as photon from "@cf-wasm/photon"
import sharp from "sharp"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { createPhotonImageTransformer } from "../src/media/photon.ts"
import { mediaPicture } from "../src/media/responsive.ts"
import { jpegOrientation, probeImage } from "../src/media/probe.ts"
import { resolveBlobImages, selectImageTransformer } from "../src/media/transformers.ts"
import { setBlobPhotonLoader } from "../src/runtime/state.ts"
import { createBlobStorage } from "../src/storage.ts"
import { ok } from "./support/storage.ts"
import { tempRoot } from "./support/temp-root.ts"
import type { BlobImageOperation } from "../src/media/types.ts"
import type { BlobImageVariant } from "../src/media/variant.ts"

const fixture = (name: string) => readFile(new URL(`./fixtures/photon/${name}`, import.meta.url))
const transformer = createPhotonImageTransformer()

async function transform(bytes: Uint8Array, operation: BlobImageOperation) {
  const output = await transformer.transform(new Blob([new Uint8Array(bytes)]), operation)
  return { output, bytes: new Uint8Array(await output.arrayBuffer()) }
}

async function colors(bytes: Uint8Array, reference?: (image: ReturnType<typeof sharp>) => ReturnType<typeof sharp>, at = [0.25, 0.75]) {
  const { data, info } = await (reference ?? (image => image))(sharp(bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return at.flatMap(y => at.map((x) => {
    const offset = (Math.floor(info.height * y) * info.width + Math.floor(info.width * x)) * 4
    return [...data.subarray(offset, offset + 4)]
  }))
}

const palette = { blue: [0, 0, 255], green: [0, 255, 0], red: [255, 0, 0], yellow: [255, 255, 0] }

function names(samples: number[][]) {
  return samples.map(sample => Object.entries(palette)
    .map(([name, rgb]) => ({ distance: rgb.reduce((sum, channel, index) => sum + (channel - sample[index]!) ** 2, 0), name }))
    .sort((left, right) => left.distance - right.distance)[0]!.name)
}

function expectColors(actual: number[][], expected: number[][]) {
  expect(names(actual)).toEqual(names(expected))
}

describe("photon image transformer", () => {
  it.each([false, true])("turns a JPEG with EXIF orientation 6 upright and drops its metadata (later XMP: %s)", async (laterXmp) => {
    let source = await fixture("orientation-6.jpg")
    if (laterXmp) {
      const exifStart = source.indexOf(Buffer.from("Exif\0\0")) - 4
      const afterExif = exifStart + 2 + source.readUInt16BE(exifStart + 2)
      const xmp = Buffer.from("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"/>")
      const header = Buffer.from([0xFF, 0xE1, 0, 0])
      header.writeUInt16BE(xmp.length + 2, 2)
      source = Buffer.concat([source.subarray(0, afterExif), header, xmp, source.subarray(afterExif)])
    }
    expect(await sharp(source).metadata()).toMatchObject({ height: 32, orientation: 6, width: 48 })
    expect(jpegOrientation(source)).toBe(6)
    expect(probeImage(source)).toMatchObject({ format: "jpeg", height: 48, width: 32 })

    const { output, bytes } = await transform(source, { format: "jpeg", height: 48, quality: 90, width: 32 })
    expect(output.type).toBe("image/jpeg")
    const metadata = await sharp(bytes).metadata()
    expect(metadata).toMatchObject({ format: "jpeg", height: 48, width: 32 })
    expect(metadata.orientation).toBeUndefined()
    expect(metadata.exif).toBeUndefined()
    expect(Buffer.from(bytes).includes("vitehub-fixture")).toBe(false)
    expectColors(await colors(bytes), await colors(source, image => image.rotate()))
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("cuts a region of the displayed image with EXIF orientation %i", async (orientation) => {
    const source = await sharp(await fixture("quadrants.webp")).resize(96, 64).jpeg({ quality: 95 }).withMetadata({ orientation }).toBuffer()
    const display = orientation >= 5 ? { height: 96, width: 64 } : { height: 64, width: 96 }
    const extract = { height: display.height / 2, left: display.width * 3 / 16, top: display.height * 3 / 16, width: display.width / 2 }
    const size = { height: extract.height / 2, width: extract.width / 2 }
    const { bytes } = await transform(source, { extract, format: "png", ...size })
    expect(await sharp(bytes).metadata()).toMatchObject(size)
    const at = [0.2, 0.5, 0.8]
    expectColors(await colors(bytes, undefined, at), await colors(source, image => image.rotate().extract(extract).resize({ ...size, fit: "fill" }), at))
  })

  it("keeps PNG transparency and writes the exact size in every format", async () => {
    const source = await fixture("alpha.png")
    for (const format of ["png", "webp", "jpeg"] as const) {
      const { output, bytes } = await transform(source, { format, height: 15, width: 20 })
      expect(output.type).toBe(`image/${format}`)
      const metadata = await sharp(bytes).metadata()
      expect(metadata).toMatchObject({ format, height: 15, width: 20 })
      if (format !== "jpeg") expect((await colors(bytes))[0]![3]).toBeLessThan(200)
    }
  })

  it("reads WebP, drops its EXIF, and applies the JPEG quality", async () => {
    const source = await fixture("quadrants.webp")
    const low = await transform(source, { format: "jpeg", height: 30, quality: 10, width: 40 })
    const high = await transform(source, { format: "jpeg", height: 30, quality: 100, width: 40 })
    expect(low.bytes.byteLength).toBeLessThan(high.bytes.byteLength)
    expect(Buffer.from(high.bytes).includes("vitehub-fixture")).toBe(false)
    expectColors(await colors(high.bytes), [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]])
  })

  it("rejects AVIF output, unreadable files, and sources over the limits with BLOB_IMAGE_INPUT_UNSUPPORTED", async () => {
    const jpeg = await fixture("orientation-6.jpg")
    const operation: BlobImageOperation = { format: "webp", height: 16, width: 16 }
    const rejects = (input: Blob, value: BlobImageOperation, message: string) =>
      expect(transformer.transform(input, value)).rejects.toMatchObject({ code: "BLOB_IMAGE_INPUT_UNSUPPORTED", message: expect.stringContaining(message) })

    await rejects(new Blob([jpeg]), { ...operation, format: "avif" }, "cannot write AVIF")
    await rejects(new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]), operation, "up to 10485760 bytes")
    await rejects(new Blob([new Uint8Array(await sharp(jpeg).avif().toBuffer())]), operation, "not AVIF")
    await rejects(new Blob(["not an image"]), operation, "cannot read the image size")
    const header = await sharp({ create: { background: "#000", channels: 3, height: 1601, width: 2500 } }).png().toBuffer()
    await rejects(new Blob([new Uint8Array(header.subarray(0, 64))]), operation, "up to 4000000 pixels. This image is 2500 × 1601")
    await rejects(new Blob([new Uint8Array(jpeg.subarray(0, jpeg.length - 100))]), operation, "cannot decode the image")
  })

  it("frees WebAssembly memory after each variant and after a failed decode", async () => {
    const { memory } = await photon.initPhoton.ensure()
    const source = await sharp({ create: { background: "#4a7", channels: 3, height: 1000, width: 1500 } }).jpeg().withMetadata({ orientation: 6 }).toBuffer()
    const operation: BlobImageOperation = { extract: { height: 1200, left: 100, top: 100, width: 800 }, format: "webp", height: 384, width: 256 }
    const truncated = new Blob([new Uint8Array(source.subarray(0, 2000))])
    await transform(source, operation)
    await expect(transformer.transform(truncated, operation)).rejects.toMatchObject({ code: "BLOB_IMAGE_INPUT_UNSUPPORTED" })
    const pages = memory.buffer.byteLength
    for (let index = 0; index < 4; index++) {
      await transform(source, operation)
      await expect(transformer.transform(truncated, operation)).rejects.toMatchObject({ code: "BLOB_IMAGE_INPUT_UNSUPPORTED" })
    }
    expect(memory.buffer.byteLength).toBe(pages)
  })
})

describe("registered Photon loader", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, Symbol.for("vitehub.blob.photon"))
  })

  it("loads Photon on the first variant and reports a load failure with its cause", async () => {
    const source = new Blob([new Uint8Array(await fixture("orientation-6.jpg"))])
    const operation: BlobImageOperation = { format: "jpeg", height: 24, width: 16 }
    let loads = 0
    setBlobPhotonLoader(async () => {
      loads++
      return photon
    })
    const lazy = createPhotonImageTransformer()
    expect(loads).toBe(0)
    expect((await lazy.transform(source, operation)).type).toBe("image/jpeg")
    expect(loads).toBe(1)

    const compileError = new Error("WebAssembly.Module(): Wasm code generation disallowed by embedder")
    setBlobPhotonLoader(() => Promise.reject(compileError))
    await expect(lazy.transform(source, operation)).rejects.toMatchObject({
      cause: compileError,
      code: "BLOB_IMAGE_TRANSFORMER_MISSING",
      message: expect.stringContaining("cannot load @cf-wasm/photon: WebAssembly.Module(): Wasm code generation disallowed"),
    })
  })
})

describe("photon transformer in Blob storage", () => {
  let directory: string

  beforeEach(async () => {
    directory = await tempRoot("vitehub-blob-photon-")
  })

  function photonStorage(options?: Parameters<typeof createBlobStorage>[2]) {
    return createBlobStorage(createDriver({ base: directory, driver: "fs" }), "default", options)
  }

  it("serves upright variants and records their engine when blob.images.transformer is photon", async () => {
    const storage = photonStorage({ images: { transformer: "photon" } })
    const record = ok(await storage.media.put("meals/lunch.jpg", await fixture("orientation-6.jpg")))
    expect(record).toMatchObject({ color: expect.stringMatching(/^#[0-9a-f]{6}$/), height: 48, width: 32 })

    const response = await storage.serve(new Request("https://example.test/meals/lunch.jpg"), "meals/lunch.jpg", { variant: { format: "jpeg", width: 16 } })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("image/jpeg")
    expect(await sharp(new Uint8Array(await response.arrayBuffer())).metadata()).toMatchObject({ format: "jpeg", height: 24, width: 16 })
    expect(ok(await storage.media.variants("meals/lunch.jpg"))[0]!.key).toContain("engine=photon")
  })

  it("keeps a JPEG source as JPEG and a transparent PNG as WebP when the request names no format", async () => {
    const storage = photonStorage({ images: { transformer: "photon" } })
    const noise = { create: { background: "#4a7", channels: 3 as const, height: 600, noise: { mean: 128, sigma: 40, type: "gaussian" as const }, width: 960 } }
    const jpeg = await sharp(noise).jpeg().toBuffer()
    await storage.put("photo.jpg", jpeg, { contentType: "image/jpeg" })
    await storage.put("parameter.jpg", jpeg, { contentType: "image/jpeg; charset=binary" })
    await storage.put("logo.png", await sharp({ create: { background: { alpha: 0.5, b: 0, g: 0, r: 255 }, channels: 4, height: 64, width: 64 } }).png().toBuffer(), { contentType: "image/png" })
    const variant = async (pathname: string, options: BlobImageVariant) => {
      const response = await storage.serve(new Request(`https://example.test/${pathname}`), pathname, { variant: options })
      return { bytes: new Uint8Array(await response.arrayBuffer()), type: response.headers.get("content-type") }
    }

    const photo = await variant("photo.jpg", { width: 384 })
    const lossless = await variant("photo.jpg", { format: "webp", width: 384 })
    expect([photo.type, lossless.type]).toEqual(["image/jpeg", "image/webp"])
    expect((await variant("parameter.jpg", { width: 384 })).type).toBe("image/jpeg")
    expect(photo.bytes.byteLength * 2).toBeLessThan(lossless.bytes.byteLength)
    expect((await variant("photo.jpg", { quality: 20, width: 384 })).bytes.byteLength).toBeLessThan(photo.bytes.byteLength)

    const logo = await variant("logo.png", { width: 32 })
    expect(logo.type).toBe("image/webp")
    expect((await colors(logo.bytes))[0]![3]).toBe(128)
  })

  it("decodes sources up to blob.images.maxPixels", async () => {
    const photo = await sharp({ create: { background: "#4a7", channels: 3, height: 2000, width: 3000 } }).jpeg().toBuffer()
    const variant = { format: "jpeg", width: 384 } as const
    const request = () => new Request("https://example.test/meals/dinner.jpg")

    const capped = photonStorage({ images: { transformer: "photon" } })
    await capped.put("meals/dinner.jpg", photo, { contentType: "image/jpeg" })
    await expect(capped.serve(request(), "meals/dinner.jpg", { variant })).rejects.toMatchObject({ code: "BLOB_OPERATION_FAILED" })

    const raised = photonStorage({ images: { maxPixels: 6_000_000, transformer: "photon" } })
    const response = await raised.serve(request(), "meals/dinner.jpg", { variant })
    expect(response.status).toBe(200)
    expect(await sharp(new Uint8Array(await response.arrayBuffer())).metadata()).toMatchObject({ format: "jpeg", height: 256, width: 384 })
  })

  describe("auto with a Worker Photon loader and no sharp or Images binding", () => {
    beforeEach(async () => {
      const nodeVersion = Object.getOwnPropertyDescriptor(process.versions, "node")!
      Object.defineProperty(process.versions, "node", { value: undefined })
      const selection = selectImageTransformer(resolveBlobImages(undefined)!, "variant")
      Object.defineProperty(process.versions, "node", nodeVersion)
      expect(await selection).toBeUndefined()
    })

    afterEach(() => {
      Reflect.deleteProperty(globalThis, Symbol.for("vitehub.blob.photon"))
    })

    it.each(["photon", "auto"] as const)("prepares JPEG screens at the configured quality without accepting quality edits with %s", async (transformer) => {
      setBlobPhotonLoader(async () => photon)
      const storage = photonStorage({ images: { onUpload: true, transformer, screens: { mobile: 16, desktop: 32 } } })
      const record = ok(await storage.media.put("cover.jpg", await fixture("orientation-6.jpg")))
      expect(record.quality).toBeUndefined()
      expect(mediaPicture(record, "/cover.jpg").img.src).toBe("/cover.jpg?w=32")
      const variants = ok(await storage.media.variants(record.pathname))
      expect(variants).toHaveLength(2)
      expect(variants.every(entry => entry.contentType === "image/jpeg" && entry.key?.includes("fmt=jpeg;q=75;"))).toBe(true)
      await expect(storage.media.update(record.pathname, { quality: 40 })).rejects.toThrow("quality")
      expect(ok(await storage.media.variants(record.pathname))).toEqual(variants)
    })

    it.each(["photon", "auto"] as const)("uses the selected AVIF original or replacement without transforming it with %s", async (transformer) => {
      setBlobPhotonLoader(async () => photon)
      const storage = photonStorage({ images: { onUpload: true, transformer, screens: { mobile: 16, desktop: 32 } } })
      const jpeg = await fixture("orientation-6.jpg")
      const avif = await sharp(jpeg).avif().toBuffer()
      const original = ok(await storage.media.put("cover.avif", avif))
      expect(mediaPicture(original, "/cover.avif")).toMatchObject({ img: { src: "/cover.avif" }, sources: [] })
      expect(ok(await storage.media.variants(original.pathname))).toEqual([])
      const mixed = ok(await storage.media.replaceCrop(original.pathname, "mobile", jpeg))
      expect(mediaPicture(mixed, "/cover.avif").sources[0]?.srcset).toContain("w=16")
      ok(await storage.media.put("cover.jpg", jpeg))
      const replacement = ok(await storage.media.replaceCrop("cover.jpg", "mobile", avif))
      expect(mediaPicture(replacement, "/cover.jpg").sources[0]?.srcset).toBe("/cover.jpg?crop=mobile")
      const manual = photonStorage({ images: { transformer } })
      for (const store of [storage, manual]) {
        const response = await store.serve(new Request("https://example.test/cover.jpg?crop=mobile"), "cover.jpg", { variant: { crop: "mobile" } })
        expect(response.headers.get("content-type")).toBe("image/avif")
        expect(Buffer.from(await response.arrayBuffer())).toEqual(avif)
      }
    })

    it("only loads Photon for variants, not for upload color analysis", async () => {
      const load = vi.fn(async () => photon)
      setBlobPhotonLoader(load)
      const storage = photonStorage()
      const pathname = "cover.jpg"
      const bytes = await fixture("orientation-6.jpg")
      const record = ok(await storage.media.put(pathname, bytes))
      expect(record).toMatchObject({ height: 48, width: 32 })
      expect(record.color).toBeUndefined()

      const form = new FormData()
      form.append("files", new File([new Uint8Array(bytes)], "photo.jpg", { type: "image/jpeg" }))
      const event = { "~standard": { vendor: "test", req: new Request("https://example.test/upload", { body: form, method: "POST" }), res: {} } }
      const [uploaded] = ok(await storage.media.handleUpload(event, { folder: "uploads" }))
      expect(uploaded?.color).toBeUndefined()
      expect(load).not.toHaveBeenCalled()

      const response = await storage.serve(new Request("https://example.test/cover.jpg"), pathname, { variant: { format: "jpeg", width: 16 } })
      expect(await sharp(new Uint8Array(await response.arrayBuffer())).metadata()).toMatchObject({ height: 24, width: 16 })
      expect(load).toHaveBeenCalledOnce()
      expect(ok(await storage.media.variants(pathname))[0]?.key).toContain("engine=photon")
    })

    it.each(["AVIF input", "AVIF output", "large JPEG"] as const)("serves the original without caching a variant for %s", async (kind) => {
      setBlobPhotonLoader(async () => photon)
      const storage = photonStorage()
      const jpeg = await fixture("orientation-6.jpg")
      const bytes = kind === "AVIF input" ? await sharp(jpeg).avif().toBuffer() : kind === "large JPEG"
        ? await sharp({ create: { background: "#4a7", channels: 3, height: 3000, width: 4000 } }).jpeg().toBuffer()
        : jpeg
      const contentType = kind === "AVIF input" ? "image/avif" : "image/jpeg"
      const pathname = kind === "AVIF input" ? "cover.avif" : "cover.jpg"
      ok(await storage.put(pathname, bytes, { contentType }))

      const request = (init?: RequestInit) => new Request(`https://example.test/${pathname}`, init)
      const options = { variant: { format: kind === "AVIF output" ? "avif" : "webp", width: 16 } } as const
      const original = await storage.serve(request(), pathname)
      const response = await storage.serve(request(), pathname, options)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe(contentType)
      expect(response.headers.get("etag")).toBe(original.headers.get("etag"))
      await original.body?.cancel()
      expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true)
      const range = await storage.serve(request({ headers: { range: "bytes=0-7" } }), pathname, options)
      expect(range.status).toBe(206)
      expect(Buffer.from(await range.arrayBuffer()).equals(bytes.subarray(0, 8))).toBe(true)
      expect(ok(await storage.media.variants(pathname))).toEqual([])
    })
  })
})
