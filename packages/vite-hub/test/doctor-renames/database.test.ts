import { describe, expect, it, vi } from "vitest"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: database", () => {
  it("reports Database exports that moved and number durations", async () => {
    expect(await codes(noRemovedApis, {
      "server/utils/a.ts": lines(
        "import { useDatabaseBinding, withIdempotency } from \"vite-hub/database\"",
        "export const run = () => withIdempotency(\"k\", async () => 1, { ttl: 3600 })",
        "export { useDatabaseBinding }",
      ),
    })).toEqual(["VHUB0033", "VHUB0033"])
  })
})
