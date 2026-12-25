import { describe, expect, it } from "vitest"

import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js"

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
})
