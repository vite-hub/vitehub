import { kv } from "vite-hub/kv"
import { notifyRealtimeRoom } from "vite-hub/realtime/server"
import { getWorkflowRun, startWorkflow } from "vite-hub/workflow"

import { stepNames, type Repository, type Run, type RunNotice, type RunStep, type StepName } from "#shared/jobs"

export async function startReview(runId: string): Promise<void> {
  const id = `jobs-${runId}`
  const [error] = await startWorkflow("review", { runId }, { id })
  if (!error) return
  const [readError, existing] = await getWorkflowRun("review", id)
  if (readError || existing.status === "unknown") throw error
}

export async function listRepositories(): Promise<Repository[]> {
  const [listError, page] = await kv.list({ prefix: "repos:" })
  if (listError) throw listError
  const [readError, repositories] = await kv.getMany<Repository>(page.keys)
  if (readError) throw readError
  return repositories.filter(repository => repository !== null).sort((a, b) => a.addedAt.localeCompare(b.addedAt))
}

export async function createRun(repository: Repository, trigger: Run["trigger"], batch?: string): Promise<Run> {
  const run: Run = {
    id: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
    repositoryId: repository.id,
    source: repository.source,
    branch: repository.branch,
    trigger,
    ...(batch ? { batch } : {}),
    status: "queued",
    createdAt: new Date().toISOString(),
    steps: stepNames.map(name => ({ name, status: "pending" })),
    log: [],
    checks: [],
  }
  await saveRun(run)
  return run
}

export async function readRun(id: string): Promise<Run> {
  const [error, run] = await kv.get<Run>(`runs:${id}`)
  if (error) throw error
  if (!run) throw new Error(`Run ${id} does not exist.`)
  return run
}

export async function saveRun(run: Run): Promise<void> {
  const [error] = await kv.set(`runs:${run.id}`, run)
  if (error) throw error
}

export async function setStep(run: Run, name: StepName, patch: Omit<Partial<RunStep>, "name">): Promise<void> {
  const step = run.steps.find(item => item.name === name)!
  Object.assign(step, patch)
  if (patch.status === "running") step.startedAt ??= new Date().toISOString()
  if (patch.status === "passed" || patch.status === "failed" || patch.status === "skipped") step.finishedAt = new Date().toISOString()
  if (run.status === "queued") run.status = "running"
  await saveRun(run)
  await notifyRealtimeRoom("repositories", run.repositoryId, { type: "step", runId: run.id, step, status: run.status } satisfies RunNotice)
}

export async function log(run: Run, step: StepName, ...lines: string[]): Promise<void> {
  const added = lines.map(text => ({ at: new Date().toISOString(), step, text }))
  run.log.push(...added)
  await saveRun(run)
  for (const line of added) await notifyRealtimeRoom("repositories", run.repositoryId, { type: "log", runId: run.id, line } satisfies RunNotice)
}
