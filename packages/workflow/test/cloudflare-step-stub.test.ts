import { describe, expect, it } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import type { CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"

type RemoteMethod = (...args: unknown[]) => Promise<unknown>

function createRpcStepStub(methods: Record<string, RemoteMethod>) {
  const calls: string[] = []
  let disposed = false
  let stub: CloudflareWorkflowStep

  const remote = (path: string[]): RemoteMethod => new Proxy(async () => undefined, {
    apply(_target, _thisArg, args: unknown[]) {
      if (disposed) throw new Error("RPC stub used after being disposed.")
      if (args.includes(stub)) disposed = true
      calls.push(path.join("."))
      const method = path.length === 1 ? methods[path[0]!] : undefined
      return method ? method(...args) : Promise.resolve(undefined)
    },
    get(_target, property) {
      return typeof property === "string" ? remote([...path, property]) : undefined
    },
  })

  stub = new Proxy({}, {
    get(_target, property) {
      return typeof property === "string" ? remote([property]) : undefined
    },
  })
  return { calls, stub }
}

describe("Cloudflare Workflow step stub", () => {
  it("keeps the step stub usable for step.do, step.sleep, and step.sleepUntil", async () => {
    const { calls, stub } = createRpcStepStub({
      do: async (_name, _options, run) => await (run as () => Promise<unknown>)(),
      sleep: async () => undefined,
      sleepUntil: async () => undefined,
    })

    const result = await runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "run-1", payload: { name: "ada" } },
      name: "nap",
      registry: {
        nap: async () => ({
          default: defineWorkflow<{ name: string }>({
            async run(event, step) {
              const greeting = await step.do("greet", () => `hello ${event.payload.name}`)
              await step.sleep("nap", "1 second")
              await step.sleepUntil("wake", new Date(Date.now() + 60_000))
              return greeting
            },
          }),
        }),
      },
      step: stub,
    })

    expect(calls).toEqual(["do", "sleep", "sleepUntil"])
    expect(result).toBe("hello ada")
  })

  it("replaces a sleepUntil in the past with a zero sleep, because Cloudflare rejects past dates", async () => {
    const { calls, stub } = createRpcStepStub({
      sleep: async () => undefined,
      sleepUntil: async () => {
        throw new Error("sleepUntil in the past")
      },
    })

    await runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "run-1", payload: {} },
      name: "past",
      registry: {
        past: async () => ({
          default: defineWorkflow({
            async run(_event, step) {
              await step.sleepUntil("wake", new Date(0))
            },
          }),
        }),
      },
      step: stub,
    })

    expect(calls).toEqual(["sleep"])
  })

  it("passes the native step config in milliseconds and the native attempt to the step", async () => {
    const configs: unknown[] = []
    const attempts: number[] = []
    const { stub } = createRpcStepStub({
      do: async (_name, config, run) => {
        configs.push(config)
        return await (run as (context: { attempt: number }) => Promise<unknown>)({ attempt: 3 })
      },
    })

    await runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "run-1", payload: {} },
      name: "attempts",
      registry: {
        attempts: async () => ({
          default: defineWorkflow({
            async run(_event, step) {
              await step.do("work", { retries: { backoff: "linear", delay: "2 seconds", limit: 4 }, timeout: "10 seconds" }, ({ attempt }) => {
                attempts.push(attempt)
              })
            },
          }),
        }),
      },
      step: stub,
    })

    expect(attempts).toEqual([3])
    expect(configs).toEqual([{ retries: { backoff: "linear", delay: 2000, limit: 4 }, timeout: 11_000 }])
  })

  it("returns null from waitForEvent when Cloudflare times the wait out", async () => {
    const { stub } = createRpcStepStub({
      waitForEvent: async () => {
        throw Object.assign(new Error("WorkflowTimeoutError: waitForEvent timed out"), { name: "WorkflowTimeoutError" })
      },
    })

    const result = await runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "run-1", payload: {} },
      name: "approval",
      registry: {
        approval: async () => ({
          default: defineWorkflow({
            async run(_event, step) {
              return await step.waitForEvent("approval", { timeout: "1 second", type: "approved" })
            },
          }),
        }),
      },
      step: stub,
    })

    expect(result).toBeNull()
  })
})
