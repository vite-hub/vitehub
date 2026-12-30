import { afterEach, assert, expect, it, vi } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

afterEach(() => resetWorkflowRuntime())

async function startAndFinish(name: string, run: () => unknown) {
  setWorkflowRuntimeRegistry({ [name]: async () => ({ default: defineWorkflow({ run }) }) })
  const workflow = useWorkflow(name)
  await unwrap(workflow.start(undefined, { id: "run-1" }))
  await vi.waitFor(async () => {
    const { status } = await unwrap(workflow.get("run-1"))
    if (status !== "completed" && status !== "failed") throw new Error(`The run is ${status}.`)
  })
  return workflow
}

it.each(["vercel", "cloudflare"] as const)("keeps %s inline output readable across inspections and duplicate starts", async (provider) => {
  setWorkflowRuntimeConfig({ driver: provider })
  const work = vi.fn(() => new Response(new Uint8Array([0, 128, 255]), {
    status: 201,
    statusText: "Created",
    headers: { "content-type": "application/octet-stream", "x-result": "original" },
  }))
  const workflow = await startAndFinish("repeated-inspection", work)

  const first = await unwrap(workflow.get("run-1"))
  assert(first.result instanceof Response)
  await expect(first.result.arrayBuffer()).resolves.toEqual(new Uint8Array([0, 128, 255]).buffer)
  first.result.headers.set("x-result", "changed by reader")

  for (const read of [() => unwrap(workflow.get("run-1")), () => unwrap(workflow.start(undefined, { id: "run-1" }))]) {
    const next = await read()
    expect(next.status).toBe("completed")
    assert(next.result instanceof Response)
    expect(next.result.status).toBe(201)
    expect(next.result.statusText).toBe("Created")
    expect(next.result.headers.get("x-result")).toBe("original")
    await expect(next.result.arrayBuffer()).resolves.toEqual(new Uint8Array([0, 128, 255]).buffer)
  }
  expect(work).toHaveBeenCalledOnce()
})

it("lists completed runs without rebuilding their responses", async () => {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  const workflow = await startAndFinish("list-inspection", () => new Response("saved output"))

  using response = vi.spyOn(globalThis, "Response")
  const page = await unwrap(workflow.list({ status: "completed" }))
  expect(page.items).toMatchObject([{ id: "run-1", status: "completed" }])
  expect(response).not.toHaveBeenCalled()
})

it("keeps the stored output when an inspector cancels its response", async () => {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  const workflow = await startAndFinish("cancelled-inspection", () => new Response("saved output"))

  const first = await unwrap(workflow.get("run-1"))
  assert(first.result instanceof Response)
  await first.result.body?.cancel()

  const next = await unwrap(workflow.get("run-1"))
  assert(next.result instanceof Response)
  await expect(next.result.text()).resolves.toBe("saved output")
})

it("preserves a null response body across inspections", async () => {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  const workflow = await startAndFinish("empty-inspection", () => new Response(null, { status: 204 }))

  for (let index = 0; index < 2; index++) {
    const run = await unwrap(workflow.get("run-1"))
    assert(run.result instanceof Response)
    expect(run.result.status).toBe(204)
    expect(run.result.body).toBeNull()
  }
})

it("records a failed run when its response body cannot be retained", async () => {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  const cause = new Error("output stream failed")
  const workflow = await startAndFinish("failed-output", () => new Response(new ReadableStream({
    start(controller) { controller.error(cause) },
  })))

  const run = await unwrap(workflow.get("run-1"))
  expect(run).toMatchObject({ error: { message: "output stream failed" }, status: "failed" })
  expect(run.result).toBeUndefined()
})

it("returns a plain run() value, not a Response, on inspection and duplicate start", async () => {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  const workflow = await startAndFinish("plain-inspection", () => ({ ok: true }))

  await expect(unwrap(workflow.get("run-1"))).resolves.toMatchObject({ result: { ok: true }, status: "completed" })
  await expect(unwrap(workflow.start(undefined, { id: "run-1" }))).resolves.toMatchObject({ result: { ok: true }, status: "completed" })
})
