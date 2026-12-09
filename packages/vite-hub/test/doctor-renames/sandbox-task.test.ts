import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis, validViteHubOptions } from "../../src/doctor/rules/integrations.ts"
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

  it("reports provider in the result of check()", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/check.ts": lines(
        "import { useSandboxTask } from \"vite-hub/sandbox/task\"",
        "export default async () => {",
        "  const [error, data] = await useSandboxTask(\"build\").check()",
        "  return error ?? data.provider",
        "}",
      ),
    })).toEqual(["VHUB0033"])
    expect(await codes(noRemovedApis, {
      "server/api/check.ts": lines(
        "import { useSandboxTask } from \"vite-hub/sandbox/task\"",
        "export default async () => {",
        "  const [error, data] = await useSandboxTask(\"build\").check()",
        "  return error ?? data.driver",
        "}",
      ),
    })).toEqual([])
  })

  it("reports the removed stdin error code", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/run.ts": lines(
        "import { useSandboxTask } from \"vite-hub/sandbox/task\"",
        "export default async () => {",
        "  const [error] = await useSandboxTask(\"build\").run({})",
        "  return error?.code === \"SANDBOX_EXEC_STDIN_UNSUPPORTED\"",
        "}",
      ),
    })).toEqual(["VHUB0033"])
  })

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
