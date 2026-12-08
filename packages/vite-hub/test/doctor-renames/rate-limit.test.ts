import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: rate-limit", () => {
  it("reports the removed Rate Limit result types and error codes", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/limited.ts": lines(
        "import { checkRateLimit, type CheckRateLimitErrorCode, type RateLimitPeekResult } from \"vite-hub/rate-limit\"",
        "export const limited = async (request: Request) => {",
        "  const [error] = await checkRateLimit(request, \"api\", { key: \"a\", limit: 1, window: \"1m\" })",
        "  return error?.code === \"RATE_LIMIT_R0013\" || error?.code === \"RATE_LIMIT_LIMITED\"",
        "}",
        "export type { CheckRateLimitErrorCode, RateLimitPeekResult }",
      ),
    })).toEqual(Array(3).fill("VHUB0033"))
  })

  it("reports a Rate Limit tuple used as a value or a condition", async () => {
    const files = {
      "server/api/limited.ts": lines(
        "import { checkRateLimit } from \"vite-hub/rate-limit\"",
        "export const limited = async (request: Request) => {",
        "  if (!(await checkRateLimit(request, \"api\", { key: \"a\" })).allowed) return 429",
        "  const decision = await checkRateLimit(request, \"api\", { key: \"b\" })",
        "  return decision",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(2).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`checkRateLimit()` of `vite-hub/rate-limit` returns `[error, data]`")
  })

  it("accepts destructured and returned Rate Limit tuples", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/limited.ts": lines(
        "import { checkRateLimit } from \"vite-hub/rate-limit\"",
        "export const limited = async (request: Request) => {",
        "  const [error, decision] = await checkRateLimit(request, \"api\", { key: \"a\" })",
        "  if (error) return 429",
        "  return decision",
        "}",
        "export const pass = (request: Request) => checkRateLimit(request, \"api\", { key: \"a\" })",
        "export const store = async (request: Request) => {",
        "  const result = await checkRateLimit(request, \"api\", { key: \"a\" })",
        "  return result[1]",
        "}",
      ),
    })).toEqual([])
  })

  it("reports a Rate Limit handle tuple used as a value or a condition", async () => {
    const files = {
      "server/jobs/limited.ts": lines(
        "import { useRateLimit } from \"vite-hub/rate-limit\"",
        "const upload = useRateLimit(\"upload\", { limit: 5, window: \"1m\" })",
        "export const limited = async (key: string) => {",
        "  if (!(await upload.check(key)).allowed) return 429",
        "  const counter = await upload.peek(key)",
        "  return counter",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(2).fill("VHUB0033"))
  })

  it("accepts destructured Rate Limit handle tuples", async () => {
    expect(await codes(noRemovedApis, {
      "server/jobs/limited.ts": lines(
        "import { useRateLimit } from \"vite-hub/rate-limit\"",
        "const upload = useRateLimit(\"upload\", { limit: 5, window: \"1m\" })",
        "export const limited = async (key: string) => {",
        "  const [error] = await upload.check(key, { cost: 2 })",
        "  if (error) return 429",
        "  const [, counter] = await upload.peek(key)",
        "  await upload.reset(key)",
        "  return counter",
        "}",
      ),
    })).toEqual([])
  })
})
