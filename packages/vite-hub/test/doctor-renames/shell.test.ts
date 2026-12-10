import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: shell", () => {
  it("reports the Shell rename table", async () => {
    const files = {
      "server/api/search.ts": lines(
        "import { createShellRuntime, type ShellSession } from \"vite-hub/shell\"",
        "export const shell = (driver: never) => createShellRuntime({ driver })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("useShell({ workspace")
    expect(text).toContain("`ShellSession`")
    expect(text).toContain("`close()`")
  })
})
