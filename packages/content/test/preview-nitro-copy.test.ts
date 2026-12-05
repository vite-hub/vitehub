import { describe, expect, it } from "vitest"

import { contentErrorDiagnostics } from "../src/error-diagnostics.ts"

describe("CONTENT_PREVIEW_NITRO_REQUIRED fix", () => {
  const { fix } = contentErrorDiagnostics.CONTENT_PREVIEW_NITRO_REQUIRED()

  it("names Nuxt 4.7 with the nitro package, not only Nuxt 5, as a Nitro 3 app", () => {
    expect(fix).toContain("Nuxt 4.7 or newer with the `nitro` package")
    expect(fix).toContain("Nuxt 5")
  })

  it("keeps the fallback for apps without Nitro 3", () => {
    expect(fix).toContain("content.preview.run(event, callback)")
  })
})
