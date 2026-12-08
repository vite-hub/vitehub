import { describe, expectTypeOf, it } from "vitest"

import { blob, file } from "../src/index.ts"
import type { BlobStorage, BlobStoreName, BlobStoreRegistry } from "../src/types.ts"

describe("Blob store names without generated types", () => {
  it("has an empty registry", () => {
    expectTypeOf<keyof BlobStoreRegistry>().toEqualTypeOf<never>()
  })

  it("accepts any store name", () => {
    expectTypeOf<BlobStoreName>().toEqualTypeOf<"default" | (string & {})>()
    expectTypeOf(blob.store("any-name")).toEqualTypeOf<BlobStorage>()
    file({ store: "any-name" })
  })
})
