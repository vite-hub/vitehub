import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { validViteHubOptions } from "../../src/doctor/rules/integrations.ts"
import { doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/valid-vitehub-options: sandbox-task", () => {
  it("points the sandboxTask config key at sandbox.tasks", async () => {
    const result = await runRuleFixture({
      rule: validViteHubOptions,
      framework: "vite",
      files: {
        "vite.config.ts": lines(
          "import { vitehub } from \"vite-hub\"",
          "export default { plugins: [vitehub({ sandboxTask: { driver: \"vercel\" } })] }",
        ),
      },
    })
    expect(result.diagnostics.map(diagnostic => diagnostic.code)).toEqual(["VHUB0031"])
    expect(JSON.stringify(result.diagnostics)).toContain("Rename `sandboxTask` to `sandbox.tasks`")
  })
})
