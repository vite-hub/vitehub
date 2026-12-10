import { describe, it } from "vitest"

import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js"

describe("@vite-hub/sandbox package contract", () => {
  it("loads documented exports from built package targets", async () => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/sandbox", [
      ".",
      "./internal/cloudflare",
      "./internal/task/runtime/empty-registry",
      "./internal/task/runtime/state",
      "./internal/toolchain",
      "./internal/vercel",
    ])
  })
})
