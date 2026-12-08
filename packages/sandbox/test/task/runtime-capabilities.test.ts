import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { beforeEach, describe, expect, it } from "vitest"

import { vercelTaskCapabilities } from "../../src/task/capabilities.ts"
import { useSandboxTask } from "../../src/task/index.ts"
import { resetSandboxTaskRuntimeState, setSandboxTaskRuntimeConfig } from "../../src/task/runtime/state.ts"

import type { SandboxTaskConfig } from "../../src/task/module-types.ts"

describe("useSandboxTask capabilities", () => {
  beforeEach(resetSandboxTaskRuntimeState)

  it("returns all false flags with a reason, and never throws, when the driver is unknown", () => {
    const capabilities = useSandboxTask("echo").capabilities
    expect(capabilities.reuse).toBe(false)
    expect(capabilities.execStdin).toBe(false)
    expect(inspectCapabilities(capabilities)?.reasons.reuse).toContain("driver is not known")
  })

  it.each(["vercell", "constructor", "__proto__"])("returns disabled capabilities for unrecognized driver %s (#6482)", (driver) => {
    setSandboxTaskRuntimeConfig({ driver } as SandboxTaskConfig)
    const report = inspectCapabilities(useSandboxTask("echo").capabilities)
    expect(report?.flags).toHaveProperty("reuse", false)
    expect(Object.values(report!.flags).every(flag => flag === false)).toBe(true)
    expect(report?.reasons.reuse).toContain("driver is not known")
  })

  it("returns the capability table for a recognized driver", () => {
    setSandboxTaskRuntimeConfig({ driver: "vercel" })
    expect(useSandboxTask("echo").capabilities).toBe(vercelTaskCapabilities)
  })
})
