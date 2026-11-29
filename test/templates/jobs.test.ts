import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"

import { expect, it, vi } from "vitest"

import review from "../../templates/nuxt/jobs/server/sandbox-tasks/review/index.ts"
import nightly from "../../templates/nuxt/jobs/server/schedules/nightly-review.ts"

const { sendQueue, writes } = vi.hoisted(() => ({ sendQueue: vi.fn(), writes: [] as unknown[] }))

vi.mock("vite-hub/database", () => ({
  useDatabase: () => ({
    db: {
      select: () => ({ from: () => ({ orderBy: async () => [{ id: "early" }, { id: "late" }] }) }),
      insert: () => ({ values: (value: unknown) => ({ onConflictDoNothing: async () => { writes.push(value) } }) }),
    },
  }),
}))
vi.mock("vite-hub/queue", () => ({ sendQueue }))
vi.mock("vite-hub/schedule", () => ({ defineSchedule: (definition: unknown) => definition }))
vi.mock("../../templates/nuxt/jobs/server/databases/default", () => ({ batches: {}, repositories: {} }))
vi.mock("../../templates/nuxt/jobs/server/utils/runs", () => ({ createRun: vi.fn() }))
vi.mock("../../templates/nuxt/jobs/server/utils/digest", () => ({ digest: vi.fn() }))

it("stores the batch size before the first queue delivery", async () => {
  const scheduledAt = new Date("2026-11-29T03:00:00Z")
  const batch = scheduledAt.toISOString()
  sendQueue.mockImplementation(async () => {
    expect(writes).toEqual([{ id: batch, total: 2 }])
    return []
  })
  await expect(nightly.handler({ scheduledAt, id: "nightly-review", idempotencyKey: `schedule:nightly-review:${batch}`, waitUntil: vi.fn() })).resolves.toEqual({ batch, repositories: 2 })
  expect(sendQueue.mock.calls).toEqual([["review", { batch, repository: { id: "early" } }], ["review", { batch, repository: { id: "late" } }]])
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
