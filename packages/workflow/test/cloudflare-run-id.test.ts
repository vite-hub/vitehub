import { afterEach, expect, it, vi } from "vitest"

import { getCloudflareWorkflowBindingName } from "../src/integrations/cloudflare.ts"
import { enableWorkflowDevRuns } from "../src/runtime/dev-runs.ts"
import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { enterWorkflowRuntimeEvent, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const checkout = defineWorkflow({ async run() {
  return { ok: true }
} })

function startWorkflow(name: string, payload: unknown, options?: { id?: string }) {
  return useWorkflow(name).start(payload, options)
}

function getRun(name: string, id: string) {
  return useWorkflow(name).get(id)
}

afterEach(() => {
  resetWorkflowRuntime()
  vi.unstubAllEnvs()
})

function isValidInstanceId(id: string) {
  return id.length <= 100 && /^[a-zA-Z0-9_][a-zA-Z0-9-_]*$/.test(id)
}

function invalidId() {
  return new Error("(instance.invalid_id) Instance ID is invalid")
}

function cloudflareBinding(name: string, existingIds: string[] = []) {
  const instances = new Map<string, unknown>(existingIds.map(id => [id, undefined]))
  const binding = {
    createBatch: vi.fn(async (batch: { id: string, params: unknown }[]) => batch.map(({ id, params }) => {
      if (!isValidInstanceId(id)) throw invalidId()
      instances.set(id, params)
      return { id, status: async () => ({ status: "queued" }) }
    })),
    get: vi.fn(async (id: string) => {
      if (!instances.has(id)) throw new Error("instance.not_found")
      return { id, status: async () => ({ status: "running" }) }
    }),
  }
  setWorkflowRuntimeConfig({ driver: "cloudflare" })
  setWorkflowRuntimeRegistry({ [name]: async () => ({ default: checkout }) })
  enterWorkflowRuntimeEvent({ req: { runtime: { cloudflare: { env: { [getCloudflareWorkflowBindingName(name)]: binding } } } } })
  return binding
}

it.each([
  { id: "checkout:1042", label: "a colon" },
  { id: "-checkout-1042", label: "a leading hyphen" },
  { id: `checkout-${"x".repeat(92)}`, label: "101 characters" },
])("rejects a run id with $label before Cloudflare sees it", async ({ id }) => {
  const binding = cloudflareBinding("checkout")

  expect(await startWorkflow("checkout", { orderId: "1042" }, { id })).toMatchObject([{
    code: "WORKFLOW_RUN_ID_INVALID",
    why: expect.stringContaining("up to 100 characters"),
  }, undefined])
  expect(binding.createBatch).not.toHaveBeenCalled()
})

it("starts and reads a run with an id that Cloudflare accepts", async () => {
  cloudflareBinding("checkout")

  await expect(unwrap(startWorkflow("checkout", { orderId: "1042" }, { id: "checkout-1042" }))).resolves.toMatchObject({ id: "checkout-1042", status: "queued" })
  await expect(unwrap(getRun("checkout", "checkout-1042"))).resolves.toMatchObject({ id: "checkout-1042", status: "running" })
})

it.each(["batch", "terminate", "terminateAll", "cf_" + "a".repeat(64)])("starts and inspects supported reserved id %s", async (id) => {
  const binding = cloudflareBinding("checkout")
  await expect(unwrap(startWorkflow("checkout", {}, { id }))).resolves.toMatchObject({ id, status: "queued" })
  await expect(unwrap(getRun("checkout", id))).resolves.toMatchObject({ id, status: "running" })
  expect(binding.get).toHaveBeenCalledWith(id)
})

it("inspects an existing cron-generated instance id", async () => {
  const id = "*/30 * * * *-1786001400000"
  const binding = cloudflareBinding("checkout", [id])
  await expect(unwrap(getRun("checkout", id))).resolves.toMatchObject({ id, status: "running" })
  expect(binding.get).toHaveBeenCalledWith(id)
})

it("reports a missing instance as unknown after querying the binding", async () => {
  const binding = cloudflareBinding("checkout")
  await expect(unwrap(getRun("checkout", "checkout:1042"))).resolves.toEqual({ id: "checkout:1042", driver: "cloudflare", name: "checkout", status: "unknown" })
  expect(binding.get).toHaveBeenCalledWith("checkout:1042")
})

it("rejects the id in vite dev, where the run is inline", async () => {
  vi.stubEnv("NODE_ENV", "production")
  enableWorkflowDevRuns()
  setWorkflowRuntimeConfig({ driver: "cloudflare" })
  setWorkflowRuntimeRegistry({ checkout: async () => ({ default: checkout }) })
  enterWorkflowRuntimeEvent({ req: { runtime: { cloudflare: { env: {} } } } })

  expect(await startWorkflow("checkout", {}, { id: "checkout:1042" })).toMatchObject([{ code: "WORKFLOW_RUN_ID_INVALID" }, undefined])
})

it("generates a valid Cloudflare instance id for a long Workflow name", async () => {
  const name = `n${"a".repeat(99)}`
  const binding = cloudflareBinding(name)

  const run = await unwrap(useWorkflow(name).start({ orderId: "1042" }))
  expect(isValidInstanceId(run.id)).toBe(true)
  expect(binding.createBatch).toHaveBeenCalledWith([{ id: run.id, params: { orderId: "1042" } }])
})

it("rejects the same run id on OpenWorkflow", async () => {
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({ checkout: async () => ({ default: checkout }) })

  expect(await startWorkflow("checkout", {}, { id: "checkout:1042" })).toMatchObject([{ code: "WORKFLOW_RUN_ID_INVALID" }, undefined])
})
