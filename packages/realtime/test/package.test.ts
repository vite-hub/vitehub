import { describe, expect, it } from "vitest"

import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js"

describe("@vite-hub/realtime package contract", () => {
  it("loads documented exports from built package targets", async () => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/realtime", [
      ".",
      "./bus",
      "./capabilities",
      "./editor",
      "./internal/server",
      "./server",
    ])
  })

  it("keeps the handler wiring off the public server export", async () => {
    const server = await import("@vite-hub/realtime/server")
    const internal = await import("@vite-hub/realtime/internal/server")
    expect(Object.keys(server)).not.toContain("createRealtimeHandler")
    expect(typeof internal.createRealtimeHandler).toBe("function")
  })
})
