import { describe, expect, it } from "vitest"

import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

describe("primitives: rate-limit", () => {
  it("renames the Rate Limit error codes", () => {
    const code = [
      "import { checkRateLimit } from \"vite-hub/rate-limit\"",
      "export async function limited(request: Request) {",
      "  const [error] = await checkRateLimit(request, \"api\", { key: \"a\", limit: 1, window: \"1m\" })",
      "  return error?.code === \"RATE_LIMIT_R0009\" || error?.code === \"RATE_LIMIT_R0013\"",
      "}",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/limited.ts", code, renames)
    expect(planned?.after).toContain("error?.code === \"RATE_LIMIT_UNAVAILABLE\" || error?.code === \"RATE_LIMIT_UNAVAILABLE\"")
    expect(planned?.followUps).toEqual([])
  })
})
