import * as v from 'valibot'
import { parseDailyPassBudget, parseProgressBudget, parseReviewPushBudget } from './budgets.ts'
import type { GitHubInboxSummary } from './store.ts'
import { parseWait } from './wait-state.ts'

const summarySchema = v.object({
  repository: v.string(), number: v.number(), head: v.optional(v.string()), mergeReady: v.optional(v.boolean()), generation: v.number(), handled: v.number(),
  status: v.picklist(['ready', 'working', 'waiting', 'terminal']), reasons: v.array(v.string()), wait: v.optional(v.unknown()),
  dirty: v.boolean(), attempts: v.number(), nextAt: v.number(), lastResult: v.optional(v.string()), progressBudget: v.optional(v.unknown()), reviewPushBudget: v.optional(v.unknown()), dailyPassBudget: v.optional(v.unknown()),
  stackBlocked: v.optional(v.boolean()), stackParent: v.optional(v.object({ number: v.number(), state: v.string() })),
})
export function parseSummary(value: unknown): GitHubInboxSummary {
  const { wait, progressBudget, reviewPushBudget, dailyPassBudget, ...summary } = v.parse(summarySchema, value)
  const parsed: GitHubInboxSummary = summary
  if (wait !== undefined) parsed.wait = parseWait(wait)
  if (progressBudget !== undefined) parsed.progressBudget = parseProgressBudget(progressBudget)
  if (reviewPushBudget !== undefined) parsed.reviewPushBudget = parseReviewPushBudget(reviewPushBudget)
  if (dailyPassBudget !== undefined) parsed.dailyPassBudget = parseDailyPassBudget(dailyPassBudget)
  return parsed
}

export const ciRecoveryFilter = `AND generation<=handled AND CASE
  WHEN json_valid(summary) THEN json_type(summary, '$.failedChecks') IS NOT 'false'
  ELSE 1 END`

export const dueWaitFilter = `AND (generation>handled OR COALESCE(
  CASE WHEN json_valid(summary) THEN json_extract(summary, '$.waitUntil') END <= ?, 1))`

export const workerBlockerFilter = `AND CASE
  WHEN NOT json_valid(summary) THEN 1
  WHEN json_type(summary, '$.wait') IS NOT 'object' THEN 1
  ELSE json_extract(summary, '$.wait.kind')='external'
    AND json_extract(summary, '$.wait.wake') IS NULL
    AND json_extract(summary, '$.wait.retryAt') IS NULL END`
