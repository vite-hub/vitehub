import { afterAll, beforeEach, expect, it } from "vitest"
import type { InferDiagnosticCodes } from "nostics"

import { normalizeBlobOptions } from "../src/config.ts"
import { blobErrorDiagnostics } from "../src/error-diagnostics.ts"
import { blob } from "../src/runtime/storage.ts"
import { setBlobRuntimeConfig } from "../src/runtime/state.ts"

beforeEach(() => {
  setBlobRuntimeConfig({ store: { base: ".vitehub/data/blob", driver: "fs" } })
})

afterAll(() => {
  setBlobRuntimeConfig(undefined)
})

it("gives each Blob code a fix and its own docs page", () => {
  for (const code of Object.keys(blobErrorDiagnostics) as InferDiagnosticCodes<typeof blobErrorDiagnostics>[]) {
    if (!/_[BCR]\d{4}$/.test(code)) continue
    const create = blobErrorDiagnostics[code as Extract<InferDiagnosticCodes<typeof blobErrorDiagnostics>, `BLOB_${"B" | "C" | "R"}${number}`>]
    const error = create({ driver: "\"r2\"", message: "message" })
    expect(error.fix, code).toMatch(/\S/)
    expect(error.docs, code).toBe(`https://vitehub.dev/docs/blob/diagnostics/${code.toLowerCase()}`)
  }
})

it("reports an invalid Blob config with a code and a fix", () => {
  expect(() => normalizeBlobOptions({ stores: { media: { driver: "fs" } } })).toThrow(expect.objectContaining({
    code: "BLOB_C0008",
    fix: expect.stringContaining("`default` store"),
    message: "`blob.stores.default` is required when using named Blob stores.",
  }))
})

it("gives an unknown store name the fix of BLOB_STORE_NOT_FOUND", async () => {
  await expect(blob.store("missing").get("note.txt")).rejects.toMatchObject({
    code: "BLOB_STORE_NOT_FOUND",
    fix: blobErrorDiagnostics.BLOB_STORE_NOT_FOUND({ name: "", stores: "" }).fix,
    message: "Blob store \"missing\" was not found. Stores: \"default\".",
  })
})

it("lists the configured store names for an unknown store name", async () => {
  const store = { base: ".vitehub/data/blob", driver: "fs" } as const
  setBlobRuntimeConfig({ store, stores: { default: store, media: store } })

  await expect(blob.store("medai").get("note.txt")).rejects.toMatchObject({
    code: "BLOB_STORE_NOT_FOUND",
    fix: expect.stringContaining("one of the store names that the message lists"),
    why: "Blob store \"medai\" was not found. Stores: \"default\", \"media\".",
  })
})
