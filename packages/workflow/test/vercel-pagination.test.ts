import { afterEach, expect, it } from "vitest"
import { runInNewContext } from "node:vm"

import { createVercelDriver, setVercelWorkflowRuntimeLoader, setVercelWorkflowRuntimeModules } from "../src/runtime/vercel.ts"
import type { VercelRun } from "../src/runtime/vercel.ts"

const workflowId = "workflow-pagination"
const emptyPages = { list: async () => ({ data: [], hasMore: false }) }

async function inspect(id: string, workflow = workflowId) {
  return await createVercelDriver(workflow).get({ id, name: "pagination", runtimeEvent: undefined })
}

function installStepsList(list: (options: unknown) => Promise<{ cursor?: string | null, data: unknown[], hasMore: boolean }>) {
  const run: VercelRun = {
    cancel: async () => {},
    completedAt: Promise.resolve(undefined),
    createdAt: Promise.resolve(new Date("2026-01-01T00:00:00Z")),
    exists: Promise.resolve(true),
    returnValue: Promise.resolve(undefined),
    runId: "wrun_pagination",
    startedAt: Promise.resolve(undefined),
    status: Promise.resolve("running"),
    workflowName: Promise.resolve(workflowId),
  }
  setVercelWorkflowRuntimeModules({
    getHookByToken: async () => ({ runId: run.runId }),
    getRun: () => run,
    resumeHook: async () => ({}),
    start: async () => run,
  }, { getWorld: async () => ({ events: emptyPages, runs: emptyPages, steps: { list } }) })
}

afterEach(() => setVercelWorkflowRuntimeLoader())

it("reads Vercel step pages through empty pages and ignores a final cursor", async () => {
  const requests: unknown[] = []
  const step = { attempt: 1, status: "completed", stepId: "step-one", stepName: "first" }
  const pages = [
    { cursor: "one", data: [], hasMore: true },
    { cursor: "two", data: [step], hasMore: true },
    { cursor: "two", data: [], hasMore: false },
  ]
  installStepsList(async (options) => {
    requests.push(options)
    const page = pages.shift()
    if (!page) throw new Error("Unexpected extra page request.")
    return page
  })

  const result = await inspect("wrun_pagination")

  expect(result.steps).toMatchObject([{ id: "step-one", name: "first", status: "completed" }])
  expect(requests).toEqual([undefined, "one", "two"].map(cursor => ({
    pagination: { cursor, limit: 100, sortOrder: "asc" },
    resolveData: "none",
    runId: "wrun_pagination",
  })))
})

it("reads more than one page of steps without passing the Vercel page limit", async () => {
  const maxLimit = 100
  const stored = Array.from({ length: 250 }, (_, index) => ({ attempt: 1, status: "completed", stepId: `step-${index}`, stepName: `step ${index}` }))
  const limits: unknown[] = []
  installStepsList(async (options) => {
    const { cursor, limit } = (options as { pagination: { cursor?: string, limit: number } }).pagination
    limits.push(limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
      throw Object.assign(new Error(`GET /v2/runs/wrun_pagination/steps -> HTTP 400: limit must be between 1 and ${maxLimit}`), { status: 400 })
    }
    const start = cursor ? Number(cursor) : 0
    const end = Math.min(start + limit, stored.length)
    return { cursor: end < stored.length ? String(end) : null, data: stored.slice(start, end), hasMore: end < stored.length }
  })

  const result = await inspect("wrun_pagination")

  expect(result.steps?.map(step => step.id)).toEqual(stored.map(step => step.stepId))
  expect(limits).toEqual([100, 100, 100])
})

it.each([
  { cursors: ["one", "one"], name: "a repeated cursor" },
  { cursors: ["one", "two", "one"], name: "a cursor cycle" },
])("rejects $name before requesting the same page again", async ({ cursors }) => {
  let calls = 0
  installStepsList(async () => {
    const cursor = cursors[calls++]
    if (!cursor) throw new Error("Pagination safety stop: the provider page was requested again.")
    return { cursor, data: [], hasMore: true }
  })

  await expect(inspect("wrun_pagination")).rejects.toMatchObject({
    cause: { code: "WORKFLOW_R0026" },
    code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
    details: { operation: "list-steps", provider: "vercel" },
  })
  expect(calls).toBe(cursors.length)
})

it.each([undefined, null, ""])("rejects an unfinished page with cursor %j", async (cursor) => {
  installStepsList(async () => ({ cursor, data: [], hasMore: true }))

  await expect(inspect("wrun_pagination")).rejects.toMatchObject({
    cause: { code: "WORKFLOW_R0026" },
    code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
    details: { operation: "list-steps", provider: "vercel" },
  })
})

it("preserves Vercel run dates created in another realm", async () => {
  const foreignDate = runInNewContext('new Date("2026-01-01T00:00:00.000Z")') as Date
  const run: VercelRun = {
    cancel: async () => {},
    completedAt: Promise.resolve(undefined),
    createdAt: Promise.resolve(foreignDate),
    exists: Promise.resolve(true),
    returnValue: Promise.resolve(undefined),
    runId: "wrun_cross-realm-date",
    startedAt: Promise.resolve(undefined),
    status: Promise.resolve("running"),
    workflowName: Promise.resolve("workflow-cross-realm-date"),
  }
  setVercelWorkflowRuntimeModules({
    getHookByToken: async () => ({ runId: run.runId }),
    getRun: () => run,
    resumeHook: async () => ({}),
    start: async () => run,
  }, { getWorld: async () => ({ events: emptyPages, runs: emptyPages, steps: emptyPages }) })

  await expect(inspect(run.runId, "workflow-cross-realm-date"))
    .resolves.toMatchObject({ createdAt: new Date("2026-01-01T00:00:00.000Z") })
})
