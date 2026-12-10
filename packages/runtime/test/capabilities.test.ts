import { describe, expect, it } from "vitest"

import { defineDriverCapabilities, inspectCapabilities, unavailableCapabilities, unsupportedOperation } from "../src/capabilities.ts"
import { toResponse } from "../src/response.ts"

const capabilities = defineDriverCapabilities("vercel", { delay: { max: "7d" }, list: true, pause: false }, {
  pause: "Vercel Workflow DevKit has no pause.",
})

describe("defineDriverCapabilities()", () => {
  it("returns the flags as a flat frozen object", () => {
    expect(capabilities).toEqual({ delay: { max: "7d" }, list: true, pause: false })
    expect(JSON.parse(JSON.stringify(capabilities))).toEqual({ delay: { max: "7d" }, list: true, pause: false })
    expect(Object.isFrozen(capabilities)).toBe(true)
    expect(Object.isFrozen(capabilities.delay)).toBe(true)
  })

  it("keeps the driver and the reasons for inspection", () => {
    expect(inspectCapabilities(capabilities)).toEqual({
      driver: "vercel",
      flags: { delay: { max: "7d" }, list: true, pause: false },
      reasons: { pause: "Vercel Workflow DevKit has no pause." },
    })
    expect(inspectCapabilities({ pause: false })).toBeUndefined()
  })

  it("does not need reasons when no flag is false", () => {
    expect(inspectCapabilities(defineDriverCapabilities("inline", { pause: true }))?.reasons).toEqual({})
  })
})

describe("unsupportedOperation()", () => {
  it("returns <PRIMITIVE>_OPERATION_UNSUPPORTED with the reason of the flag", () => {
    const error = unsupportedOperation("WORKFLOW", capabilities, "pause")
    expect(error).toMatchObject({
      code: "WORKFLOW_OPERATION_UNSUPPORTED",
      data: { driver: "vercel", operation: "pause", reason: "Vercel Workflow DevKit has no pause." },
      fix: expect.stringContaining("`capabilities.pause`"),
      name: "WORKFLOW_OPERATION_UNSUPPORTED",
      status: 501,
      why: "The vercel driver cannot run `pause`. Vercel Workflow DevKit has no pause.",
    })
  })

  it("takes the reason of a call past a limit", () => {
    expect(unsupportedOperation("QUEUE", capabilities, "delay", "The delay is 8d. The max is 7d.").data.reason).toBe("The delay is 8d. The max is 7d.")
  })

  it("answers 501 through toResponse() without the data", async () => {
    const response = toResponse(unsupportedOperation("RATE_LIMIT", capabilities, "pause"))
    expect(response.status).toBe(501)
    expect(await response.json()).toMatchObject({ code: "RATE_LIMIT_OPERATION_UNSUPPORTED" })
  })
})

describe("unavailableCapabilities()", () => {
  const placeholder = unavailableCapabilities({ backoffs: [], delay: { max: false }, list: false }, "Workflow is disabled.")

  it("keeps the flags and gives each one the reason", () => {
    expect(placeholder).toEqual({ backoffs: [], delay: { max: false }, list: false })
    expect(inspectCapabilities(placeholder)?.reasons).toEqual({ backoffs: "Workflow is disabled.", delay: "Workflow is disabled.", list: "Workflow is disabled." })
  })

  it("feeds the unsupported error with the reason", () => {
    expect(unsupportedOperation("WORKFLOW", placeholder, "list").data.reason).toBe("Workflow is disabled.")
  })
})
