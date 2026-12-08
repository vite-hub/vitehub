import { describe, expect, it } from "vitest"

import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

describe("primitives: sandbox task", () => {
  it("asks to read driver in the result of check()", () => {
    const code = [
      "import { useSandboxTask } from \"vite-hub/sandbox/task\"",
      "const [error, data] = await useSandboxTask(\"build\").check()",
      "export const name = data?.provider",
      "export const other = { provider: \"x\" }.provider",
      "",
    ].join("\n")
    const planned = planRenames("server/api/check.ts", code, renames)
    expect(planned?.after).toBeUndefined()
    expect(planned?.followUps.map(followUp => followUp.message)).toEqual(["The result of `useSandboxTask()` no longer has `provider`. Read `driver` instead."])
  })

  it("renames the removed stdin error code", () => {
    const code = [
      "import { useSandboxTask } from \"vite-hub/sandbox/task\"",
      "const [error] = await useSandboxTask(\"build\").run({})",
      "export const stdin = error?.code === \"SANDBOX_EXEC_STDIN_UNSUPPORTED\"",
      "",
    ].join("\n")
    expect(planRenames("server/api/run.ts", code, renames)?.after).toContain("error?.code === \"SANDBOX_OPERATION_UNSUPPORTED\"")
  })

  it("asks for a manual move of the sandboxTask option to sandbox.tasks", () => {
    const code = [
      "import { vitehub } from \"vite-hub\"",
      "export default { plugins: [vitehub({ sandboxTask: { driver: \"vercel\" } })] }",
      "",
    ].join("\n")
    const planned = planRenames("vite.config.ts", code, renames)
    expect(planned?.after).toBeUndefined()
    expect(planned?.followUps.map(followUp => followUp.message)).toEqual(["Move `sandboxTask` to `sandbox.tasks` by hand."])
  })
})
