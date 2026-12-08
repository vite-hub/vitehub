import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { beforeEach, describe, expect, it } from "vitest"

import { useSandboxTask } from "../../src/task/index.ts"
import { resetSandboxTaskRuntimeState } from "../../src/task/runtime/state.ts"

describe("useSandboxTask capabilities", () => {
  beforeEach(resetSandboxTaskRuntimeState)

  it("returns all false flags with a reason, and never throws, when the driver is unknown", () => {
    const capabilities = useSandboxTask("echo").capabilities
    expect(capabilities.reuse).toBe(false)
    expect(capabilities.execStdin).toBe(false)
    expect(inspectCapabilities(capabilities)?.reasons.reuse).toContain("driver is not known")
  })
})
