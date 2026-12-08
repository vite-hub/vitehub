import { describe, expect, it } from "vitest"

import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js"

import manifest from "../package.json" with { type: "json" }

describe("@vite-hub/schedule package contract", () => {
  it("loads documented exports from built package targets", async () => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/schedule", [
      ".",
      "./capabilities",
      "./durability",
      "./internal/runtime",
      "./internal/runtime/kv",
      "./internal/runtime/process",
      "./internal/runtime/static",
      "./os",
      "./vite",
    ])
  })

  it("keeps the runtime wiring under internal", () => {
    const keys = Object.keys(manifest.exports)
    expect(keys.filter(key => key.startsWith("./runtime"))).toEqual([])
  })
})
