import fc from "fast-check"
import { expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { createMemoryWorkflowStep, createWorkflowStep } from "../src/runtime/execute.ts"

it("keeps repeated steps distinct from labels containing an occurrence suffix (#6368)", async () => {
  await fc.assert(fc.asyncProperty(hostileKey, fc.integer({ min: 2, max: 10 }), async (prefix, repeat) => {
    const label = `${prefix}#step`
    const memo = new Map<string, unknown>()
    let attempts = 0
    async function run() {
      const step = createWorkflowStep(createMemoryWorkflowStep(memo), { provider: "vercel" })
      for (let count = 1; count <= repeat; count++) {
        expect(await step.do(label, () => ++attempts)).toBe(count)
      }
      expect(await step.do(`${label}#${repeat}`, () => ++attempts)).toBe(repeat + 1)
    }
    await run()
    await run()
    expect(attempts).toBe(repeat + 1)
  }), propertyRuns())
})
