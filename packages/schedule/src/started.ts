import { isIanaTimeZone } from "@vite-hub/internal/runtime/time-zone"
import { isPlainRecord, isRecordOrFunction as isPlainObject } from "@vite-hub/internal/object"
import { parseCronExpression } from "cron-schedule"

import { parseScheduledAt } from "./runtime/date.ts"
import { checkSchedulePayload } from "./payload.ts"
import { createStartedScheduleId, fromScheduleTimer, isScheduleTimer, isStartedScheduleIdOf, loadStartableDefinition, scheduleTimerInstanceId, startedScheduleIdOfInstance, startedScheduleNameOf, startedScheduleIdTime, toScheduleTimer, windowOf } from "./runtime/started.ts"
import { scheduleTimerWorkflowName } from "./runtime/started-name.ts"
import { getStartedScheduleRuntime, waitForProcessScheduleRuntime } from "./runtime/state.ts"
import { startedScheduleErrors } from "./started-errors.ts"

import type { Result } from "@vite-hub/runtime"
import type { Page, PageOptions } from "@vite-hub/runtime/grammar"
import type { WorkflowClient, WorkflowRun } from "@vite-hub/workflow"
import type { StartedScheduleRuntime } from "./runtime/state.ts"
import type { StartedScheduleErrorCode } from "./started-errors.ts"
import type { ScheduleDefinition, StartedSchedule, StartScheduleOptions } from "./types.ts"

const optionKeys = new Set(["at", "cron", "payload", "timeZone"])

function isString(value: unknown): value is string {
  return typeof value === "string"
}

function isJsonValue(value: unknown, ancestors = new Set<object>()): boolean {
  switch (typeof value) {
    case "string":
    case "boolean": return true
    case "number": return Number.isFinite(value)
    case "object": {
      if (value === null) return true
      if (ancestors.has(value)) return false
      if (!Array.isArray(value) && !isPlainRecord(value)) return false
      if (Object.getOwnPropertySymbols(value).length) return false
      ancestors.add(value)
      try {
        if (Array.isArray(value)) {
          for (let index = 0; index < value.length; index++) {
            if (!Object.hasOwn(value, index) || !isJsonValue(value[index], ancestors)) return false
          }
          return true
        }
        return Object.values(value).every(entry => isJsonValue(entry, ancestors))
      }
      finally {
        ancestors.delete(value)
      }
    }
    default: return false
  }
}

function invalid(problem: string): Result<never, StartedScheduleErrorCode> {
  return [startedScheduleErrors.SCHEDULE_INVALID_OPTIONS({ problem }), undefined]
}

function isFiveFieldCron(cron: string): boolean {
  if (cron.trim() !== cron || cron.split(/\s+/).length !== 5) return false
  try {
    parseCronExpression(cron)
    return true
  }
  catch {
    return false
  }
}

function parseOptions(name: string, options: unknown): Result<StartedSchedule, StartedScheduleErrorCode> {
  if (!isPlainObject(options)) return invalid("pass an object with `at` or `cron`.")
  const unknownKey = Object.keys(options).find(key => !optionKeys.has(key))
  if (unknownKey !== undefined) return invalid(`\`${unknownKey}\` is not an option.`)
  const { at, cron, payload, timeZone } = options
  if ((at === undefined) === (cron === undefined)) return invalid("pass `at` for one run or `cron` for a repeating Schedule, not both and not neither.")

  const id = createStartedScheduleId(name)
  const schedule: StartedSchedule = { createdAt: new Date(startedScheduleIdTime(id)!), id, name }
  if (at !== undefined) {
    if (timeZone !== undefined) return invalid("`timeZone` applies to `cron`. Give `at` as an ISO 8601 date-time with its offset instead.")
    try {
      // SAFETY: parseScheduledAt() accepts unknown values and throws for anything other than a Date or a zoned ISO string.
      schedule.at = parseScheduledAt(at as Date | string)
    }
    catch {
      return invalid("`at` must be a Date or an ISO 8601 date-time with a time zone, such as \"2026-11-08T09:00:00Z\".")
    }
  }
  else {
    if (!isString(cron) || !isFiveFieldCron(cron)) return invalid("`cron` must be a five-field cron expression, such as \"0 9 * * 1-5\".")
    schedule.cron = cron
    if (timeZone !== undefined) {
      if (!isIanaTimeZone(timeZone)) return invalid("`timeZone` must be an IANA time zone, such as \"Europe/Madrid\".")
      schedule.timeZone = timeZone
    }
  }
  if (payload !== undefined) {
    let text: string | undefined
    try {
      if (!isJsonValue(payload)) return invalid("`payload` must be a JSON value.")
      text = JSON.stringify(payload)
    }
    catch {
      text = undefined
    }
    if (text === undefined) return invalid("`payload` must be a JSON value.")
    schedule.payload = JSON.parse(text)
  }
  return [undefined, schedule]
}

