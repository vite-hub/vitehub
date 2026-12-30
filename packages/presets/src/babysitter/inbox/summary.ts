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

export const workerBlockerKey = 'workerBlockedV1'
export function isWorkerBlocker(snapshot: Pick<GitHubInboxSummary, 'wait' | 'lastResult'>): boolean {
  if (snapshot.wait?.kind !== 'external' || snapshot.wait.wake || snapshot.wait.retryAt !== undefined) return false
  const text = `${snapshot.wait.reason}\n${snapshot.lastResult ?? ''}`
  return /MCP tool call requires approval|approval policy is never|read.only[^\n]{0,80}\.git|\.git[^\n]{0,80}read.only|writable (?:\.git|Git (?:metadata|checkout))|restore frozen-lockfile dependency installation|host must prepare (?:the )?exact.base merge|host must restore (?:the )?prepared merge metadata\/index|prepared merge metadata or index changed outside the host repair tools/i.test(text)
    || /commitRepair[^\n]{0,40}(?:rejects|rejected) dependency state[^\n]{0,80}(?:successful|refreshDependencies)/i.test(text)
    || /host commitRepair cannot stage restored [^\n]{0,100}(?:skip-worktree|outside sparse checkout)/i.test(text)
    || /commitRepair[^\n]{0,40}reports[^\n]{0,10}Dependency inputs changed or installation failed[^\n]{0,50}successful refreshDependencies/i.test(text)
    || /host (?:commitRepair|commit gate)[^\n]{0,80}rejects dependency state[^\n]{0,80}(?:successful|refreshDependencies)/i.test(text)
}

export const externalWaitFilter = `AND CASE
  WHEN NOT json_valid(summary) THEN 1
  WHEN json_type(summary, '$.wait') IS NOT 'object' THEN 1
  ELSE json_extract(summary, '$.wait.kind')='external'
    AND json_extract(summary, '$.wait.wake') IS NULL
    AND json_extract(summary, '$.wait.retryAt') IS NULL END`

export function workerBlockerFilter(meta: string): string {
  return `AND CASE
    WHEN NOT json_valid(summary) THEN 1
    ELSE json_extract(summary, '$.wait.kind') IS NOT 'checks'
      AND json_extract(summary, '$.wait.wake') IS NULL
      AND json_extract(summary, '$.wait.retryAt') IS NULL
      AND json_type(summary, '$.${workerBlockerKey}') IS NOT 'false' END
    AND NOT EXISTS (SELECT 1 FROM ${meta} m WHERE m.scope=p.scope AND m.key=? || p.repository || '#' || p.number
      AND p.head_sha IS NOT NULL AND m.value=json_object('revision', ?, 'head', p.head_sha))`
}
