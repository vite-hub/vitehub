import { runInNewContext } from "node:vm"

import { describe, expect, it, vi } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import type { CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"

describe("Cloudflare workflow errors", () => {
  it("translates an explicitly non-retryable error from another realm", async () => {
    const original = runInNewContext("Object.assign(new Error('invalid input'), { isRetryable: false })") as Error & { isRetryable: false }
    const converted = new Error("non-retryable: invalid input")
    const createNonRetryableError = vi.fn((_error: Error) => converted)
    const step: CloudflareWorkflowStep = {
      do: async (_name, _options, run) => await run(),
      sleep: async () => undefined,
    }

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      createNonRetryableError,
      env: {},
      event: { id: "run-foreign" },
      name: "foreign-error",
      registry: {
        "foreign-error": async () => ({
          default: defineWorkflow({
            async run() {
              throw original
            },
          }),
        }),
      },
      step,
    })).rejects.toBe(converted)

    expect(createNonRetryableError).toHaveBeenCalledWith(original)
  })
})
