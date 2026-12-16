import { afterEach, describe, expect, it, vi } from "vitest"

import { withConsoleFrameOrigin } from "../src/content/preview-trust.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("vite-hub/content/preview", () => {
  it("trusts the Console of the app as a frame origin", () => {
    vi.stubEnv("VITEHUB_CONSOLE_URL", "https://console.example.com")
    const { trustedFrameOrigins } = withConsoleFrameOrigin()
    expect(trustedFrameOrigins instanceof Function ? trustedFrameOrigins() : trustedFrameOrigins).toEqual(["https://console.example.com"])
  })

  it("lets the app list its own frame origins", () => {
    expect(withConsoleFrameOrigin({ trustedFrameOrigins: ["https://other.example.com"] }).trustedFrameOrigins).toEqual(["https://other.example.com"])
  })
})
