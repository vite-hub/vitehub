import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"
import { pathToFileURL } from "node:url"

import { expect, it, vi } from "vitest"

import reviewQueue from "../../templates/nuxt/jobs/server/queues/review.ts"
import review from "../../templates/nuxt/jobs/server/sandbox-tasks/review/index.ts"
import nightly from "../../templates/nuxt/jobs/server/schedules/nightly-review.ts"
import { digest } from "../../templates/nuxt/jobs/server/utils/digest.ts"
import reviewWorkflow from "../../templates/nuxt/jobs/server/workflows/review.ts"

const { send, createRun, startReview, writes } = vi.hoisted(() => ({ send: vi.fn(), createRun: vi.fn(), startReview: vi.fn(), writes: [] as unknown[] }))

vi.mock("vite-hub/database", () => ({
  useDatabase: () => ({
    db: {
      select: () => ({ from: () => ({ orderBy: async () => [{ id: "early" }, { id: "late" }] }) }),
      insert: () => ({ values: (value: unknown) => ({ onConflictDoNothing: async () => { writes.push(value) } }) }),
    },
  }),
}))
vi.mock("vite-hub/queue", () => ({ defineQueue: (definition: unknown) => definition, useQueue: (name: string) => ({ send: (payload: unknown) => send(name, payload) }) }))
vi.mock("vite-hub/runtime", () => ({ parseDuration: () => 1_000 }))
vi.mock("vite-hub/schedule", () => ({ defineSchedule: (definition: unknown) => definition }))
vi.mock("vite-hub/workflow", () => ({ defineWorkflow: (definition: unknown) => definition }))
vi.mock("../../templates/nuxt/jobs/server/databases/default", () => ({ batches: {}, repositories: {} }))
vi.mock("../../templates/nuxt/jobs/server/utils/runs", () => ({ createRun, startReview }))
vi.mock("../../templates/nuxt/jobs/server/utils/digest", () => ({ digest: vi.fn() }))
vi.mock("../../templates/nuxt/jobs/server/utils/review/checkout", () => ({ default: async (input: unknown) => input }))
vi.mock("../../templates/nuxt/jobs/server/utils/review/checks", () => ({ default: async (input: unknown) => input }))
vi.mock("../../templates/nuxt/jobs/server/utils/review/report", () => ({ default: async () => ({}) }))

it("runs the review steps and gives the digest its own retries", async () => {
  vi.mocked(digest).mockResolvedValueOnce({ runId: "run-late", status: "passed" })
  const calls: Array<{ name: string, options?: unknown }> = []
  const step = {
    do: async (name: string, ...rest: unknown[]) => {
      const run = rest.at(-1) as (context: { attempt: number, signal: AbortSignal }) => unknown
      calls.push({ name, options: rest.length > 1 ? rest[0] : undefined })
      return await run({ attempt: 1, signal: new AbortController().signal })
    },
  }
  const event = { id: "run", name: "review", payload: { runId: "run-late" }, timestamp: new Date() }

  await expect(reviewWorkflow.run(event, step as never)).resolves.toEqual({ runId: "run-late", status: "passed" })
  expect(calls).toEqual([
    { name: "checkout" },
    { name: "checks", options: { retries: { limit: 0 }, timeout: "15 minutes" } },
    { name: "report" },
    { name: "digest", options: { retries: { limit: 3, delay: "40 seconds", backoff: "constant" }, timeout: "25 seconds" } },
  ])
  expect(digest).toHaveBeenCalledExactlyOnceWith({ runId: "run-late", failure: undefined })
  vi.mocked(digest).mockClear()
})

it("finalizes a nightly run when Workflow start attempts are exhausted", async () => {
  const error = new Error("Workflow unavailable")
  startReview.mockRejectedValue(error)
  const job = { id: "message", payload: { runId: "run-late" } }

  await expect(reviewQueue.run({ ...job, attempts: 3 })).rejects.toThrow(error)
  expect(digest).not.toHaveBeenCalled()

  await expect(reviewQueue.run({ ...job, attempts: 4 })).resolves.toBeUndefined()
  expect(digest).toHaveBeenCalledExactlyOnceWith({ runId: "run-late", failure: { step: "checkout", detail: "Workflow unavailable" } })
})

it("stores every batch member before the first queue delivery", async () => {
  const scheduledAt = new Date("2026-11-29T03:00:00Z")
  const batch = scheduledAt.toISOString()
  createRun.mockImplementation(async (repository: { id: string }, trigger: string, batchId: string) => {
    const run = { id: `run-${repository.id}`, trigger, batch: batchId }
    writes.push(run)
    return run
  })
  send.mockImplementation(async (_queue: string, { runId }: { runId: string }) => {
    expect(writes).toEqual([
      { id: "run-early", trigger: "schedule", batch },
      { id: "run-late", trigger: "schedule", batch },
      { id: batch, total: 2 },
    ])
    expect(writes).toContainEqual({ id: runId, trigger: "schedule", batch })
    return []
  })
  await expect(nightly.run({ attempt: 1, id: `srun_static_nightly-review_${batch}`, payload: undefined, scheduledAt, signal: new AbortController().signal, waitUntil: vi.fn() })).resolves.toEqual({ batch, repositories: 2 })
  expect(send.mock.calls).toEqual([["review", { runId: "run-early" }], ["review", { runId: "run-late" }]])
})

it("reports a failed install without running repository scripts", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "jobs-install-"))
  try {
    writeFileSync(join(fixture, "package.json"), JSON.stringify({ name: "fixture", dependencies: { fixture: "invalid:specifier" }, scripts: { test: "node --version" } }))
    const { stdout: archive } = await promisify(execFile)("tar", ["-czf", "-", "-C", dirname(fixture), basename(fixture)], { encoding: "buffer" })
    const result = await review({ archive, commit: "fixture-sha" })
    expect(result.commit).toBe("fixture-sha")
    expect(result.checks).toEqual([{ name: "install", command: "npm install", exitCode: 1, durationMs: expect.any(Number) }])
    expect(result.log.some(line => line.includes("npm run test"))).toBe(false)
  }
  finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

it("reviews the selected branch, never a same-named tag", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "jobs-branch-"))
  const cloneUrl = pathToFileURL(fixture).href
  const git = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)("git", ["-c", "user.name=Jobs", "-c", "user.email=jobs@example.com", ...args], { cwd: fixture })
    return stdout.trim()
  }
  try {
    await git("init", "--initial-branch=main")
    await git("commit", "--allow-empty", "-m", "Default commit")
    const main = await git("rev-parse", "HEAD")
    const ref = "release/next"
    await git("tag", ref)
    await git("switch", "-c", ref)
    await git("commit", "--allow-empty", "-m", "Release commit")
    const release = await git("rev-parse", "HEAD")
    await git("switch", "main")

    expect(release).not.toBe(main)
    await expect(review({ cloneUrl })).resolves.toMatchObject({ commit: main })
    await expect(review({ cloneUrl, ref })).resolves.toMatchObject({ commit: release })

    await git("branch", "-D", ref)
    await expect(review({ cloneUrl, ref })).rejects.toThrow(`Branch ${ref} does not exist.`)
  }
  finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
