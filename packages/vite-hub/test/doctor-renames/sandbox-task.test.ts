import { describe, expect, it, vi } from "vitest"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: sandbox-task", () => {
  it("reports the old Sandbox Task options: handler and a number timeout", async () => {
    expect(await codes(noRemovedApis, {
      "server/sandbox-tasks/a.ts": lines(
        "import { defineSandboxTask } from \"vite-hub/sandbox/task\"",
        "export default defineSandboxTask({ handler: async () => null, timeout: 30000 })",
      ),
    })).toEqual(["VHUB0033", "VHUB0033"])
    expect(await codes(noRemovedApis, {
      "server/sandbox-tasks/a.ts": lines(
        "import { defineSandboxTask } from \"vite-hub/sandbox/task\"",
        "export default defineSandboxTask({ run: async () => null, timeout: \"30s\" })",
      ),
    })).toEqual([])
  })
})
