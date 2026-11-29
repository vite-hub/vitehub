import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"

import { expect, it, vi } from "vitest"

import review from "../../templates/nuxt/jobs/server/sandbox-tasks/review/index.ts"
import nightly from "../../templates/nuxt/jobs/server/schedules/nightly-review.ts"

const { set, sendQueue, createRun, listRepositories } = vi.hoisted(() => ({
  set: vi.fn(),
  sendQueue: vi.fn(),
  createRun: vi.fn(),
  listRepositories: vi.fn(),
}))

vi.mock("vite-hub/kv", () => ({ kv: { set } }))
vi.mock("vite-hub/queue", () => ({ sendQueue }))
vi.mock("vite-hub/schedule", () => ({ defineSchedule: (definition: unknown) => definition }))
vi.mock("../../templates/nuxt/jobs/server/utils/runs", () => ({ createRun, listRepositories }))
vi.mock("../../templates/nuxt/jobs/server/workflows/review/04.digest", () => ({ default: vi.fn() }))

it("stores complete membership before the first queue delivery", async () => {
  const scheduledAt = new Date("2026-11-29T03:00:00Z")
  const batch = scheduledAt.toISOString()
  const store = new Map<string, unknown>()
  listRepositories.mockResolvedValue([{ id: "early" }, { id: "late" }])
  createRun.mockImplementation(async (repository: { id: string }) => ({ id: repository.id }))
  set.mockImplementation(async (key: string, value: unknown) => { store.set(key, value); return [] })
  sendQueue.mockImplementation(async () => {
    expect(store.get(`batches:${batch}`)).toEqual({ batch, runIds: ["early", "late"] })
    return []
  })
  await expect(nightly.handler({ scheduledAt, id: "nightly-review", idempotencyKey: `schedule:nightly-review:${batch}`, waitUntil: vi.fn() })).resolves.toEqual({ batch, runs: 2 })
  expect(sendQueue.mock.calls).toEqual([["review", { runId: "early" }], ["review", { runId: "late" }]])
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
