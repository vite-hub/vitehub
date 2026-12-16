import type { WorkspacePrepareSessionProgressEvent } from "../core/types.ts"

export interface WorkspaceProgressReporter {
  setData: (data: Record<string, unknown>) => void
  update: (data?: Record<string, unknown>) => Promise<void>
}

export interface PeriodicWorkspaceProgress {
  maybeUpdate: () => Promise<void>
  start: () => void
  stop: () => Promise<void>
  throwIfFailed: () => void
}

export function createPeriodicWorkspaceProgress(
  progress: WorkspaceProgressReporter,
  intervalMs: number,
  snapshot: () => Record<string, unknown>,
): PeriodicWorkspaceProgress {
  let stopped = false
  let lastReportedAt = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> | undefined
  let hasError = false
  let failure: unknown

  const recordError = (error: unknown) => {
    if (!hasError) {
      hasError = true
      failure = error
    }
  }

  const schedule = () => {
    if (stopped || timer || inFlight || hasError) return
    const delay = Math.max(0, intervalMs - (Date.now() - lastReportedAt))
    timer = setTimeout(() => {
      timer = undefined
      void emit()
    }, delay)
    timer.unref?.()
  }

  const emit = (): Promise<void> | undefined => {
    if (stopped || inFlight || hasError) return inFlight
    const task = Promise.resolve()
      .then(async () => await progress.update(snapshot()))
      .catch((error) => {
        recordError(error)
      })
      .finally(() => {
        if (inFlight === task) inFlight = undefined
        lastReportedAt = Date.now()
        schedule()
      })
    inFlight = task
    return task
  }

  return {
    async maybeUpdate() {
      if (hasError) throw failure
      if (inFlight || Date.now() - lastReportedAt < intervalMs) return
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      await emit()
      if (hasError) throw failure
    },
    start() {
      schedule()
    },
    async stop() {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (inFlight) await inFlight
      progress.setData(snapshot())
    },
    throwIfFailed() {
      if (hasError) throw failure
    },
  }
}

export async function withWorkspaceProgress<T>(
  onProgress: ((event: WorkspacePrepareSessionProgressEvent) => void | Promise<void>) | undefined,
  event: Pick<WorkspacePrepareSessionProgressEvent, "id" | "label"> & { data?: Record<string, unknown> },
  fn: (progress: WorkspaceProgressReporter) => Promise<T>,
) {
  const startedAt = Date.now()
  let latestData = event.data
  const mergeData = (data: Record<string, unknown> | undefined) => {
    if (!data) return latestData
    latestData = { ...event.data, ...data }
    return latestData
  }
  const progress: WorkspaceProgressReporter = {
    setData(data) {
      mergeData(data)
    },
    async update(data) {
      const nextData = mergeData(data)
      await onProgress?.({
        data: nextData,
        durationMs: Date.now() - startedAt,
        id: event.id,
        label: event.label,
        status: "updating",
      })
    },
  }
  await onProgress?.({ data: event.data, id: event.id, label: event.label, status: "started" })
  try {
    const result = await fn(progress)
    await onProgress?.({
      data: latestData,
      durationMs: Date.now() - startedAt,
      id: event.id,
      label: event.label,
      status: "completed",
    })
    return result
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await onProgress?.({
      data: { ...latestData, error: message },
      durationMs: Date.now() - startedAt,
      error: message,
      id: event.id,
      label: event.label,
      status: "failed",
    })
    throw error
  }
}
