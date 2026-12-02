import { afterEach, expect, it, vi } from "vitest"

afterEach(() => {
  vi.doUnmock("advocaat")
  vi.unstubAllEnvs()
  vi.resetModules()
})

it("reports a missing API key before a missing advocaat package", async () => {
  vi.doMock("advocaat", () => {
    throw new Error("Cannot find package 'advocaat'")
  })
  vi.stubEnv("TYPESAFE_API_KEY", "")
  const { ask, typesafe } = await import("../src/index.ts")
  await expect(typesafe().ask("Win money", { spam: ask.if("Is it spam?") })).rejects.toMatchObject({ code: "GATEWAYS_R0002" })
  vi.stubEnv("TYPESAFE_API_KEY", "ts-key")
  await expect(typesafe().ask("Win money", { spam: ask.if("Is it spam?") })).rejects.toMatchObject({ code: "GATEWAYS_R0006" })
})