function requireRuntime(): Result<StartedScheduleRuntime, StartedScheduleErrorCode> {
  const runtime = getStartedScheduleRuntime()
  return runtime ? [undefined, runtime] : [startedScheduleErrors.SCHEDULE_STORE_MISSING(), undefined]
}

const aliveStatusList = ["queued", "running", "waiting", "paused"] as const
const aliveStatuses: ReadonlySet<WorkflowRun["status"]> = new Set(aliveStatusList)

function codeOf(error: unknown): unknown {
  return error && typeof error === "object" ? Reflect.get(error, "code") : undefined
}

function toStartedError(cause: unknown): ReturnType<typeof startedScheduleErrors.SCHEDULE_STORE_MISSING> | ReturnType<typeof startedScheduleErrors.SCHEDULE_STORE_FAILED> {
  const code = codeOf(cause)
  return code === "WORKFLOW_DEFINITION_NOT_FOUND" || code === "WORKFLOW_DISABLED"
    ? startedScheduleErrors.SCHEDULE_STORE_MISSING()
    : startedScheduleErrors.SCHEDULE_STORE_FAILED({ cause })
}

async function fromWorkflow<T>(work: (client: WorkflowClient) => Promise<Result<T, string>>): Promise<Result<T, StartedScheduleErrorCode>> {
  try {
    const { useWorkflow } = await import("@vite-hub/workflow")
    const [error, data] = await work(useWorkflow(scheduleTimerWorkflowName))
    return error ? [toStartedError(error), undefined] : [undefined, data]
  }
  catch (cause) {
    return [toStartedError(cause), undefined]
  }
}

function toStartedSchedule(run: WorkflowRun, id: string, name: string): StartedSchedule {
  return isScheduleTimer(run.payload) ? fromScheduleTimer(run.payload) : { createdAt: new Date(startedScheduleIdTime(id)!), id, name }
}

function nameOf(id: string, name: string | undefined): string | undefined {
  if (name !== undefined) return isStartedScheduleIdOf(id, name) ? name : undefined
  return startedScheduleNameOf(id, Object.keys(getStartedScheduleRuntime()?.registry ?? {}))
}

function instanceIds(id: string): string[] {
  const now = windowOf(Date.now())
  return [...new Set([id, scheduleTimerInstanceId(id, now - 1), scheduleTimerInstanceId(id, now), scheduleTimerInstanceId(id, now + 1)])]
}

async function aliveRuns(client: WorkflowClient, id: string): Promise<Result<WorkflowRun[], string>> {
  const ids = instanceIds(id)
  const settled = await Promise.allSettled(ids.map(instanceId => client.get(instanceId)))
  const anchorResult = settled[0]!
  if (anchorResult.status === "rejected") throw anchorResult.reason
  const [anchorError, anchor] = anchorResult.value
  if (anchorError) return [anchorError, undefined]
  if (aliveStatuses.has(anchor.status) && isScheduleTimer(anchor.payload) && anchor.payload.at) return [undefined, [anchor]]
  const runs = [anchor]
  for (let index = 1; index < settled.length; index++) {
    const entry = settled[index]!
    if (entry.status === "rejected") throw entry.reason
    const [error, run] = entry.value
    if (error) return [error, undefined]
    if (run.status === "unknown" && runs[index - 1]!.status === "completed") {
      const [retryError, successor] = await client.get(ids[index]!)
      if (retryError) return [retryError, undefined]
      runs.push(successor)
    }
    else {
      runs.push(run)
    }
  }
  return [undefined, runs.filter(run => aliveStatuses.has(run.status))]
}

