import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { getOpenWorkflowRuntime, resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { enterWorkflowRuntimeEvent, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

beforeEach(() => {
  resetWorkflowRuntime()
  setWorkflowRuntimeRegistry({
    checkout: async () => ({ default: defineWorkflow<{ order: number }>({ run: event => event.payload }) }),
  })
})

afterEach(async () => {
  await resetOpenWorkflowRuntime()
})

describe("a second start with the id of an existing run", () => {
  it("returns the stored OpenWorkflow run without its payload", async () => {
    const config = { driver: "openworkflow", sqlite: { path: ":memory:" } } as const
    setWorkflowRuntimeConfig(config)

    const first = await unwrap(useWorkflow("checkout").start({ order: 1 }, { id: "checkout-1" }))
    const second = await unwrap(useWorkflow("checkout").start({ order: 2 }, { id: "checkout-1" }))

    expect(second).toMatchObject({ id: first.id, createdAt: first.createdAt, driver: "openworkflow" })
    expect(second.payload).toBeUndefined()
    const runtime = await getOpenWorkflowRuntime(config)
    expect((await runtime.backend.listWorkflowRuns({})).data).toEqual([expect.objectContaining({ input: { order: 1 } })])
  })

  it("returns the state of the existing Cloudflare instance, not the new payload", async () => {
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CHECKOUT", driver: "cloudflare" })
    const instances = new Map<string, { status: string }>([["checkout-1", { status: "running" }]])
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { WORKFLOW_CHECKOUT: {
        createBatch: async (batch: Array<{ id: string }>) => batch.filter(({ id }) => !instances.has(id)),
        get: async (id: string) => ({ id, status: async () => instances.get(id) }),
      } } } } },
    })

    const second = await unwrap(useWorkflow("checkout").start({ order: 2 }, { id: "checkout-1" }))

    expect(second).toMatchObject({ id: "checkout-1", driver: "cloudflare", status: "running" })
    expect(second.payload).toBeUndefined()
  })

  it("still reports a new Cloudflare instance as queued with its payload", async () => {
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CHECKOUT", driver: "cloudflare" })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { WORKFLOW_CHECKOUT: {
        createBatch: async (batch: Array<{ id: string }>) => batch.map(({ id }) => ({ id })),
        get: async (id: string) => ({ id }),
      } } } } },
    })

    await expect(unwrap(useWorkflow("checkout").start({ order: 3 }, { id: "checkout-3" }))).resolves.toEqual({
      id: "checkout-3",
      name: "checkout",
      payload: { order: 3 },
      driver: "cloudflare",
      status: "queued",
    })
  })
})
