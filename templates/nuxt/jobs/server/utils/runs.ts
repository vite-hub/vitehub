import { and, eq } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { useRealtime } from "vite-hub/realtime/server"
import { useWorkflow } from "vite-hub/workflow"

import { stepNames, type Repository, type Run, type RunNotice, type RunStep, type StepName } from "#shared/jobs"

import { runLogs, runs } from "../databases/default"

type StoredRun = Omit<Run, "log">

export async function startReview(runId: string): Promise<void> {
  const { db } = useDatabase()
  const [claimed] = await db.update(runs).set({ status: "running" }).where(and(eq(runs.id, runId), eq(runs.status, "queued"))).returning({ id: runs.id })
  if (!claimed) return
  const [error] = await useWorkflow("review").start({ runId })
  if (!error) return
  await db.update(runs).set({ status: "queued" }).where(eq(runs.id, runId))
  throw error
}

export async function createRun(repository: Repository, trigger: Run["trigger"], batch?: string): Promise<StoredRun> {
  const { db } = useDatabase()
  const run: StoredRun = {
    id: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
    repositoryId: repository.id,
    source: repository.source,
    branch: repository.branch,
    trigger,
    batch: batch ?? null,
    status: "queued",
    createdAt: new Date().toISOString(),
    finishedAt: null,
    commit: null,
    steps: stepNames.map(name => ({ name, status: "pending" })),
    checks: [],
    sandbox: null,
    forge: null,
    report: null,
  }
  const [created] = await db.insert(runs).values(run).onConflictDoNothing().returning()
  if (created) return created
  const [existing] = await db.select().from(runs).where(and(eq(runs.batch, run.batch!), eq(runs.repositoryId, run.repositoryId)))
  return existing!
}

export async function readRun(id: string): Promise<StoredRun> {
  const { db } = useDatabase()
  const [run] = await db.select().from(runs).where(eq(runs.id, id))
  if (!run) throw new Error(`Run ${id} does not exist.`)
  return run
}

export async function saveRun(run: StoredRun, patch: Partial<StoredRun>): Promise<void> {
  Object.assign(run, patch)
  const { db } = useDatabase()
  await db.update(runs).set(patch).where(eq(runs.id, run.id))
}

export async function setStep(run: StoredRun, name: StepName, patch: Omit<Partial<RunStep>, "name">): Promise<void> {
  const step = run.steps.find(item => item.name === name)!
  Object.assign(step, patch)
  if (patch.status === "running") step.startedAt ??= new Date().toISOString()
  if (patch.status === "passed" || patch.status === "failed" || patch.status === "skipped") step.finishedAt = new Date().toISOString()
  await saveRun(run, { steps: run.steps, status: run.status === "queued" ? "running" : run.status })
  await useRealtime("repositories").room(run.repositoryId).notify({ type: "step", runId: run.id, step, status: run.status } satisfies RunNotice)
}

const linesPerD1Insert = 20

export async function log(run: StoredRun, step: StepName, ...lines: string[]): Promise<void> {
  if (!lines.length) return
  const { db } = useDatabase()
  const added = lines.map(text => ({ runId: run.id, at: new Date().toISOString(), step, text }))
  for (let start = 0; start < added.length; start += linesPerD1Insert) {
    const chunk = added.slice(start, start + linesPerD1Insert)
    await db.insert(runLogs).values(chunk)
    await useRealtime("repositories").room(run.repositoryId).notify({ type: "log", runId: run.id, lines: chunk.map(({ runId: _runId, ...line }) => line) } satisfies RunNotice)
  }
}