/** Starts the Schedule Definition `name`, which declares no `cron`, once at `at` or on each occurrence of `cron`. */
export async function startStartedSchedule(name: string, options: StartScheduleOptions): Promise<Result<StartedSchedule, StartedScheduleErrorCode>> {
  try {
    await waitForProcessScheduleRuntime()
  }
  catch (cause) {
    return [startedScheduleErrors.SCHEDULE_RUNTIME_INSTALL_FAILED({ cause }), undefined]
  }
  const [missing, runtime] = requireRuntime()
  if (missing) return [missing, undefined]
  if (!isString(name) || !Object.hasOwn(runtime.registry, name)) {
    return [startedScheduleErrors.SCHEDULE_NOT_STARTABLE({ name: String(name) }), undefined]
  }
  let definition: ScheduleDefinition | undefined
  try {
    definition = await loadStartableDefinition(runtime, name)
  }
  catch (cause) {
    return [startedScheduleErrors.SCHEDULE_DEFINITION_LOAD_FAILED({ cause, name }), undefined]
  }
  if (!definition) return [startedScheduleErrors.SCHEDULE_NOT_STARTABLE({ name }), undefined]
  const [payloadError] = isPlainObject(options) ? await checkSchedulePayload(name, definition, options.payload) : [undefined]
  if (payloadError) return [payloadError, undefined]
  const [error, schedule] = parseOptions(name, options)
  if (error) return [error, undefined]
  const [startError] = await fromWorkflow(client => client.start(toScheduleTimer(schedule), { id: schedule.id }))
  return startError ? [startError, undefined] : [undefined, schedule]
}

/** Reads one started Schedule. `name` limits it to one Definition. Without `name`, the tag in `id` gives the Definition. */
export async function getStartedSchedule(id: string, name?: string): Promise<Result<StartedSchedule, StartedScheduleErrorCode>> {
  const owner = isString(id) && startedScheduleIdTime(id) !== undefined ? nameOf(id, name) : undefined
  if (owner === undefined) return [startedScheduleErrors.SCHEDULE_NOT_FOUND({ id: String(id) }), undefined]
  const [error, runs] = await fromWorkflow(client => aliveRuns(client, id))
  if (error) return [error, undefined]
  const run = runs.find(entry => isScheduleTimer(entry.payload)) ?? runs[0]
  return run ? [undefined, toStartedSchedule(run, id, owner)] : [startedScheduleErrors.SCHEDULE_NOT_FOUND({ id }), undefined]
}

const defaultListLimit = 20
const maxListLimit = 100
const listGetBatchSize = 16

interface StartedScheduleCandidate {
  createdAt: number
  id: string
  instanceId: string
}

