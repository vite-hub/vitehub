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
import reviewWorkflow from "../../templates/nuxt/jobs/server/workflows/review/index.ts"

const { sendQueue, createRun, startReview, writes } = vi.hoisted(() => ({ sendQueue: vi.fn(), createRun: vi.fn(), startReview: vi.fn(), writes: [] as unknown[] }))

vi.mock("vite-hub/database", () => ({
  useDatabase: () => ({
    db: {
      select: () => ({ from: () => ({ orderBy: async () => [{ id: "early" }, { id: "late" }] }) }),
      insert: () => ({ values: (value: unknown) => ({ onConflictDoNothing: async () => { writes.push(value) } }) }),
    },
  }),
}))
vi.mock("vite-hub/queue", () => ({ defineQueue: (definition: unknown) => definition, sendQueue }))
vi.mock("vite-hub/runtime", () => ({ parseDuration: () => 1_000 }))
vi.mock("vite-hub/schedule", () => ({ defineSchedule: (definition: unknown) => definition }))
vi.mock("vite-hub/workflow", () => ({ defineWorkflow: (definition: unknown) => definition }))
vi.mock("../../templates/nuxt/jobs/server/databases/default", () => ({ batches: {}, repositories: {} }))
vi.mock("../../templates/nuxt/jobs/server/utils/runs", () => ({ createRun, startReview }))
vi.mock("../../templates/nuxt/jobs/server/utils/digest", () => ({ digest: vi.fn() }))
vi.mock("../../templates/nuxt/jobs/server/workflows/review/01.checkout", () => ({ default: async (input: unknown) => input }))
vi.mock("../../templates/nuxt/jobs/server/workflows/review/02.checks", () => ({ default: async (input: unknown) => input, timeout: "15 minutes" }))
vi.mock("../../templates/nuxt/jobs/server/workflows/review/03.report", () => ({ default: async () => ({}) }))

it("waits for the digest claim to expire before a native retry", async () => {
  vi.mocked(digest).mockRejectedValueOnce(new Error("Digest delivery is in progress."))
  const now = Date.parse("2026-11-29T03:00:00Z")
  vi.setSystemTime(now)
  try {
    await expect(reviewWorkflow.native!({ name: "review", provider: "vercel", payload: { runId: "run-late" } })).rejects.toMatchObject({
      name: "RetryableError",
      message: "Digest delivery is in progress.",
      retryAfter: new Date(now + 40_000),
    })
  }
  finally {
    vi.useRealTimers()
    vi.mocked(digest).mockClear()
  }
})

it("finalizes a nightly run when Workflow start attempts are exhausted", async () => {
  const error = new Error("Workflow unavailable")
  startReview.mockRejectedValue(error)
  const job = { id: "message", payload: { runId: "run-late" } }

  await expect(reviewQueue.handler({ ...job, attempts: 3 })).rejects.toThrow(error)
  expect(digest).not.toHaveBeenCalled()

  await expect(reviewQueue.handler({ ...job, attempts: 4 })).resolves.toBeUndefined()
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
  sendQueue.mockImplementation(async (_queue, { runId }: { runId: string }) => {
    expect(writes).toEqual([
      { id: "run-early", trigger: "schedule", batch },
      { id: "run-late", trigger: "schedule", batch },
      { id: batch, total: 2 },
    ])
    expect(writes).toContainEqual({ id: runId, trigger: "schedule", batch })
    return []
  })
  await expect(nightly.handler({ scheduledAt, id: "nightly-review", idempotencyKey: `schedule:nightly-review:${batch}`, waitUntil: vi.fn() })).resolves.toEqual({ batch, repositories: 2 })
  expect(sendQueue.mock.calls).toEqual([["review", { runId: "run-early" }], ["review", { runId: "run-late" }]])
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
