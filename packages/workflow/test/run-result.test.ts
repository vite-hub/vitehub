import { afterEach, assert, describe, expect, it, vi } from "vitest"

import type { WorkflowRun } from "../src/types.ts"
import { defineWorkflow } from "../src/definition.ts"
import { getCloudflareWorkflowBindingName } from "../src/integrations/cloudflare.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import { createMemoryWorkflowStep, runSerializedWorkflowHandler } from "../src/runtime/execute.ts"
import { enterWorkflowRuntimeEvent, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

afterEach(() => resetWorkflowRuntime())

async function runOnCloudflare(name: string, work: () => unknown): Promise<WorkflowRun> {
  const registry = { [name]: async () => ({ default: defineWorkflow({ run: work }) }) }
  const output = await runCloudflareWorkflow({
    config: { driver: "cloudflare" },
    env: {},
    event: { instanceId: "cf-1" },
    name,
    registry,
    step: { do: async (_name, _options, run) => await run(), sleep: async () => {} },
  })
  resetWorkflowRuntime()
  setWorkflowRuntimeConfig({ driver: "cloudflare" })
  setWorkflowRuntimeRegistry(registry)
  const binding = { createBatch: vi.fn(), get: async (id: string) => ({ id, status: async () => ({ status: "complete", output }) }) }
  enterWorkflowRuntimeEvent({ req: { runtime: { cloudflare: { env: { [getCloudflareWorkflowBindingName(name)]: binding } } } } })
  return await unwrap(useWorkflow(name).get("cf-1"))
}

async function runInline(name: string, work: () => unknown): Promise<WorkflowRun> {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  setWorkflowRuntimeRegistry({ [name]: async () => ({ default: defineWorkflow({ run: work }) }) })
  const workflow = useWorkflow(name)
  await unwrap(workflow.start(undefined, { id: "inline-1" }))
  return await vi.waitFor(async () => {
    const run = await unwrap(workflow.get("inline-1"))
    if (run.status !== "completed" && run.status !== "failed") throw new Error(`The run is ${run.status}.`)
    return run
  })
}

it("keeps text from a step through replay without encoding it again", async () => {
  const text = 'row,"value"\n\u0000😀'.repeat(1024)
  const read = vi.fn(() => text)
  const definition = defineWorkflow({ run: async (_event, step) => await step.do("read", read) })
  const memo = new Map<string, unknown>()
  const run = () => runSerializedWorkflowHandler({ driver: "cloudflare", name: "export", payload: undefined, step: createMemoryWorkflowStep(memo) }, definition)
  const stringify = vi.spyOn(JSON, "stringify")
  try {
    expect(await run()).toBe(text)
    expect(await run()).toBe(text)
    expect(read).toHaveBeenCalledOnce()
    expect(stringify).not.toHaveBeenCalledWith(text)
  }
  finally {
    stringify.mockRestore()
  }
})

describe.each([
  ["inline", runInline],
  ["cloudflare", runOnCloudflare],
] as const)("Workflow run result on %s", (_provider, run) => {
  it("returns the JSON form of the value", async () => {
    const result = await run("json", async () => ({ at: new Date("2026-11-14T00:00:00.000Z"), missing: undefined, text: "hi" }))
    expect(result.result).toEqual({ at: "2026-11-14T00:00:00.000Z", text: "hi" })
  })

  it("keeps a string, null, and no value", async () => {
    expect((await run("text", () => "done")).result).toBe("done")
    resetWorkflowRuntime()
    expect((await run("null", () => null)).result).toBeNull()
    resetWorkflowRuntime()
    expect((await run("empty", () => undefined)).result).toBeUndefined()
  })

  it("keeps a Response when run() returned one", async () => {
    const result = await run("response", () => Response.json({ ok: true }, { status: 201 }))
    assert(result.result instanceof Response)
    expect(result.result.status).toBe(201)
    await expect(result.result.json()).resolves.toEqual({ ok: true })
  })
})
