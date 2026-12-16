import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { createOperationRegistry, operationCliPath } from "@vite-hub/internal/operations"

import { workflowOperations } from "../src/operations.ts"
import { defineWorkflow } from "../src/definition.ts"
import { hubWorkflow } from "../src/vite.ts"
import { enableWorkflowDevRuns } from "../src/runtime/dev-runs.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"

const registry = createOperationRegistry([{ operations: workflowOperations }])
const access = { mode: "local", sections: "all" } as const

it("prints a continuation cursor even when the list page has no matching runs", () => {
  const operation = registry.get("workflow.list")!
  const { format } = operation.cli ?? {}
  expect(format?.({ cursor: "next-page", runs: [] } as never)).toBe("No runs.\nOlder runs: --cursor next-page\n")
})

async function call(name: string, input: unknown, sections: "all" | readonly string[] = "all") {
  return await registry.call(name, input, { app: { access: { ...access, sections }, user: null }, caller: "cli" })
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
    expect(registry.operations.map(operation => [operation.name, operation.kind, operation.section])).toEqual([
      ["workflow.cancel", "destructive", "workflows"],
      ["workflow.get", "read", "workflows"],
      ["workflow.list", "read", "workflows"],
      ["workflow.pause", "write", "workflows"],
      ["workflow.restart", "destructive", "workflows"],
      ["workflow.resume", "write", "workflows"],
      ["workflow.runs-clear", "destructive", "workflows"],
      ["workflow.send-event", "write", "workflows"],
      ["workflow.start", "write", "workflows"],
      ["workflow.start-batch", "write", "workflows"],
    ])
    expect(registry.operations.map(operation => operationCliPath(operation))).toEqual([
      { command: "cancel", namespace: "workflow" },
      { command: "runs get", namespace: "workflow" },
      { command: "list", namespace: "workflow" },
      { command: "pause", namespace: "workflow" },
      { command: "restart", namespace: "workflow" },
      { command: "resume", namespace: "workflow" },
      { command: "runs clear", namespace: "workflow" },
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
    expect(started).toMatchObject({ ok: true, output: { run: { driver: "vercel", workflow: "welcome" } } })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.output as { run: { id: string } }).run
    await expect.poll(async () => await call("workflow.get", { runId: id })).toMatchObject({
      ok: true,
      output: { run: { id, result: { reply: "ADA" }, status: "completed", workflow: "welcome" } },
    })
  })

  it("redacts credentials in the result of a run", async () => {
    setWorkflowRuntimeRegistry({
      leaky: async () => ({ default: defineWorkflow({ run: async () => ({ token: "sk-live-abcdefghijklmnopqrstuvwxyz0123456789" }) }) }),
    })
    const started = await call("workflow.start", { workflow: "leaky" })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.output as { run: { id: string } }).run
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
    const okId = (ok.output as { run: { id: string } }).run.id
    const failedId = (failed.output as { run: { id: string } }).run.id

    await expect.poll(async () => await call("workflow.get", { runId: okId })).toMatchObject({
      ok: true,
      output: {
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
      output: { run: { error: { message: expect.stringContaining("SMTP rejected") }, status: "failed", steps: [{ status: "completed" }, { error: { message: expect.stringContaining("SMTP rejected") }, status: "failed" }] } },
    })
    expect(JSON.stringify(await call("workflow.get", { runId: failedId }))).not.toContain("abc.def.ghi")

    expect(await call("workflow.list", { workflow: "onboard" })).toMatchObject({ ok: true, output: { runs: [{ id: okId, status: "completed" }] } })
    expect(await call("workflow.list", { status: "failed", workflow: "broken" })).toMatchObject({ ok: true, output: { runs: [{ id: failedId }] } })
    expect(await call("workflow.list", { status: "failed", workflow: "onboard" })).toEqual(expect.objectContaining({ ok: true, output: { runs: [] } }))
    expect(await call("workflow.get", { runId: "wrun_missing" })).toMatchObject({ failure: { code: "WORKFLOW_RUN_UNKNOWN", fix: expect.any(String) }, ok: false })
    expect(await call("workflow.list", { workflow: "onboard" }, ["workflows:read"])).toMatchObject({ ok: true })
  })

  it("clears the runs that `vite dev` recorded", async () => {
    enableWorkflowDevRuns()
    const started = await call("workflow.start", { payload: { name: "ada" }, workflow: "welcome" })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.output as { run: { id: string } }).run
    await expect.poll(async () => await call("workflow.get", { runId: id })).toMatchObject({ ok: true, output: { run: { status: "completed", steps: expect.any(Array) } } })

    expect(await call("workflow.runs-clear", {}, ["workflows:read"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(await call("workflow.runs-clear", {})).toEqual(expect.objectContaining({ ok: true, output: { cleared: 1 } }))
    const read = await call("workflow.get", { runId: id })
    expect(read).toMatchObject({ ok: true, output: { run: { id, status: "completed" } } })
    expect(read.ok && (read.output as { run: object }).run).not.toHaveProperty("steps")

    enableWorkflowDevRuns()
    await call("workflow.start", { workflow: "welcome" })
    expect(await call("workflow.runs-clear", {})).toEqual(expect.objectContaining({ ok: true, output: { cleared: 1 } }))
  })

  it("says that a runtime outside `vite dev` keeps no run history", async () => {
    await call("workflow.start", { payload: { name: "ada" }, workflow: "welcome" })
    expect(await call("workflow.runs-clear", {})).toMatchObject({ failure: { code: "WORKFLOW_RUNS_UNAVAILABLE", status: 409 }, ok: false })
  })

  it("rejects an unknown Workflow with the names that exist", async () => {
    expect(await call("workflow.start", { workflow: "missing" })).toMatchObject({
      failure: { code: "WORKFLOW_DEFINITION_NOT_FOUND", why: expect.stringContaining("Available Workflows: welcome."), status: 404 },
      ok: false,
    })
  })

  it("asks for the Workflow name of a run the runtime did not start", async () => {
    expect(await call("workflow.get", { runId: "wrun_elsewhere" })).toMatchObject({
      failure: { code: "WORKFLOW_RUN_UNKNOWN", why: expect.stringContaining("needs the Workflow name to read run wrun_elsewhere"), status: 400 },
      ok: false,
    })
  })

  it("fails with WORKFLOW_DISABLED when the app disables Workflow", async () => {
    setWorkflowRuntimeConfig(false)
    expect(await call("workflow.start", { workflow: "welcome" })).toMatchObject({ failure: { code: "WORKFLOW_DISABLED", fix: expect.any(String), status: 409 }, ok: false })
  })

  it("starts a batch and lists the items that failed", async () => {
    const batch = await call("workflow.start-batch", { items: [{ payload: { name: "ada" } }, { payload: { name: "grace" }, id: "custom-id" }], workflow: "welcome" })
    expect(batch).toMatchObject({ ok: true, output: { errors: [], runs: [{ workflow: "welcome" }, { workflow: "welcome" }] } })
  })

  it("lists the runs of one Workflow a page at a time", async () => {
    const first = await call("workflow.start", { id: "list-a", workflow: "welcome" })
    const second = await call("workflow.start", { id: "list-b", workflow: "welcome" })
    if (!first.ok || !second.ok) throw new Error("start failed")
    const page = await call("workflow.list", { limit: 1, workflow: "welcome" })
    expect(page).toMatchObject({ ok: true, output: { cursor: expect.any(String), runs: [{ id: "list-b", driver: "vercel", workflow: "welcome" }] } })
    if (!page.ok) throw new Error("list failed")
    const { cursor } = page.output as { cursor: string }
    expect(await call("workflow.list", { cursor, limit: 1, workflow: "welcome" })).toEqual(expect.objectContaining({ ok: true, output: { runs: [expect.objectContaining({ id: "list-a" })] } }))
    expect(await call("workflow.list", { limit: 0, workflow: "welcome" })).toMatchObject({ ok: false })
  })

  it("fails with WORKFLOW_OPERATION_UNSUPPORTED where the host has no pause or resume", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const started = await call("workflow.start", { workflow: "welcome" })
    if (!started.ok) throw new Error("start failed")
    const { id } = (started.output as { run: { id: string } }).run
    for (const operation of ["workflow.pause", "workflow.resume"] as const) {
      expect(await call(operation, { runId: id, workflow: "welcome" })).toMatchObject({ failure: { code: "WORKFLOW_OPERATION_UNSUPPORTED", fix: expect.any(String) }, ok: false })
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
    await expect.poll(() => call("workflow.get", { runId: started.id, workflow: "welcome" })).toMatchObject({ output: { run: { result: "approved", status: "completed" } }, ok: true })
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
      expect(await call(name, input, readOnly)).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    }
  })

  it("is not reachable with a grant of another section", async () => {
    expect(await call("workflow.start", { workflow: "welcome" }, ["kv"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
  })

  it("rejects input that is not an object with a Workflow name", async () => {
    expect(await call("workflow.start", {})).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
    expect(await call("workflow.start", { workflow: " " })).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
  })
})
