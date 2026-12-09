import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: auth", () => {
  it("reports requireCaller read as an [error, caller] tuple", async () => {
    const files = {
      "server/api/me.get.ts": lines(
        "import { requireCaller } from \"vite-hub/auth/server\"",
        "export default defineEventHandler(async (event) => {",
        "  const [error, caller] = await requireCaller(event)",
        "  if (error) throw error",
        "  let again",
        "  ;[error, again] = await requireCaller(event)",
        "  return caller",
        "})",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(2).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Call `checkCaller()` for the `[error, caller]` tuple")
  })

  it("accepts requireCaller that is used as the caller, and checkCaller as a tuple", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/me.get.ts": lines(
        "import { checkCaller, requireCaller } from \"vite-hub/auth/server\"",
        "export default defineEventHandler(async (event) => {",
        "  const caller = await requireCaller(event)",
        "  const [error, checked] = await checkCaller(event)",
        "  return [caller, error, checked]",
        "})",
      ),
    })).toEqual([])
  })
})
