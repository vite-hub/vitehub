import { describe, expect, it } from "vitest"

import { features } from "../src/features.ts"

describe("i18n host support copy", () => {
  it.each(Object.entries(features.i18n.hosts))("names Nuxt 4.7 with the nitro package on %s, and no longer says that Nuxt 4 is unsupported", (_host, support) => {
    expect(support.detail).toContain("Nuxt 4.7 or newer with the nitro package")
    expect(support.detail).not.toContain("Nuxt 4 and Nitro 2 are unsupported")
  })
})
