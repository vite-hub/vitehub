import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { createOperationRegistry, operationCliPath, runOperation } from "@vite-hub/internal/operations"

import { workflowOperations } from "../src/operations.ts"
import { defineWorkflow } from "../src/definition.ts"
import { hubWorkflow } from "../src/vite.ts"
import { enableWorkflowDevRuns } from "../src/runtime/dev-runs.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"

const registry = createOperationRegistry([{ operations: workflowOperations }])
const access = { mode: "local", sections: "all" } as const

async function call(name: string, input: unknown, sections: "all" | readonly string[] = "all") {
  return await runOperation(registry, name, input, { access: { ...access, sections }, surface: "cli", user: null })
}

beforeEach(() => {
  resetWorkflowRuntime()
  setWorkflowRuntimeConfig({ driver: "vercel" })
  setWorkflowRuntimeRegistry({
    welcome: async () => ({ default: defineWorkflow<{ name?: string } | undefined>({ run: async event => ({ reply: String(event.payload?.name ?? "nobody").toUpperCase() }) }) }),
  })
})

afterEach(async () => {
  await resetOpenWorkflowRuntime()
  resetWorkflowRuntime()
})

describe("workflow operations", () => {
  it("are the workflow commands of the Workflows Console section", () => {
    expect(registry.list().map(operation => [operation.name, operation.kind, operation.section])).toEqual([
      ["workflow.cancel", "destructive", "workflows"],
      ["workflow.get", "read", "workflows"],
      ["workflow.list", "read", "workflows"],
      ["workflow.pause", "write", "workflows"],
      ["workflow.restart", "destructive", "workflows"],
      ["workflow.resume", "write", "workflows"],
      ["workflow.runs-clear", "destructive", "workflows"],
      ["workflow.runs-list", "read", "workflows"],
      ["workflow.send-event", "write", "workflows"],
      ["workflow.start", "write", "workflows"],
      ["workflow.start-batch", "write", "workflows"],
    ])
    expect(registry.list().map(operation => operationCliPath(operation))).toEqual([
      { command: "cancel", namespace: "workflow" },
      { command: "runs get", namespace: "workflow" },
      { command: "list", namespace: "workflow" },
      { command: "pause", namespace: "workflow" },
      { command: "restart", namespace: "workflow" },
      { command: "resume", namespace: "workflow" },
      { command: "runs clear", namespace: "workflow" },
      { command: "runs list", namespace: "workflow" },
      { command: "send-event", namespace: "workflow" },
      { command: "start", namespace: "workflow" },
      { command: "start-batch", namespace: "workflow" },
    ])
  })

  it("are contributed by the Workflow Vite plugin", async () => {
    const plugin = hubWorkflow()
    const [entry] = plugin.vitehub?.operations ?? []
    expect(entry).toMatchObject({ export: "workflowOperations", module: expect.stringMatching(/[\\/]workflow[\\/](?:src|dist)[\\/]operations\.(?:ts|js)$/) })
    expect(await entry?.load?.()).toBe(workflowOperations)
  })

  it("starts a run and reads it back without naming the Workflow", async () => {
    const started = await call("workflow.start", { payload: { name: "ada" }, workflow: "welcome" })
    expect(started).toMatchObject({ ok: true, value: { run: { provider: "vercel", workflow: "welcome" } } })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.value as { run: { id: string } }).run
    await expect.poll(async () => await call("workflow.get", { runId: id })).toMatchObject({
      ok: true,
      value: { run: { id, result: { reply: "ADA" }, status: "completed", workflow: "welcome" } },
    })
  })

  it("redacts credentials in the result of a run", async () => {
    setWorkflowRuntimeRegistry({
      leaky: async () => ({ default: defineWorkflow({ run: async () => ({ token: "sk-live-abcdefghijklmnopqrstuvwxyz0123456789" }) }) }),
    })
    const started = await call("workflow.start", { workflow: "leaky" })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.value as { run: { id: string } }).run
    await expect.poll(async () => JSON.stringify(await call("workflow.get", { runId: id }))).toContain("completed")
    expect(JSON.stringify(await call("workflow.get", { runId: id }))).not.toContain("sk-live-abcdefghijklmnopqrstuvwxyz0123456789")
  })

  it("lists and shows the runs that `vite dev` recorded, with steps, result, and error", async () => {
    enableWorkflowDevRuns()
    const folder = (fail: boolean) => async () => ({
      default: defineWorkflow({
        run: async (_event, step) => {
          await step.do("load", async () => ({ user: "ada" }))
          return await step.do("send", { retries: { limit: 0 } }, async () => {
            if (fail) throw new Error("SMTP rejected Bearer abc.def.ghi")
            return { sent: true }
          })
        },
      }),
    })
    setWorkflowRuntimeRegistry({ broken: folder(true), onboard: folder(false) })

    const ok = await call("workflow.start", { workflow: "onboard" })
    const failed = await call("workflow.start", { workflow: "broken" })
    if (!ok.ok || !failed.ok) throw new Error("start failed")
    const okId = (ok.value as { run: { id: string } }).run.id
    const failedId = (failed.value as { run: { id: string } }).run.id

    await expect.poll(async () => await call("workflow.get", { runId: okId })).toMatchObject({
      ok: true,
      value: {
        run: {
          id: okId,
          result: { sent: true },
          status: "completed",
          steps: [
            { name: "load", output: { user: "ada" }, status: "completed" },
            { name: "send", output: { sent: true }, status: "completed" },
          ],
          workflow: "onboard",
        },
      },
    })
    await expect.poll(async () => await call("workflow.get", { runId: failedId })).toMatchObject({
      ok: true,
      value: { run: { error: { message: expect.stringContaining("SMTP rejected") }, status: "failed", steps: [{ status: "completed" }, { error: { message: expect.stringContaining("SMTP rejected") }, status: "failed" }] } },
    })
    expect(JSON.stringify(await call("workflow.get", { runId: failedId }))).not.toContain("abc.def.ghi")

    expect(await call("workflow.runs-list", {})).toMatchObject({ ok: true, value: { runs: [{ id: failedId, stepCount: 2 }, { id: okId, stepCount: 2 }] } })
    expect(await call("workflow.runs-list", { status: "failed" })).toMatchObject({ ok: true, value: { runs: [{ id: failedId }] } })
    expect(await call("workflow.runs-list", { limit: 1, workflow: "onboard" })).toMatchObject({ ok: true, value: { runs: [{ id: okId }] } })
    expect(await call("workflow.get", { runId: "wrun_missing" })).toMatchObject({ code: "WORKFLOW_RUN_UNKNOWN", fix: expect.any(String), ok: false })
    expect(await call("workflow.runs-list", {}, ["workflows:read"])).toMatchObject({ ok: true })
  })

  it("clears the runs that `vite dev` recorded", async () => {
    enableWorkflowDevRuns()
    const started = await call("workflow.start", { payload: { name: "ada" }, workflow: "welcome" })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.value as { run: { id: string } }).run
    await expect.poll(async () => await call("workflow.get", { runId: id })).toMatchObject({ ok: true, value: { run: { status: "completed", steps: expect.any(Array) } } })

    expect(await call("workflow.runs-clear", {}, ["workflows:read"])).toMatchObject({ ok: false, status: 403 })
    expect(await call("workflow.runs-clear", {})).toEqual({ ok: true, value: { cleared: 1 } })
    expect(await call("workflow.runs-list", {})).toMatchObject({ ok: true, value: { runs: [] } })
    const read = await call("workflow.get", { runId: id })
    expect(read).toMatchObject({ ok: true, value: { run: { id, status: "completed" } } })
    expect(read.ok && (read.value as { run: object }).run).not.toHaveProperty("steps")

    enableWorkflowDevRuns()
    await call("workflow.start", { workflow: "welcome" })
    expect(await call("workflow.runs-list", {})).toMatchObject({ ok: true, value: { runs: [{ workflow: "welcome" }] } })
    expect(await call("workflow.runs-clear", {})).toEqual({ ok: true, value: { cleared: 1 } })
  })

  it("says that a runtime outside `vite dev` keeps no run history", async () => {
    await call("workflow.start", { payload: { name: "ada" }, workflow: "welcome" })
    expect(await call("workflow.runs-list", {})).toMatchObject({ code: "WORKFLOW_RUNS_UNAVAILABLE", fix: expect.stringContaining("vite dev"), ok: false, status: 409 })
    expect(await call("workflow.runs-clear", {})).toMatchObject({ code: "WORKFLOW_RUNS_UNAVAILABLE", ok: false, status: 409 })
  })

  it("rejects an unknown Workflow with the names that exist", async () => {
    expect(await call("workflow.start", { workflow: "missing" })).toMatchObject({
      code: "WORKFLOW_DEFINITION_NOT_FOUND",
      message: expect.stringContaining("Available Workflows: welcome."),
      ok: false,
      status: 404,
    })
  })

  it("asks for the Workflow name of a run the runtime did not start", async () => {
    expect(await call("workflow.get", { runId: "wrun_elsewhere" })).toMatchObject({
      code: "WORKFLOW_RUN_UNKNOWN",
      message: expect.stringContaining("needs the Workflow name to read run wrun_elsewhere"),
      ok: false,
      status: 400,
    })
  })

  it("fails with WORKFLOW_DISABLED when the app disables Workflow", async () => {
    setWorkflowRuntimeConfig(false)
    expect(await call("workflow.start", { workflow: "welcome" })).toMatchObject({ code: "WORKFLOW_DISABLED", fix: expect.any(String), ok: false, status: 409 })
  })

  it("starts a batch and lists the items that failed", async () => {
    const batch = await call("workflow.start-batch", { items: [{ payload: { name: "ada" } }, { payload: { name: "grace" }, id: "custom-id" }], workflow: "welcome" })
    expect(batch).toMatchObject({ ok: true, value: { errors: [], runs: [{ workflow: "welcome" }, { workflow: "welcome" }] } })
  })

  it("lists the runs of one Workflow a page at a time", async () => {
    const first = await call("workflow.start", { id: "list-a", workflow: "welcome" })
    const second = await call("workflow.start", { id: "list-b", workflow: "welcome" })
    if (!first.ok || !second.ok) throw new Error("start failed")
    const page = await call("workflow.list", { limit: 1, workflow: "welcome" })
    expect(page).toMatchObject({ ok: true, value: { cursor: expect.any(String), runs: [{ id: "list-b", provider: "vercel", workflow: "welcome" }] } })
    if (!page.ok) throw new Error("list failed")
    const { cursor } = page.value as { cursor: string }
    expect(await call("workflow.list", { cursor, limit: 1, workflow: "welcome" })).toMatchObject({ ok: true, value: { runs: [{ id: "list-a" }] } })
    expect(await call("workflow.list", { limit: 0, workflow: "welcome" })).toMatchObject({ ok: false })
  })

  it("fails with WORKFLOW_OPERATION_UNSUPPORTED where the host has no pause or resume", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const started = await call("workflow.start", { workflow: "welcome" })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.value as { run: { id: string } }).run
    for (const operation of ["workflow.pause", "workflow.resume"] as const) {
      expect(await call(operation, { runId: id, workflow: "welcome" })).toMatchObject({ code: "WORKFLOW_OPERATION_UNSUPPORTED", fix: expect.any(String), ok: false })
    }
  })

  it("delivers an event through the send-event operation", async () => {
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: defineWorkflow({ run: async (_event, step) => (await step.waitForEvent<string>("approval", { type: "approval" }))?.payload }) }),
    })
    const [, started] = await useWorkflow("welcome").start()
    if (!started) throw new Error("start failed")

    expect(await call("workflow.send-event", { payload: "approved", runId: started.id, type: "approval", workflow: "welcome" }, ["workflows"])).toMatchObject({ ok: true })
    await expect.poll(() => call("workflow.get", { runId: started.id, workflow: "welcome" })).toMatchObject({ value: { run: { result: "approved", status: "completed" } }, ok: true })
  })

  it("lets a read-only grant read runs but not start, cancel, or control them", async () => {
    const readOnly = ["workflows:read"] as const
    expect(await call("workflow.get", { runId: "wrun_1", workflow: "welcome" }, readOnly)).not.toMatchObject({ status: 403 })
    for (const [name, input] of [
      ["workflow.start", { workflow: "welcome" }],
      ["workflow.start-batch", { items: [{}], workflow: "welcome" }],
      ["workflow.cancel", { runId: "wrun_1", workflow: "welcome" }],
      ["workflow.pause", { runId: "wrun_1", workflow: "welcome" }],
      ["workflow.resume", { runId: "wrun_1", workflow: "welcome" }],
      ["workflow.restart", { runId: "wrun_1", workflow: "welcome" }],
      ["workflow.send-event", { runId: "wrun_1", type: "approval", workflow: "welcome" }],
    ] as const) {
      expect(await call(name, input, readOnly)).toMatchObject({ code: "INTERNAL_R0023", ok: false, status: 403 })
    }
  })

  it("is not reachable with a grant of another section", async () => {
    expect(await call("workflow.start", { workflow: "welcome" }, ["kv"])).toMatchObject({ ok: false, status: 403 })
  })

  it("rejects input that is not an object with a Workflow name", async () => {
    expect(await call("workflow.start", {})).toMatchObject({ ok: false, status: 400 })
    expect(await call("workflow.start", { workflow: " " })).toMatchObject({ ok: false, status: 400 })
  })
})
