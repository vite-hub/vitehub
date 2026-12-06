import { describe, expect, it } from "vitest"

import { i18nErrorDiagnostics } from "../src/errors.ts"

describe("I18N_UNSUPPORTED_HOST copy", () => {
  const { fix, why } = i18nErrorDiagnostics.I18N_UNSUPPORTED_HOST()

  it("names Nuxt 4.7 with the nitro package as a way to get Nitro 3", () => {
    expect(fix).toContain("Nuxt 4.7 or newer with the `nitro` package")
    expect(fix).toContain("Nuxt 5")
  })

  it("does not say that Nuxt 4 always builds with Nitro 2, and says what Nuxt 4 can still use", () => {
    expect(why).toContain("This app builds the server with Nitro 2")
    expect(why).not.toContain("Nuxt 4 builds")
    expect(fix).toContain("use i18n without `i18n.workspace`")
  })
})
