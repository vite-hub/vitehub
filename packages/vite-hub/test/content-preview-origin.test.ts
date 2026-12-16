import { afterEach, describe, expect, it, vi } from "vitest"

const owner = vi.hoisted(() => ({ define: vi.fn(() => () => {}) }))
vi.mock("@vite-hub/content/preview", () => ({ defineContentPreviewPlugin: owner.define }))

const { defineContentPreviewPlugin } = await import("../src/content/preview.ts")

afterEach(() => {
  owner.define.mockClear()
  vi.unstubAllEnvs()
})

describe("vite-hub/content/preview", () => {
  it("trusts the Console of the app as a frame origin", () => {
    vi.stubEnv("VITEHUB_CONSOLE_URL", "https://console.example.com")
    const load = async () => ({})
    defineContentPreviewPlugin(load)
    const [content, options] = owner.define.mock.calls[0] as unknown as [unknown, { trustedFrameOrigins: () => string[] }]
    expect(content).toBe(load)
    expect(options.trustedFrameOrigins()).toEqual(["https://console.example.com"])
  })

  it("lets the app list its own frame origins", () => {
    defineContentPreviewPlugin(async () => ({}), { trustedFrameOrigins: ["https://other.example.com"] })
    const [, options] = owner.define.mock.calls[0] as unknown as [unknown, { trustedFrameOrigins: string[] }]
    expect(options.trustedFrameOrigins).toEqual(["https://other.example.com"])
  })
})
