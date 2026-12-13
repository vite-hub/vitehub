import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { afterEach, describe, expect, it, vi } from "vitest"

import { cloudflareCapabilities, inlineWorkflowCapabilities, openWorkflowCapabilities, vercelCapabilities } from "../src/capabilities.ts"
import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { getWorkflowCapabilities } from "../src/runtime/drivers.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"

afterEach(() => {
  resetWorkflowRuntime()
  vi.unstubAllEnvs()
})

describe("workflow capabilities.stepInspection", () => {
  it("reports stepInspection accurately across all workflow drivers", () => {
    expect(cloudflareCapabilities.stepInspection).toBe(false)
    expect(inlineWorkflowCapabilities.stepInspection).toBe(false)
    expect(openWorkflowCapabilities.stepInspection).toBe(true)
    expect(vercelCapabilities.stepInspection).toBe(true)

    expect(inspectCapabilities(cloudflareCapabilities)?.reasons.stepInspection).toContain("Cloudflare")
    expect(inspectCapabilities(inlineWorkflowCapabilities)?.reasons.stepInspection).toContain("Inline")
  })

  it("exposes stepInspection through getWorkflowCapabilities and useWorkflow(name).capabilities", () => {
    vi.stubEnv("NODE_ENV", "production")
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: defineWorkflow({ run: async () => ({ ok: true }) }) }),
    })

    expect(getWorkflowCapabilities({ driver: "cloudflare" }, "welcome", undefined).stepInspection).toBe(false)
    expect(getWorkflowCapabilities({ driver: "openworkflow" }, "welcome", undefined).stepInspection).toBe(true)

    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    expect(useWorkflow("welcome").capabilities.stepInspection).toBe(false)

    setWorkflowRuntimeConfig({ driver: "openworkflow" })
    expect(useWorkflow("welcome").capabilities.stepInspection).toBe(true)

    setWorkflowRuntimeConfig(false)
    expect(useWorkflow("welcome").capabilities.stepInspection).toBe(false)
  })
})
