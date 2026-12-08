import { describe, expect, it } from "vitest"

import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

describe("primitives: database", () => {
  it("leaves lease calls alone when the receiver is not a ViteHub lease", () => {
    const code = [
      "import { useDatabase } from \"vite-hub/database\"",
      "import { leases } from \"./pool.ts\"",
      "leases.acquire(key, { ttl: 30 })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)).toBeUndefined()
  })
})