function compareCandidates(left: StartedScheduleCandidate, right: StartedScheduleCandidate): number {
  return left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

function cursorOf(schedule: StartedSchedule): string {
  return `${schedule.createdAt.getTime()}.${schedule.id}`
}

async function collectAliveCandidates(
  client: WorkflowClient,
  options: { after?: { id: string, time: number }, name?: string },
): Promise<Result<StartedScheduleCandidate[], string>> {
  const alive = new Map<string, StartedScheduleCandidate>()
  const statuses = await Promise.all(aliveStatusList.map(async (status): Promise<Result<void, string>> => {
    let cursor: string | undefined
    do {
      const [listError, page] = await client.list({ limit: 100, status, ...(cursor ? { cursor } : {}) })
      if (listError) return [listError, undefined]
      for (const item of page.items) {
        const id = startedScheduleIdOfInstance(item.id)
        const createdAt = startedScheduleIdTime(id)
        if (!aliveStatuses.has(item.status) || createdAt === undefined) continue
        if (options.name !== undefined && !isStartedScheduleIdOf(id, options.name)) continue
        if (options.after && !(createdAt > options.after.time || (createdAt === options.after.time && id > options.after.id))) continue
        if (!alive.has(id)) alive.set(id, { createdAt, id, instanceId: item.id })
      }
      cursor = page.cursor ?? undefined
    } while (cursor)
    return [undefined, undefined]
  }))
  for (const [listError] of statuses) {
    if (listError) return [listError, undefined]
  }
  return [undefined, [...alive.values()].sort(compareCandidates)]
}

async function materializeCandidates(
  client: WorkflowClient,
  candidates: readonly StartedScheduleCandidate[],
  name: string | undefined,
  maxItems?: number,
): Promise<Result<StartedSchedule[], string>> {
  const found: StartedSchedule[] = []
  let offset = 0
  while (offset < candidates.length && (maxItems === undefined || found.length < maxItems)) {
    const remaining = maxItems === undefined ? listGetBatchSize : maxItems - found.length
    const batch = candidates.slice(offset, offset + Math.min(listGetBatchSize, remaining))
    offset += batch.length
    const results = await Promise.all(batch.map(candidate => client.get(candidate.instanceId)))
    for (let index = 0; index < batch.length; index++) {
      const [getError, run] = results[index]!
      if (getError) return [getError, undefined]
      const candidate = batch[index]!
      const owner = nameOf(candidate.id, name)
      if (owner === undefined || !aliveStatuses.has(run.status)) continue
      const schedule = toStartedSchedule(run, candidate.id, owner)
      if (name !== undefined && schedule.name !== name) continue
      found.push(schedule)
    }
  }
  return [undefined, found]
}

/** Lists one page of started Schedules, oldest first, reading details only for the requested page. */
export async function listStartedSchedulesPage(
  options: PageOptions & { name?: string } = {},
): Promise<Result<Page<StartedSchedule>, StartedScheduleErrorCode>> {
  const { cursor, limit = defaultListLimit, name } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > maxListLimit) return invalid(`\`limit\` must be a whole number from 1 to ${maxListLimit}.`)
  let after: { id: string, time: number } | undefined
  if (cursor !== undefined) {
    const match = typeof cursor === "string" ? /^(\d+)\.(.+)$/.exec(cursor) : null
    if (!match) return invalid("`cursor` must be the `cursor` of the previous page.")
    after = { id: match[2]!, time: Number(match[1]) }
  }
  const [error, page] = await fromWorkflow<Page<StartedSchedule>>(async (client) => {
    const [listError, candidates] = await collectAliveCandidates(client, { after, name })
    if (listError) return [listError, undefined]
    const [getError, found] = await materializeCandidates(client, candidates, name, limit + 1)
    if (getError) return [getError, undefined]
    const hasMore = found.length > limit
    const items = hasMore ? found.slice(0, limit) : found
    const last = items.at(-1)
    return [undefined, { cursor: hasMore && last ? cursorOf(last) : null, items }]
  })
  return error ? [error, undefined] : [undefined, page]
}

/** Lists the started Schedules, oldest first. `name` keeps the Schedules of one Definition. */
export async function listStartedSchedules(options: { name?: string } = {}): Promise<Result<StartedSchedule[], StartedScheduleErrorCode>> {
  const [error, schedules] = await fromWorkflow<StartedSchedule[]>(async (client) => {
    const [listError, candidates] = await collectAliveCandidates(client, options)
    if (listError) return [listError, undefined]
    return await materializeCandidates(client, candidates, options.name)
  })
  return error ? [error, undefined] : [undefined, schedules]
}

/** Stops a started Schedule, so it does not run again. A run that already started finishes. */
export async function cancelStartedSchedule(id: string, name?: string): Promise<Result<StartedSchedule, StartedScheduleErrorCode>> {
  const [error, schedule] = await getStartedSchedule(id, name)
  if (error) return [error, undefined]
  const [cancelError] = await fromWorkflow<undefined>(async (client) => {
    const ids = instanceIds(id)
    const settled = await Promise.allSettled(ids.map(instanceId => client.cancel(instanceId)))
    let predecessorFound = false
    for (const [index, entry] of settled.entries()) {
      if (entry.status === "rejected") throw entry.reason
      let [failure, run] = entry.value
      if (predecessorFound && (failure?.code === "WORKFLOW_RUN_NOT_FOUND" || run?.status === "unknown")) {
        [failure, run] = await client.cancel(ids[index]!)
      }
      predecessorFound = !failure && run?.status !== "unknown"
      if (failure && failure.code !== "WORKFLOW_RUN_NOT_FOUND") return [failure, undefined]
    }
    return [undefined, undefined]
  })
  return cancelError ? [cancelError, undefined] : [undefined, schedule]
}
