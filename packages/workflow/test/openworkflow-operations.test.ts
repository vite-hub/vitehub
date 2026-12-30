import { randomUUID } from "node:crypto"

import postgres from "postgres"
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest"

import { createOperationRegistry } from "@vite-hub/internal/operations"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { workflowOperations } from "../src/operations.ts"
import { enableWorkflowDevRuns } from "../src/runtime/dev-runs.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { registerInlineWorkflowDefinition, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const registry = createOperationRegistry([{ operations: workflowOperations }])
const postgresUrl = process.env.VITEHUB_TEST_POSTGRES_URL

async function call(name: string, input: unknown) {
  return await registry.call(name, input, { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "cli" })
}

beforeEach(() => {
  resetWorkflowRuntime()
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({
    checkout: async () => ({
      default: defineWorkflow<{ order: number }>({ run: async (event, step) => await step.do("charge", () => ({ order: event.payload.order })) }),
    }),
    refund: async () => ({ default: defineWorkflow({ run: async () => "refunded" }) }),
  })
})

afterEach(async () => {
  await resetOpenWorkflowRuntime()
})

it("lists the runs that OpenWorkflow stores, newest first", async () => {
  const first = await unwrap(useWorkflow("checkout").start({ order: 1 }))
  const worker = await createOpenWorkflowWorker()
  await worker.tick()
  await worker.stop()
  const second = await unwrap(useWorkflow("refund").start(undefined, { id: "refund-2" }))

  expect(await call("workflow.list", { workflow: "refund" })).toMatchObject({ ok: true, output: { runs: [{ id: second.id, driver: "openworkflow", status: "queued", workflow: "refund" }] } })
  expect(await call("workflow.list", { status: "completed", workflow: "checkout" })).toMatchObject({ ok: true, output: { runs: [{ id: first.id, status: "completed" }] } })
  expect(await call("workflow.list", { limit: 1, workflow: "checkout" })).toMatchObject({ ok: true, output: { runs: [{ id: first.id }] } })
})

it("reads a stored run without the Workflow name", async () => {
  const started = await unwrap(useWorkflow("checkout").start({ order: 7 }))
  await unwrap(useWorkflow("refund").start(undefined, { id: "refund-7" }))

  expect(await call("workflow.get", { runId: started.id })).toMatchObject({ ok: true, output: { run: { id: started.id, status: "queued", workflow: "checkout" } } })
  expect(await call("workflow.get", { runId: "refund-7" })).toMatchObject({ ok: true, output: { run: { id: "refund-7", workflow: "refund" } } })
  expect(await call("workflow.get", { runId: "missing" })).toMatchObject({
    failure: { code: "WORKFLOW_RUN_UNKNOWN", why: expect.stringContaining("OpenWorkflow storage"), status: 400 },
    ok: false,
  })
})

it("asks for the Workflow name when two Workflows use the same id", async () => {
  await unwrap(useWorkflow("checkout").start({ order: 9 }, { id: "shared-9" }))
  await unwrap(useWorkflow("refund").start(undefined, { id: "shared-9" }))

  expect(await call("workflow.get", { runId: "shared-9" })).toMatchObject({ failure: { code: "WORKFLOW_RUN_AMBIGUOUS", status: 400 }, ok: false })
  expect(await call("workflow.get", { runId: "shared-9", workflow: "refund" })).toMatchObject({ ok: true, output: { run: { id: "shared-9", workflow: "refund" } } })
})

it("resolves inline and stored runs together before reading or cancelling", async () => {
  enableWorkflowDevRuns()
  registerInlineWorkflowDefinition("receipt", defineWorkflow({ run: async () => "sent" }))
  await unwrap(useWorkflow("receipt").start(undefined, { id: "order-42" }))
  await unwrap(useWorkflow("checkout").start({ order: 42 }, { id: "order-42" }))

  for (const operation of ["workflow.get", "workflow.cancel"]) {
    expect(await call(operation, { runId: "order-42" })).toMatchObject({ failure: { code: "WORKFLOW_RUN_AMBIGUOUS" }, ok: false })
  }
  expect(await call("workflow.get", { runId: "order-42", workflow: "receipt" })).toMatchObject({ ok: true, output: { run: { workflow: "receipt", steps: expect.any(Array) } } })
  expect(await call("workflow.cancel", { runId: "order-42", workflow: "receipt" })).toMatchObject({ failure: { code: "WORKFLOW_OPERATION_UNSUPPORTED" }, ok: false })
  expect(await call("workflow.get", { runId: "order-42", workflow: "checkout" })).toMatchObject({ ok: true, output: { run: { status: "queued" } } })
  expect(await call("workflow.cancel", { runId: "order-42", workflow: "checkout" })).toMatchObject({ ok: true, output: { run: { status: "cancelled" } } })
})

it("checks storage even for a run started by the operation", async () => {
  const started = await call("workflow.start", { workflow: "checkout", payload: { order: 42 } })
  if (!started.ok) throw new Error("start failed")
  const { id } = (started.output as { run: { id: string } }).run
  await unwrap(useWorkflow("refund").start(undefined, { id }))

  for (const operation of ["workflow.get", "workflow.cancel"]) {
    expect(await call(operation, { runId: id })).toMatchObject({ failure: { code: "WORKFLOW_RUN_AMBIGUOUS" }, ok: false })
  }
})

it("reads and cancels retained runs without a current definition", async () => {
  const started = await unwrap(useWorkflow("checkout").start({ order: 7 }, { id: "order-7" }))
  setWorkflowRuntimeRegistry({})

  expect(await call("workflow.get", { runId: started.id })).toMatchObject({ ok: true, output: { run: { status: "queued", workflow: "checkout" } } })
  expect(await call("workflow.get", { runId: "order-7", workflow: "checkout" })).toMatchObject({ ok: true, output: { run: { status: "queued", workflow: "checkout" } } })
  expect(await call("workflow.cancel", { runId: "order-7" })).toMatchObject({ ok: true, output: { run: { status: "cancelled", workflow: "checkout" } } })
})

it.skipIf(!postgresUrl)("resolves PostgreSQL runs by provider ID and idempotency key", async () => {
  const schema = `vitehub_runs_${randomUUID().replaceAll("-", "")}`
  const sql = postgres(postgresUrl!, { max: 1 })
  setWorkflowRuntimeConfig({ driver: "openworkflow", postgres: { schema, url: postgresUrl! } })
  onTestFinished(async () => {
    await resetOpenWorkflowRuntime()
    try {
      await sql`DROP SCHEMA IF EXISTS ${sql(schema)} CASCADE`
    }
    finally {
      await sql.end()
    }
  })
  const started = await unwrap(useWorkflow("checkout").start({ order: 7 }))
  await unwrap(useWorkflow("refund").start(undefined, { id: "refund-7" }))
  setWorkflowRuntimeRegistry({})

  expect(await call("workflow.get", { runId: started.id })).toMatchObject({ ok: true, output: { run: { id: started.id, workflow: "checkout" } } })
  expect(await call("workflow.get", { runId: "refund-7" })).toMatchObject({ ok: true, output: { run: { id: "refund-7", workflow: "refund" } } })
  expect(await call("workflow.cancel", { runId: "refund-7" })).toMatchObject({ ok: true, output: { run: { status: "cancelled", workflow: "refund" } } })
})
