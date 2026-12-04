import { invariant, invariantError } from '@vite-hub/internal/invariant'
import { parseProviderBudget, parseProgressBudget, parseReviewPushBudget, nextReviewPushBudget, parseDailyPassBudget, nextDailyPassBudget, validateBudgets, requireEvidence, progressCooldownMs, type InboxBudgets, type ProgressBudget, type ProgressGrant, type ProgressOutcome, type ProviderBudget, type ProviderAttempt, type ProviderAttemptOutcome, type ReviewPushBudget, type DailyPassBudget, nextMinorReviewRound, type AutomatedReviewClass } from './budgets.ts'

import { parseWait, type PullRequestWait } from './wait-state.ts'
import { createHash, randomUUID } from 'node:crypto'
import * as v from 'valibot'
import { isRuntimeNumber, isRuntimeString } from '../../internal/runtime-type.ts'
import { isRuntimeRecord } from '../../internal/runtime-type.ts'
import { createNodeSqliteInboxStorage, type PullRequestInboxExecutor, type PullRequestInboxRow, type PullRequestInboxStorage } from './storage.ts'
import type { AgentRunActivity } from '@vite-hub/agent'
import { isBabysitterCheckRun } from '../check-run.ts'
import { isStatusDeliveryCurrent, statusProjectionText, statusAcknowledgementSchema, statusDeliverySchema, statusOutboxPrefix, statusSentPrefix, statusWriterPrefix, statusTargetKey, workerBlockerPrefix, type StatusDelivery } from './status-delivery.ts'

import type { GitHubPullRequestFilter, GitHubPullRequestFilterContext } from '@vite-hub/agent/channels'
import { matchesBabysitterPullRequestFilter } from '../pull-request-filter.ts'
import { maintainerApproval, type HostHead } from '../approval.ts'
import { parsePullRequest, parseEvidence, parseThread, parseDelivery, type GitHubDelivery, type GitHubEvidence, type GitHubReviewThread, type GitHubPullRequestRecord } from './types.ts'
import { presetsErrorDiagnostics } from '../../error-diagnostics.ts'

export type Snapshot = {
  repository: string; number: number; pr: GitHubPullRequestRecord | null
  generation: number; handled: number; dirtyAt: number; nextAt: number; revision?: number
  status: 'ready' | 'working' | 'waiting' | 'terminal'
  wait?: PullRequestWait
  lease: string | null; leaseUntil: number; attempts: number
  progressBudget?: ProgressBudget
  /** Review-driven pushes on this PR. Set when `budgets.reviewPushes` is configured. */
  reviewPushBudget?: ReviewPushBudget
  /** Model passes in the last 24 hours. Set when `budgets.dailyPasses` is configured. */
  dailyPassBudget?: DailyPassBudget
  /** Generation of the last human comment or review. A wait rejected before it stays free. */
  humanFeedbackGeneration?: number
  metadataEdits?: Partial<Record<'title' | 'body', { generation: number; externalGeneration: number }>>
  recoveryHead?: string
  sourcePushHead?: string
  sourcePushHeads?: string[]
  sourcePushOverflow?: boolean
  prospectivePush?: { token: string; heads: string[] }
  /** Heads the host pushed whose new commits are all its own, oldest first. An approval carries over along them. */
  hostHeads?: HostHead[]
  /** Heads the host asked GitHub to update with the base. The host's own `synchronize` from one adds a `hostHeads` entry. */
  hostUpdates?: string[]
  threadReopens?: Record<string, number>
  /** Authenticated outcome replies, including IDs used by thread-only reads. */
  ownedReviewCommentIds?: string[]
  hydrated: boolean; refresh: boolean; feedbackRefresh: boolean
  comments: Record<string, GitHubEvidence>; reviews: Record<string, GitHubEvidence>
  reviewComments: Record<string, GitHubEvidence>; checks: Record<string, GitHubEvidence>; statuses: Record<string, GitHubEvidence>
  ciEvidence?: Record<string, unknown>[]
  threads: GitHubReviewThread[]; threadsHydrated?: boolean; reasons: string[]; lastResult?: string
}
export type SnapshotPatch = Partial<Pick<Snapshot, 'pr' | 'comments' | 'reviews' | 'reviewComments' | 'checks' | 'statuses' | 'threads' | 'hydrated' | 'refresh' | 'feedbackRefresh' | 'threadsHydrated' | 'ciEvidence'>>
export interface GitHubInboxDeliveryResult { accepted: true; duplicate?: boolean; queued: number[]; updated: number[]; ignored?: boolean; reason?: string }
export interface GitHubInboxSummary {
  repository: string; number: number; head?: string; generation: number; handled: number; status: Snapshot['status']; reasons: string[]
  /** Every current-head check finished without failing and nothing conflicts. Such PRs are claimed early. */
  mergeReady?: boolean
  wait?: PullRequestWait
  dirty: boolean; attempts: number; nextAt: number; lastResult?: string; progressBudget?: ProgressBudget
  state?: string; dirtyAt?: number
  reviewPushBudget?: ReviewPushBudget
  dailyPassBudget?: DailyPassBudget
  stackBlocked?: boolean; stackParent?: { number: number; state: string }
}
export type Claim = {
  token: string; generation: number; snapshot: Snapshot; runId?: string; startedAt?: number; activity?: AgentRunActivity
  /** The pass's class of the automated review of the claimed head. `finish()` records it with `budgets.minorReviewRounds`. */
  automatedReview?: AutomatedReviewClass
}
export type DirectMergeAttempt = { token: string; generation: number; revision: number; head: string; startedAt: number; asynchronous?: boolean; enqueued?: boolean; foldInto?: number }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const statusContentKey = (snapshot: Snapshot, head = snapshot.wait?.headSha ?? snapshot.pr?.head?.sha) =>
  digest([head, snapshot.generation, snapshot.status, snapshot.lastResult])
const stamp = (value: GitHubEvidence) => Date.parse(value.updated_at ?? value.updatedAt ?? value.submitted_at ?? value.completed_at ?? value.started_at ?? value.created_at ?? '') || 0
/** Normalize REST and discovery records once, before they enter the inbox. */
export const normalizePullRequest: typeof parsePullRequest = parsePullRequest

/** Evidence is feedback by default; callers suppress transport comments only after authenticating their author. */
export const isFeedback = (item: GitHubEvidence | undefined): boolean => Boolean(item)

function parseSnapshot(value: unknown): Snapshot {
  if (value === null || Object.prototype.toString.call(value) !== '[object Object]') throw invariantError('the inbox reads only snapshot rows that it wrote, so each row is a valid inbox snapshot')
  // SAFETY: JSON.parse returns an object here; validation below checks every owned field.
  const input = value as Record<string, unknown>
  // SAFETY: Number.isInteger above guarantees this unknown value is a finite integer for the range check.
  const number = input.number as number
  const required = ['repository', 'number', 'generation', 'handled', 'dirtyAt', 'nextAt', 'status', 'lease', 'leaseUntil', 'attempts', 'hydrated', 'refresh', 'feedbackRefresh', 'comments', 'reviews', 'reviewComments', 'checks', 'statuses', 'threads', 'reasons']
  if (Object.prototype.toString.call(input.repository) !== '[object String]' || !Number.isInteger(input.number) || number < 1 ||
    required.some(key => !(key in input)) || !['ready', 'working', 'waiting', 'terminal'].some(status => status === input.status) ||
    (input.lease !== null && Object.prototype.toString.call(input.lease) !== '[object String]') ||
    ![input.generation, input.handled, input.dirtyAt, input.nextAt, input.leaseUntil, input.attempts].every(n => Number.isFinite(n)) ||
    ![input.hydrated, input.refresh, input.feedbackRefresh].every(value => value === true || value === false) ||
    !Array.isArray(input.threads) || !Array.isArray(input.reasons) || input.reasons.some(reason => Object.prototype.toString.call(reason) !== '[object String]') ||
    ('revision' in input && !Number.isFinite(input.revision)) ||
    ('threadsHydrated' in input && input.threadsHydrated !== true && input.threadsHydrated !== false) ||
    ('lastResult' in input && Object.prototype.toString.call(input.lastResult) !== '[object String]')) {
    throw invariantError('the inbox reads only snapshot rows that it wrote, so each row is a valid inbox snapshot')
  }
  if (input.prospectivePush !== undefined) v.parse(v.object({ token: v.string(), heads: v.array(v.pipe(v.string(), v.regex(/^[a-f\d]{40}$/i))) }), input.prospectivePush)
  if (input.hostUpdates !== undefined) v.parse(v.array(v.pipe(v.string(), v.regex(/^[a-f\d]{40}$/i))), input.hostUpdates)
  if (input.hostHeads !== undefined) v.parse(v.array(v.object({ head: v.pipe(v.string(), v.regex(/^[a-f\d]{40}$/i)), parent: v.pipe(v.string(), v.regex(/^[a-f\d]{40}$/i)), repair: v.optional(v.literal(true)) })), input.hostHeads)
  if (input.threadReopens !== undefined) v.parse(v.record(v.string(), v.pipe(v.number(), v.integer(), v.minValue(0))), input.threadReopens)
  if (input.sourcePushHeads !== undefined) v.parse(v.array(v.string()), input.sourcePushHeads)
  if (input.sourcePushOverflow !== undefined) v.parse(v.boolean(), input.sourcePushOverflow)
  if (input.sourcePushHead !== undefined) v.parse(v.string(), input.sourcePushHead)
  if (input.recoveryHead !== undefined) v.parse(v.string(), input.recoveryHead)
  if (input.humanFeedbackGeneration !== undefined) v.parse(v.pipe(v.number(), v.integer(), v.minValue(0)), input.humanFeedbackGeneration)
  if (input.metadataEdits !== undefined) {
    const edit = v.optional(v.object({ generation: v.number(), externalGeneration: v.number() }))
    v.parse(v.object({ title: edit, body: edit }), input.metadataEdits)
  }
  if (input.ciEvidence !== undefined) v.parse(v.array(v.record(v.string(), v.unknown())), input.ciEvidence)
  if (input.ownedReviewCommentIds !== undefined) v.parse(v.array(v.string()), input.ownedReviewCommentIds)
  if (input.wait !== undefined) parseWait(input.wait)
  if (input.progressBudget !== undefined) parseProgressBudget(input.progressBudget)
  if (input.reviewPushBudget !== undefined) parseReviewPushBudget(input.reviewPushBudget)
  if (input.dailyPassBudget !== undefined) parseDailyPassBudget(input.dailyPassBudget)
  const parseMap = (map: unknown): Record<string, GitHubEvidence> => {
    if (!map || Object.prototype.toString.call(map) !== '[object Object]') throw invariantError('the inbox reads only snapshot rows that it wrote, so each row is a valid inbox snapshot')
    return Object.fromEntries(Object.entries(map).map(([key, evidence]) => [key, parseEvidence(evidence)]))
  }
  // SAFETY: All snapshot fields and nested values are validated immediately above.
  return { ...input, pr: input.pr === null ? null : parsePullRequest(input.pr), comments: parseMap(input.comments), reviews: parseMap(input.reviews),
    reviewComments: parseMap(input.reviewComments), checks: parseMap(input.checks), statuses: parseMap(input.statuses),
    threads: input.threads.map(parseThread) } as Snapshot
}

export interface PullRequestInboxOptions {
  /** A private `node:sqlite` file. Use `storage` instead to keep the inbox in the Agent State database. */
  path?: string
  /** SQL storage, for example `agentState.extension("babysitter")`. */
  storage?: PullRequestInboxStorage
  /** Separates inboxes that share one storage, for example one per Agent. */
  scope?: string
  /** The served repositories, or a function that returns the current lowercase list on each read. */
  repositories: readonly string[] | (() => readonly string[])
  filter?: GitHubPullRequestFilter
  /**
   * Also admit an open PR that `filter`'s author rules leave out while a reviewer with write access
   * approves its current head, or a head the host built on the approved one. Every other rule still applies.
   */
  admitApproved?: boolean
  /**
   * The time in Unix milliseconds, for tests. By default a shared `storage` inbox follows the clock of its database:
   * it reads that clock at most every 30 seconds and counts elapsed time from there, so servers with different host
   * clocks agree when a lease expires. A private `path` inbox has one host and uses `Date.now`.
   */
  clock?: () => number
  activityAuthors?: readonly string[]
  activityAppId?: number
  budgets?: InboxBudgets
  /** Labels that put a PR first in the claim order after main repairs. Matched case-insensitively. */
  priorityLabels?: readonly string[]
  /** Head branch prefix of PRs that repair the base branch. They are claimed first and never exhaust `budgets.noProgress`. */
  mainRepairBranchPrefix?: string
  /** Claim a PR whose base is another open PR's branch. By default it waits until its parent merges. */
  claimStackChildren?: boolean
  /**
   * Called once per process for each stored PR row that fails validation. The inbox skips such a row
   * in claims, summaries and wait evaluation, so one bad row cannot stop the queue or its health.
   */
  invalidRow?: (row: InvalidInboxRow) => void
}

export interface InvalidInboxRow { repository: string; number: number; error: unknown }

const conflicted = (pr: GitHubPullRequestRecord | null | undefined): boolean => pr?.mergeable === false || pr?.mergeable_state === 'dirty'

export function pullRequestFilterContext(repository: string, pr: GitHubPullRequestRecord | null): GitHubPullRequestFilterContext {
  const headRepository = pr?.head?.repo?.full_name
  return { repository, author: pr?.user?.login, authorAssociation: pr?.author_association,
    labels: pr?.labels?.map(label => typeof label === 'string' ? label : label.name),
    draft: pr?.draft, fork: headRepository ? headRepository.toLowerCase() !== repository.toLowerCase() : undefined,
    base: pr?.base?.ref, head: pr?.head?.ref, title: pr?.title }
}

const stringValue = (value: unknown): string => isRuntimeString(value) ? value : String(value)
const databaseNow = "CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)"
const clockSampleIntervalMs = 30_000
const ciEvidencePrefix = 'ci-evidence:v1:'
const ciEvidenceAtPrefix = 'ci-evidence-at:v1:'
const legacyRecordSchema = v.record(v.string(), v.unknown())
const legacyWaitSchema = v.object({ headSha: v.pipe(v.string(), v.minLength(1)), contextKey: v.pipe(v.string(), v.minLength(1)) })
const summarySchema = v.object({
  repository: v.string(), number: v.number(), head: v.optional(v.string()), mergeReady: v.optional(v.boolean()), generation: v.number(), handled: v.number(),
  status: v.picklist(['ready', 'working', 'waiting', 'terminal']), reasons: v.array(v.string()), wait: v.optional(v.unknown()),
  dirty: v.boolean(), attempts: v.number(), nextAt: v.number(), lastResult: v.optional(v.string()), progressBudget: v.optional(v.unknown()), reviewPushBudget: v.optional(v.unknown()), dailyPassBudget: v.optional(v.unknown()),
  stackBlocked: v.optional(v.boolean()), stackParent: v.optional(v.object({ number: v.number(), state: v.string() })),
})
function parseSummary(value: unknown): GitHubInboxSummary {
  const { wait, progressBudget, reviewPushBudget, dailyPassBudget, ...summary } = v.parse(summarySchema, value)
  const parsed: GitHubInboxSummary = summary
  if (wait !== undefined) parsed.wait = parseWait(wait)
  if (progressBudget !== undefined) parsed.progressBudget = parseProgressBudget(progressBudget)
  if (reviewPushBudget !== undefined) parsed.reviewPushBudget = parseReviewPushBudget(reviewPushBudget)
  if (dailyPassBudget !== undefined) parsed.dailyPassBudget = parseDailyPassBudget(dailyPassBudget)
  return parsed
}

/**
 * Converts a snapshot from an older inbox file. Older hosts used an `attention` status and a
 * `waitForChecks` record; both map to the current states. Invalid records are skipped.
 */
function legacySnapshot(raw: unknown): Snapshot | undefined {
  const record = v.safeParse(legacyRecordSchema, raw)
  if (!record.success) return undefined
  const value = { ...record.output }
  const legacyWait = v.safeParse(legacyWaitSchema, value.waitForChecks)
  if (!value.wait && legacyWait.success) {
    value.wait = { headSha: legacyWait.output.headSha, reason: 'checks', evidenceKey: legacyWait.output.contextKey }
  }
  if (value.status === 'attention' || value.status === 'working') value.status = value.wait ? 'waiting' : 'ready'
  value.lease = null
  value.leaseUntil = 0
  if (isRuntimeString(value.repository)) value.repository = value.repository.toLowerCase()
  try { return parseSnapshot(value) }
  catch { return undefined }
}

const passing = new Set(['success', 'neutral', 'skipped'])

/**
 * Every current-head check and status finished without failing, and nothing conflicts. Such a PR is
 * one host merge check away from merging; without a stored review it used to wait behind every older
 * PR that needed a model pass.
 */
export function looksMergeReady(s: Snapshot): boolean {
  const pr = s.pr
  const head = pr?.head?.sha
  if (!pr || !head || pr.draft || String(pr.state).toLowerCase() !== 'open' || conflicted(pr)) return false
  const latest = new Map<string, { id: number; status: string; conclusion: string }>()
  const keep = (key: string, id: unknown, status: unknown, conclusion: unknown) => {
    const numeric = Number(id ?? 0)
    const previous = latest.get(key)
    if (!previous || numeric >= previous.id) latest.set(key, { id: numeric, status: String(status), conclusion: String(conclusion).toLowerCase() })
  }
  for (const check of Object.values(s.checks)) {
    if (check.deleted || check.head_sha !== head || isBabysitterCheckRun(check)) continue
    keep(`check\0${String(check.name)}\0${String(check.app?.id ?? '')}`, check.id, check.status, check.conclusion)
  }
  for (const status of Object.values(s.statuses)) {
    if (status.deleted || status.sha !== head) continue
    keep(`status\0${String(status.context)}`, status.id, 'completed', status.state)
  }
  const signals = [...latest.values()]
  return signals.length > 0 && signals.every(signal => signal.status === 'completed' && passing.has(signal.conclusion))
}

/** Wait reasons of PRs that a Babysitter budget parked. Their `lastResult` says how to resume them. */
export const budgetWaitReasons: ReadonlySet<string> = new Set(['review-push-budget', 'daily-pass-budget', 'daily-push-budget'])

/** PRs that a budget parked, with the recorded reason and, for a timed budget, when they resume. */
export function budgetParks(queue: readonly GitHubInboxSummary[]): Array<{ repository: string; number: number; budget: string; reason: string; resumeAt?: string }> {
  return queue.flatMap(item => item.status === 'waiting' && item.wait && budgetWaitReasons.has(item.wait.reason)
    ? [{ repository: item.repository, number: item.number, budget: item.wait.reason, reason: item.lastResult ?? '',
        ...item.wait.retryAt === undefined ? {} : { resumeAt: new Date(item.wait.retryAt).toISOString() } }]
    : [])
}

function summaryOf(s: Snapshot): GitHubInboxSummary {
  return { repository: s.repository, number: s.number, head: s.pr?.head?.sha, mergeReady: looksMergeReady(s),
    generation: s.generation, handled: s.handled, status: s.status, reasons: s.reasons,
    wait: s.wait, dirty: s.generation > s.handled, attempts: s.attempts, nextAt: s.nextAt, lastResult: s.lastResult, progressBudget: s.progressBudget,
    ...(s.reviewPushBudget ? { reviewPushBudget: s.reviewPushBudget } : {}),
    ...(s.dailyPassBudget ? { dailyPassBudget: s.dailyPassBudget } : {}) }
}

/**
 * Durable PR inbox. Every method reads and writes storage, so all of them are asynchronous.
 * Snapshot JSON stays the source of truth. Claim, recovery, head matching, and summaries use
 * indexed columns derived from it on every write, so they do not parse every snapshot.
 */
export class PullRequestInbox {
  private storage: PullRequestInboxStorage
  private ownsStorage: boolean
  private scope: string
  private ready?: Promise<void>
  private tables: { pullRequests: string; deliveries: string; meta: string; schemaVersion: string }
  private repositoryList: () => readonly string[]
  private clock: () => number
  private usesDatabaseClock: boolean
  private clockSample?: { time: number; sampledAt: number }
  private filter?: GitHubPullRequestFilter
  /** Whether a maintainer's approval admits an author the filter leaves out. */
  readonly admitApproved: boolean
  private activityAuthors: Set<string>
  private activityAppId?: number
  private budgets: InboxBudgets
  private priorityLabels: string[]
  private mainRepairBranchPrefix?: string
  private claimStackChildren: boolean
  private invalidRow?: (row: InvalidInboxRow) => void
  private reportedRows = new Set<string>()
  constructor({ path, storage, scope = '', repositories, filter, admitApproved = false, clock, budgets = {}, activityAuthors = [], activityAppId, priorityLabels = [], mainRepairBranchPrefix, claimStackChildren = false, invalidRow }: PullRequestInboxOptions) {
    validateBudgets(budgets)
    if ((path === undefined) === (storage === undefined)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_INBOX_STORAGE_MISSING()
    if (storage?.dialect === 'postgresql') throw presetsErrorDiagnostics.PRESETS_BABYSITTER_INBOX_STORAGE_NOT_SQLITE()
    this.budgets = { ...budgets }
    this.priorityLabels = [...new Set(priorityLabels.map(label => label.trim().toLowerCase()).filter(Boolean))]
    this.mainRepairBranchPrefix = mainRepairBranchPrefix || undefined
    this.claimStackChildren = claimStackChildren
    this.invalidRow = invalidRow
    if (typeof repositories === 'function') this.repositoryList = repositories
    else {
      const fixed = repositories.map(repository => repository.toLowerCase())
      this.repositoryList = () => fixed
    }
    this.usesDatabaseClock = clock === undefined && storage !== undefined
    this.clock = clock ?? (!this.usesDatabaseClock ? () => Date.now() : () => {
      const sample = this.clockSample
      return sample ? sample.time + Math.floor(performance.now() - sample.sampledAt) : Date.now()
    })
    this.filter = filter
    this.admitApproved = admitApproved
    this.activityAuthors = new Set(activityAuthors.map(author => author.trim().toLowerCase()))
    this.activityAppId = activityAppId === undefined ? undefined : v.parse(v.pipe(v.number(), v.integer(), v.minValue(1)), activityAppId)
    this.storage = storage ?? createNodeSqliteInboxStorage(path!)
    this.ownsStorage = !storage
    this.scope = scope
    const prefix = this.storage.tablePrefix
    this.tables = { pullRequests: `${prefix}pull_requests`, deliveries: `${prefix}deliveries`, meta: `${prefix}meta`, schemaVersion: `${prefix}schema_version` }
  }
  async close(): Promise<void> { if (this.ownsStorage) await this.storage.close?.() }
  private async init(): Promise<void> {
    this.ready ??= this.storage.transaction(async tx => {
      const t = this.tables
      await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.schemaVersion} (version INTEGER PRIMARY KEY)`)
      const [row] = await tx.execute(`SELECT COALESCE(MAX(version), 0) AS version FROM ${t.schemaVersion}`)
      const version = Number(row?.version ?? 0)
      if (version >= 2) return
      // The JSON columns come last: SQLite walks a row's overflow chain to reach any column stored
      // after a large value, so filters on status, lease or head would read the whole snapshot.
      const columns = `scope TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, status TEXT NOT NULL,
        generation INTEGER NOT NULL, handled INTEGER NOT NULL, dirty_at INTEGER NOT NULL, next_at INTEGER NOT NULL, lease TEXT,
        lease_until INTEGER NOT NULL, waiting INTEGER NOT NULL, progress_blocked INTEGER NOT NULL, state TEXT, head_sha TEXT,
        head_ref TEXT, base_ref TEXT, wait_head TEXT, lease_heads TEXT, summary TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY(scope, repository, number)`
      if (version === 1) {
        await tx.execute(`DROP TABLE IF EXISTS ${t.pullRequests}_v2`)
        await tx.execute(`CREATE TABLE ${t.pullRequests}_v2 (${columns})`)
        await tx.execute(`INSERT INTO ${t.pullRequests}_v2 (scope, repository, number, status, generation, handled, dirty_at, next_at, lease,
          lease_until, waiting, progress_blocked, state, head_sha, head_ref, base_ref, wait_head, lease_heads, summary, value)
          SELECT p.scope, p.repository, p.number, p.status, p.generation, p.handled, p.dirty_at, p.next_at, p.lease, p.lease_until, p.waiting,
            p.progress_blocked, p.state, p.head_sha, p.head_ref, p.base_ref, json_extract(p.doc, '$.wait.headSha'),
            CASE WHEN p.lease IS NULL THEN NULL ELSE (SELECT json_group_array(h.head) FROM (
              SELECT value AS head FROM json_each(p.doc, '$.sourcePushHeads')
              UNION SELECT value FROM json_each(p.doc, '$.prospectivePush.heads') WHERE json_extract(p.doc, '$.prospectivePush.token')=p.lease) h) END,
            p.summary, p.value
          FROM (SELECT *, CASE WHEN json_valid(value) THEN value ELSE '{}' END AS doc FROM ${t.pullRequests}) p`)
        await tx.execute(`DROP TABLE ${t.pullRequests}`)
        await tx.execute(`ALTER TABLE ${t.pullRequests}_v2 RENAME TO ${t.pullRequests}`)
      }
      else await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.pullRequests} (${columns})`)
      await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_head ON ${t.pullRequests}(scope, repository, state, head_sha)`)
      await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_refs ON ${t.pullRequests}(scope, repository, state, head_ref, base_ref)`)
      await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_queue ON ${t.pullRequests}(scope, status, dirty_at)`)
      if (version === 0) {
        await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.deliveries} (scope TEXT NOT NULL, id TEXT NOT NULL, event TEXT, received INTEGER NOT NULL,
        payload TEXT, result TEXT, PRIMARY KEY(scope, id))`)
        await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.deliveries}_received ON ${t.deliveries}(scope, received)`)
        await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.meta} (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY(scope, key))`)
      }
      await tx.execute(`INSERT INTO ${t.schemaVersion} (version) VALUES (2)`)
    }).catch((error: unknown) => {
      this.ready = undefined
      throw error
    })
    await this.ready
  }
  /** The current time on the inbox clock. Compare lease ends from the inbox with it, not with `Date.now()`. */
  now(): number {
    return this.clock()
  }
  private async syncClock(tx: PullRequestInboxExecutor): Promise<void> {
    if (!this.usesDatabaseClock || (this.clockSample && performance.now() - this.clockSample.sampledAt < clockSampleIntervalMs)) return
    const [row] = await tx.execute(`SELECT ${databaseNow} AS now`)
    const now = Number(row?.now)
    if (!Number.isFinite(now)) return
    this.clockSample = { time: now, sampledAt: performance.now() }
  }
  private async transaction<T>(run: (tx: PullRequestInboxExecutor) => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.init()
    return await this.storage.transaction(async tx => {
      signal?.throwIfAborted()
      await this.syncClock(tx)
      const result = await run(tx)
      signal?.throwIfAborted()
      return result
    })
  }
  private async read(statement: string, args: unknown[] = []): Promise<PullRequestInboxRow[]> {
    await this.init()
    await this.syncClock(this.storage)
    return await this.storage.execute(statement, args)
  }
  /** Parses one stored row. An invalid row is reported once and skipped by queue-wide reads. */
  private parseRow<T>(row: PullRequestInboxRow, parse: (value: unknown) => T, column = 'value'): T | undefined {
    try {
      return parse(JSON.parse(stringValue(row[column])))
    } catch (error) {
      this.reportInvalidRow(stringValue(row.repository ?? ''), Number(row.number ?? 0), error)
      return undefined
    }
  }
  private reportInvalidRow(repository: string, number: number, error: unknown): void {
    const key = `${repository}#${number}:${error instanceof Error ? error.message : String(error)}`
    if (this.reportedRows.has(key)) return
    this.reportedRows.add(key)
    try { this.invalidRow?.({ repository, number, error }) } catch {}
  }
  private get repositories(): readonly string[] {
    return this.repositoryList()
  }
  private repositoryFilter(column = 'repository'): { sql: string; args: string[] } {
    const repositories = [...this.repositories]
    return { sql: `${column} IN (${repositories.map(() => '?').join(',')})`, args: repositories }
  }
  private ownsComment(comment: GitHubEvidence | undefined): boolean {
    return this.activityAppId !== undefined
      ? comment?.performed_via_github_app?.id === this.activityAppId
      : this.activityAuthors.has(String(comment?.user?.login ?? comment?.author?.login ?? '').trim().toLowerCase())
  }
  private isActivityComment(comment: GitHubEvidence | undefined): boolean {
    return this.ownsComment(comment) && String(comment?.body ?? '').startsWith('<!-- vitehub-agent-activity:')
  }
  private isOutcomeComment(comment: GitHubEvidence | undefined): boolean {
    return this.ownsComment(comment) && /^(?:<!-- vitehub-babysitter-repair:[^\n]* -->\r?\n)?<!-- vitehub-babysitter-outcome:(?:fixed|disproved|declined|pre-existing|duplicate) -->/.test(String(comment?.body ?? ''))
  }
  private cleanReviewComments(snapshot: Snapshot): void {
    const owned = new Set(snapshot.ownedReviewCommentIds)
    const comments = [...Object.values(snapshot.reviewComments), ...snapshot.threads.flatMap(thread => Array.isArray(thread.comments) ? thread.comments : thread.comments?.nodes ?? [])]
    for (const comment of comments) {
      if (this.isOutcomeComment(comment)) {
        for (const id of [comment.id, comment.node_id, comment.databaseId]) if (id !== undefined && id !== null) owned.add(String(id))
      }
    }
    const keep = (comment: GitHubEvidence) => !this.isOutcomeComment(comment) && ![comment.id, comment.node_id, comment.databaseId].some(id => id !== undefined && id !== null && owned.has(String(id)))
    snapshot.reviewComments = Object.fromEntries(Object.entries(snapshot.reviewComments).filter(([, comment]) => keep(comment)))
    snapshot.threads = snapshot.threads.map(thread => ({ ...thread, ...(thread.comments === undefined ? {} : {
      comments: Array.isArray(thread.comments) ? thread.comments.filter(keep) : { ...thread.comments, nodes: thread.comments.nodes.filter(keep) },
    }) }))
    if (owned.size) snapshot.ownedReviewCommentIds = [...owned]
  }
  private cleanSnapshot(snapshot: Snapshot): Snapshot {
    snapshot.comments = Object.fromEntries(Object.entries(snapshot.comments).filter(([, comment]) => !this.isActivityComment(comment)))
    this.cleanReviewComments(snapshot)
    return snapshot
  }
  private async getIn(tx: PullRequestInboxExecutor, repository: string, number: number): Promise<Snapshot | undefined> {
    const [row] = await tx.execute(`SELECT value FROM ${this.tables.pullRequests} WHERE scope=? AND repository=? AND number=?`, [this.scope, repository, number])
    // SAFETY: the value column stores snapshot JSON; parseSnapshot validates the decoded boundary.
    return row ? this.cleanSnapshot(parseSnapshot(JSON.parse(stringValue(row.value)))) : undefined
  }
  /** A snapshot for a queue-wide scan. An invalid row is reported and skipped. */
  private async getRowIn(tx: PullRequestInboxExecutor, row: PullRequestInboxRow): Promise<Snapshot | undefined> {
    const repository = stringValue(row.repository), number = Number(row.number)
    try { return await this.getIn(tx, repository, number) }
    catch (error) { this.reportInvalidRow(repository, number, error); return undefined }
  }
  async get(repository: string, number: number): Promise<Snapshot | undefined> {
    await this.init()
    return await this.getIn({ execute: (statement, args) => this.storage.execute(statement, args) }, repository, number)
  }
  async all(): Promise<Snapshot[]> {
    if (!this.repositories.length) return []
    const repositories = this.repositoryFilter()
    const rows = await this.read(`SELECT repository, number, value FROM ${this.tables.pullRequests} WHERE scope=? AND ${repositories.sql} ORDER BY repository, number`, [this.scope, ...repositories.args])
    return rows.flatMap(row => this.parseRow(row, value => this.cleanSnapshot(parseSnapshot(value))) ?? [])
  }
  private compactTerminal(s: Snapshot): void {
    if (s.status !== 'terminal') return
    // Closed or filtered PRs can be reopened from a webhook or the open-PR
    // sweep. Keep their identity and durable result, but discard historical
    // feedback and CI payloads so terminal history cannot starve the scheduler.
    s.comments = {}
    s.reviews = {}
    s.reviewComments = {}
    s.checks = {}
    s.statuses = {}
    s.threads = []
    delete s.ownedReviewCommentIds
    delete s.ciEvidence
    s.hydrated = false
    s.refresh = true
    s.feedbackRefresh = true
  }
  private async put(tx: PullRequestInboxExecutor, s: Snapshot): Promise<void> {
    this.cleanSnapshot(s)
    let reopened = false
    let resumed = false
    let wasWorking = false
    let readySuperseded = false
    if (this.activityAuthors.size && (s.status === 'ready' || s.status === 'terminal')) {
      const [previous] = await tx.execute(`SELECT status, generation FROM ${this.tables.pullRequests} WHERE scope=? AND repository=? AND number=?`, [this.scope, s.repository, s.number])
      reopened = s.status === 'ready' && previous?.status === 'terminal'
      resumed = s.status === 'ready' && previous?.status === 'waiting'
      wasWorking = previous?.status === 'working'
      readySuperseded = s.status === 'ready' && (wasWorking || previous?.status === 'ready' && s.generation > Number(previous.generation))
    }
    if (!s.lease) delete s.prospectivePush
    this.compactTerminal(s)
    const head = s.pr?.head?.sha
    const leaseHeads = s.lease ? [...new Set([...s.sourcePushHeads ?? [], ...s.prospectivePush?.token === s.lease ? s.prospectivePush.heads : []])] : undefined
    await tx.execute(`INSERT OR REPLACE INTO ${this.tables.pullRequests} (scope, repository, number, value, summary, status, generation, handled,
      dirty_at, next_at, lease, lease_until, waiting, progress_blocked, state, head_sha, head_ref, base_ref, wait_head, lease_heads)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
      this.scope, s.repository, s.number, JSON.stringify(s), JSON.stringify(summaryOf(s)), s.status, s.generation, s.handled,
      s.dirtyAt, s.nextAt, s.lease, s.leaseUntil, s.wait ? 1 : 0, s.progressBudget?.exhausted && s.progressBudget.head === head ? 1 : 0,
      s.pr?.state === undefined ? null : String(s.pr.state).toLowerCase(), head ?? null, s.pr?.head?.ref ?? null, s.pr?.base?.ref ?? null,
      s.wait?.headSha ?? null, leaseHeads ? JSON.stringify(leaseHeads) : null,
    ])
    if (s.pr?.state === 'closed') await this.retireFoldIn(tx, s.repository, s.number)
    if (this.activityAuthors.size && (s.status === 'terminal' || reopened || resumed || readySuperseded)) {
      const target = statusTargetKey(s)
      const pending = v.safeParse(statusDeliverySchema, await this.metaIn(tx, `${statusOutboxPrefix}${target}`))
      const sent = v.safeParse(statusAcknowledgementSchema, await this.metaIn(tx, `${statusSentPrefix}${target}`))
      if (reopened || resumed || wasWorking || readySuperseded && (pending.success || sent.success) || (pending.success ? !isStatusDeliveryCurrent(pending.output, s) : sent.success && sent.output.status !== 'completed')) {
        await this.enqueueStatusProjectionIn(tx, s)
      }
    }
  }
  private empty(repository: string, number: number): Snapshot {
    return { repository, number, pr: null, generation: 0, handled: 0, dirtyAt: this.clock(), nextAt: 0,
      status: 'ready', lease: null, leaseUntil: 0, attempts: 0, hydrated: false, refresh: true, feedbackRefresh: true,
      comments: {}, reviews: {}, reviewComments: {}, checks: {}, statuses: {}, threads: [], reasons: [] }
  }
  private async metaIn(tx: PullRequestInboxExecutor, key: string): Promise<unknown> {
    const [row] = await tx.execute(`SELECT value FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, key])
    // Metadata remains intentionally untyped JSON; callers validate their own keys.
    return row ? JSON.parse(stringValue(row.value)) : undefined
  }
  private async setMetaIn(tx: PullRequestInboxExecutor, key: string, value: unknown): Promise<void> {
    await tx.execute(`INSERT OR REPLACE INTO ${this.tables.meta} (scope, key, value) VALUES (?,?,?)`, [this.scope, key, JSON.stringify(value)])
    // CI evidence holds full job logs. A small row keeps its fetch time so pruning never reads the logs.
    if (key.startsWith(ciEvidencePrefix) && isRuntimeRecord(value) && isRuntimeNumber(value.fetchedAt))
      await tx.execute(`INSERT OR REPLACE INTO ${this.tables.meta} (scope, key, value) VALUES (?,?,?)`, [this.scope, ciEvidenceAtPrefix + key.slice(ciEvidencePrefix.length), JSON.stringify(value.fetchedAt)])
  }
  async meta(key: string): Promise<unknown> {
    await this.init()
    return await this.metaIn({ execute: (statement, args) => this.storage.execute(statement, args) }, key)
  }
  /** A numeric metadata value, such as a timestamp; anything else reads as undefined. */
  async metaNumber(key: string): Promise<number | undefined> {
    const value = await this.meta(key)
    return isRuntimeNumber(value) ? value : undefined
  }
  /** Metadata entries whose keys start with `prefix`. */
  async metaEntries(prefix: string): Promise<Array<[string, unknown]>> {
    const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
    const rows = await this.read(`SELECT key, value FROM ${this.tables.meta} WHERE scope=? AND key>=? AND key<? AND substr(key, 1, ?)=? ORDER BY key`, [this.scope, prefix, end, prefix.length, prefix])
    return rows.map(row => [stringValue(row.key), JSON.parse(stringValue(row.value))])
  }
  async deleteMeta(key: string, signal?: AbortSignal): Promise<void> {
    await this.transaction(async tx => { await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, key]) }, signal)
  }
  async setMeta(key: string, value: unknown, signal?: AbortSignal): Promise<void> { await this.transaction(tx => this.setMetaIn(tx, key, value), signal) }
  private async enqueueStatusResult(tx: PullRequestInboxExecutor, snapshot: Snapshot, claim?: Claim, resultHead?: string): Promise<void> {
    if (!this.activityAuthors.size || !snapshot.lastResult?.trim()) return
    const head = resultHead ?? snapshot.pr?.head?.sha
    if (!head || claim && !resultHead && claim.snapshot.pr?.head?.sha !== head) return
    const key = statusTargetKey(snapshot)
    const contentKey = statusContentKey(snapshot, head)
    const statusRunId = `saved:${key}:${contentKey}`
    const sent = v.safeParse(statusAcknowledgementSchema, await this.metaIn(tx, `${statusSentPrefix}${key}`))
    const pending = await this.metaIn(tx, `${statusOutboxPrefix}${key}`)
    if (sent.success && sent.output.contentKey === contentKey
      && (sent.output.runId === statusRunId || sent.output.runId.startsWith(`${statusRunId}:`))
      || isRuntimeRecord(pending) && pending.contentKey === contentKey) return
    const now = this.clock()
    const delivery: StatusDelivery = {
      version: randomUUID(), contentKey, repository: snapshot.repository, number: snapshot.number,
      head, generation: snapshot.generation, text: snapshot.lastResult, attempts: 0, nextAt: now,
      activity: {
        runId: statusRunId,
        status: snapshot.status === 'waiting' ? 'waiting' : snapshot.status === 'ready' ? 'failed' : 'completed',
        updatedAt: new Date(now).toISOString(), links: [...claim?.activity?.links ?? []], tasks: [], summary: snapshot.lastResult,
      },
    }
    const previous = v.safeParse(statusDeliverySchema, pending)
    if (previous.success && previous.output.lease && (previous.output.leaseUntil ?? 0) > now) {
      delivery.lease = previous.output.lease
      delivery.leaseUntil = previous.output.leaseUntil
    }
    if (head !== snapshot.pr?.head?.sha) delivery.precedingHead = snapshot.pr?.head?.sha
    if (claim?.startedAt !== undefined) delivery.activity.startedAt = new Date(claim.startedAt).toISOString()
    await this.setMetaIn(tx, `${statusOutboxPrefix}${key}`, delivery)
  }
  private async statusWritersIn(tx: PullRequestInboxExecutor, target: string): Promise<Array<{ lease: string; expiresAt: number }>> {
    const parsed = v.safeParse(v.array(v.union([v.string(), v.object({ lease: v.string(), expiresAt: v.number() })])), await this.metaIn(tx, `${statusWriterPrefix}${target}`))
    const now = this.clock()
    if (!parsed.success) return []
    const writers = parsed.output.map(value => v.is(v.string(), value) ? { lease: value, expiresAt: now + 900_000 } : value)
      .filter(value => Number.isFinite(value.expiresAt) && value.expiresAt > now)
    // A crashed process cannot settle its marker. Bound correction replay,
    // and persist a legacy marker's first deadline instead of extending it on reads.
    if (writers.length !== parsed.output.length || parsed.output.some(value => v.is(v.string(), value))) {
      if (writers.length) await this.setMetaIn(tx, `${statusWriterPrefix}${target}`, writers)
      else await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, `${statusWriterPrefix}${target}`])
    }
    return writers
  }
  private async settleStatusWriterIn(tx: PullRequestInboxExecutor, observed: StatusDelivery): Promise<Array<{ lease: string; expiresAt: number }>> {
    const target = statusTargetKey(observed)
    const remaining = (await this.statusWritersIn(tx, target)).filter(writer => writer.lease !== observed.lease)
    if (remaining.length) await this.setMetaIn(tx, `${statusWriterPrefix}${target}`, remaining)
    else await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, `${statusWriterPrefix}${target}`])
    return remaining
  }
  private async enqueueStatusProjectionIn(tx: PullRequestInboxExecutor, current: Snapshot): Promise<void> {
    const target = statusTargetKey(current)
    const key = `${statusOutboxPrefix}${target}`
    const surviving = v.safeParse(statusDeliverySchema, await this.metaIn(tx, key))
    const now = this.clock()
    const version = randomUUID()
    const text = statusProjectionText(current)
    const head = current.pr?.head?.sha
    if (!head) return
    const contentKey = digest(['projection', head, current.generation, text])
    const delivery: StatusDelivery = {
      version, contentKey, repository: current.repository, number: current.number,
      head, generation: current.generation, projection: true,
      workerLease: current.status === 'working' ? current.lease ?? undefined : undefined,
      text, attempts: 0, nextAt: now,
      activity: { runId: `saved:${target}:${contentKey}:${version}`,
        status: current.status === 'terminal' ? 'completed' : current.status === 'working' && current.lease ? 'running' : 'queued',
        updatedAt: new Date(now).toISOString(), links: [], tasks: [], summary: text },
    }
    if (surviving.success && surviving.output.lease && (surviving.output.leaseUntil ?? 0) > now) {
      delivery.lease = surviving.output.lease
      delivery.leaseUntil = surviving.output.leaseUntil
    }
    await this.setMetaIn(tx, key, delivery)
  }
  /** A bounded batch of due deliveries. Invalid metadata never reaches the publisher. */
  async pendingStatusDeliveries(limit = 5): Promise<StatusDelivery[]> {
    invariant(Number.isInteger(limit) && limit >= 1, 'the status recovery passes a fixed positive integer delivery limit')
    const now = this.clock()
    return (await this.metaEntries(statusOutboxPrefix)).flatMap(([, value]) => {
      const parsed = v.safeParse(statusDeliverySchema, value)
      return parsed.success && parsed.output.nextAt <= now && (parsed.output.leaseUntil ?? 0) <= now && this.repositories.includes(parsed.output.repository) ? [parsed.output] : []
    }).sort((a, b) => a.nextAt - b.nextAt).slice(0, limit)
  }
  /** Claim due, eligible deliveries atomically across hosts. Deferred heads yield the batch. */
  async claimStatusDeliveries(limit = 5, leaseMs = 300_000): Promise<StatusDelivery[]> {
    invariant(Number.isInteger(limit) && limit >= 1 && Number.isFinite(leaseMs) && leaseMs > 0, 'the status recovery passes a fixed positive delivery limit and lease')
    return await this.transaction(async tx => {
      const now = this.clock()
      const rows = await tx.execute(`SELECT value FROM ${this.tables.meta} WHERE scope=? AND substr(key, 1, ?)=?`, [this.scope, statusOutboxPrefix.length, statusOutboxPrefix])
      const candidates = rows.flatMap(row => {
        const parsed = v.safeParse(statusDeliverySchema, JSON.parse(stringValue(row.value)))
        return parsed.success && parsed.output.nextAt <= now && (parsed.output.leaseUntil ?? 0) <= now && this.repositories.includes(parsed.output.repository) ? [parsed.output] : []
      }).sort((a, b) => a.nextAt - b.nextAt || a.repository.localeCompare(b.repository) || a.number - b.number)
      const claimed: StatusDelivery[] = []
      for (const pending of candidates) {
        const snapshot = await this.getIn(tx, pending.repository, pending.number)
        if (pending.projection && snapshot?.lease && snapshot.status !== 'terminal' && pending.workerLease !== snapshot.lease) {
          await this.enqueueStatusProjectionIn(tx, snapshot)
          continue
        }
        if (snapshot?.generation === pending.generation && pending.precedingHead && snapshot.pr?.head?.sha === pending.precedingHead && snapshot.wait?.headSha === pending.head && snapshot.pr.state === 'open') continue
        // Upgrade saved entries from releases that reused the invocation run ID.
        const statusRunId = `saved:${statusTargetKey(pending)}:${pending.contentKey}`
        const runId = pending.activity.runId.startsWith(`${statusRunId}:`) ? pending.activity.runId : statusRunId
        const delivery = { ...pending, activity: { ...pending.activity, runId }, lease: randomUUID(), leaseUntil: now + leaseMs }
        // Expiry releases delivery ownership. A bounded writer horizon keeps
        // corrections durable without a crashed publisher forcing endless writes.
        const target = statusTargetKey(pending)
        const writers = await this.statusWritersIn(tx, target)
        if (pending.lease && !writers.some(writer => writer.lease === pending.lease)
          && (pending.leaseUntil ?? 0) + 900_000 > now) {
          writers.push({ lease: pending.lease, expiresAt: pending.leaseUntil! + 900_000 })
        }
        writers.push({ lease: delivery.lease, expiresAt: delivery.leaseUntil + 900_000 })
        await this.setMetaIn(tx, `${statusWriterPrefix}${target}`, writers)
        await this.setMetaIn(tx, `${statusOutboxPrefix}${target}`, delivery)
        claimed.push(delivery)
        if (claimed.length === limit) break
      }
      return claimed
    })
  }
  /** Keep the external writer's lease, including when its saved result is superseded. */
  async renewStatusDelivery(observed: StatusDelivery, leaseMs = 300_000): Promise<boolean> {
    invariant(Number.isFinite(leaseMs) && leaseMs > 0, 'the status recovery passes a fixed positive delivery lease')
    return await this.transaction(async tx => {
      const key = `${statusOutboxPrefix}${statusTargetKey(observed)}`
      const parsed = v.safeParse(statusDeliverySchema, await this.metaIn(tx, key))
      if (!observed.lease || !parsed.success || parsed.output.lease !== observed.lease) return false
      const leaseUntil = this.clock() + leaseMs
      await this.setMetaIn(tx, key, { ...parsed.output, leaseUntil })
      const target = statusTargetKey(observed)
      const writers = (await this.statusWritersIn(tx, target)).filter(writer => writer.lease !== observed.lease)
      writers.push({ lease: observed.lease, expiresAt: leaseUntil + 900_000 })
      await this.setMetaIn(tx, `${statusWriterPrefix}${target}`, writers)
      return true
    })
  }
  /** Version and lease comparisons preserve newer results and fence replaced consumers. */
  async finishStatusDelivery(observed: StatusDelivery, outcome: 'delivered' | 'discarded'): Promise<boolean> {
    return await this.transaction(async tx => {
      const writers = await this.settleStatusWriterIn(tx, observed)
      const key = `${statusOutboxPrefix}${statusTargetKey(observed)}`
      const parsed = v.safeParse(statusDeliverySchema, await this.metaIn(tx, key))
      if (!observed.lease || !parsed.success || parsed.output.lease !== observed.lease) return false
      const { lease: _lease, leaseUntil: _leaseUntil, ...released } = parsed.output
      if (parsed.output.version !== observed.version) {
        await this.setMetaIn(tx, key, released)
        return false
      }
      if (outcome === 'delivered') {
        if (!isStatusDeliveryCurrent(observed, await this.getIn(tx, observed.repository, observed.number))) {
          await this.setMetaIn(tx, key, released)
          await this.reconcileStatusWriterIn(tx, observed)
          return false
        }
        await this.setMetaIn(tx, `${statusSentPrefix}${statusTargetKey(observed)}`, { contentKey: observed.contentKey, runId: observed.activity.runId, status: observed.activity.status, head: observed.head, deliveredAt: this.clock() })
      }
      if (writers.length) {
        if (outcome === 'discarded') await this.reconcileStatusWriterIn(tx, observed)
        else {
          // An older accepted request can still land after this acknowledgement.
          // Replay with a fresh activity identity through each writer's correction window.
          const version = randomUUID()
          await this.setMetaIn(tx, key, { ...released, version, nextAt: this.clock() + 60_000,
            activity: { ...released.activity, runId: `saved:${statusTargetKey(observed)}:${released.contentKey}:${version}` } })
        }
      } else await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, key])
      return true
    })
  }
  async retryStatusDelivery(observed: StatusDelivery, failure: unknown): Promise<boolean> {
    return await this.transaction(async tx => {
      await this.settleStatusWriterIn(tx, observed)
      const key = `${statusOutboxPrefix}${statusTargetKey(observed)}`
      const parsed = v.safeParse(statusDeliverySchema, await this.metaIn(tx, key))
      if (!observed.lease || !parsed.success || parsed.output.lease !== observed.lease) return false
      const { lease: _lease, leaseUntil: _leaseUntil, ...released } = parsed.output
      if (parsed.output.version !== observed.version) {
        await this.setMetaIn(tx, key, released)
        return false
      }
      if (!isStatusDeliveryCurrent(observed, await this.getIn(tx, observed.repository, observed.number))) {
        await this.setMetaIn(tx, key, released)
        await this.reconcileStatusWriterIn(tx, observed)
        return false
      }
      const attempts = parsed.output.attempts + 1
      await this.setMetaIn(tx, key, { ...released, attempts, nextAt: this.clock() + Math.min(900_000, 60_000 * 2 ** Math.min(attempts - 1, 4)), lastError: String(failure).slice(0, 1000) })
      return true
    })
  }
  /** Repair the external projection after a replaced writer finally settles. */
  async reconcileSettledStatusWriter(observed: StatusDelivery): Promise<boolean> {
    if (!observed.lease) return false
    return await this.transaction(async tx => {
      await this.settleStatusWriterIn(tx, observed)
      return await this.reconcileStatusWriterIn(tx, observed)
    })
  }
  private async reconcileStatusWriterIn(tx: PullRequestInboxExecutor, observed: StatusDelivery): Promise<boolean> {
    const target = statusTargetKey(observed)
    const key = `${statusOutboxPrefix}${target}`
    const current = await this.getIn(tx, observed.repository, observed.number)
    if (!current?.pr?.head?.sha) return false
    const surviving = v.safeParse(statusDeliverySchema, await this.metaIn(tx, key))
    const sent = v.safeParse(statusAcknowledgementSchema, await this.metaIn(tx, `${statusSentPrefix}${target}`))
    const contentKey = statusContentKey(current)
    const survivingCurrent = surviving.success && isStatusDeliveryCurrent(surviving.output, current)
    const resultCurrent = !current.lease && current.lastResult?.trim()
      && (current.status !== 'terminal' && current.generation === current.handled || survivingCurrent && !surviving.output.projection
        || current.status === 'terminal' && isStatusDeliveryCurrent(observed, current)
        || current.status === 'ready' && sent.success && sent.output.contentKey === contentKey)
    if (!resultCurrent) {
      // The old HTTP write may have replaced a newer comment. Persist an
      // honest queue/closure projection without relabelling the saved result.
      await this.enqueueStatusProjectionIn(tx, current)
      return true
    }
    if (survivingCurrent) {
      // Its side effect may already have happened while its response is still
      // pending. Preserve ownership, but fence that acknowledgement and replay.
      const version = randomUUID()
      await this.setMetaIn(tx, key, { ...surviving.output, version, nextAt: this.clock(), activity: {
        ...surviving.output.activity, runId: `saved:${target}:${surviving.output.contentKey}:${version}`,
      } })
      return true
    }
    await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, `${statusSentPrefix}${target}`])
    await this.enqueueStatusResult(tx, current, undefined, current.wait?.headSha)
    const pending = v.safeParse(statusDeliverySchema, await this.metaIn(tx, key))
    if (!pending.success) return false
    // The activity channel remembers prior runs. A correction must have a fresh
    // identity so an already-published run is not rejected as a stale replay.
    await this.setMetaIn(tx, key, { ...pending.output, activity: {
      ...pending.output.activity, runId: `${pending.output.activity.runId}:${pending.output.version}`,
    } })
    return true
  }
  /** Upgrade historical waiting results without synthetic webhooks or model passes. */
  async backfillStatusDeliveries(signal?: AbortSignal): Promise<void> {
    for (const observed of await this.waitsToEvaluate(true, true)) {
      signal?.throwIfAborted()
      await this.transaction(async tx => {
        const current = await this.getIn(tx, observed.repository, observed.number)
        signal?.throwIfAborted()
        if (!current || current.lease || current.status !== 'waiting' || current.generation !== current.handled || current.generation !== observed.generation
          || (current.revision ?? 0) !== (observed.revision ?? 0)) return
        await this.enqueueStatusResult(tx, current, undefined, current.wait?.headSha)
      })
    }
  }
  async recordWorkerBlocker(observed: Snapshot, revision: string): Promise<void> {
    await this.transaction(async tx => {
      const current = await this.getIn(tx, observed.repository, observed.number)
      if (!current || current.pr?.head?.sha !== observed.pr?.head?.sha) return
      await this.setMetaIn(tx, `${workerBlockerPrefix}${statusTargetKey(observed)}`, { revision, head: observed.pr?.head?.sha })
    })
  }
  /** Wake and persist its release marker atomically, so restart cannot repeat the wake. */
  async wakeForWorkerRelease(observed: Snapshot, revision: string, evidenceKey: string): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, observed.repository, observed.number)
      if (!s?.wait || s.lease || s.status === 'terminal' || s.generation !== observed.generation
        || (s.revision ?? 0) !== (observed.revision ?? 0) || s.pr?.head?.sha !== observed.pr?.head?.sha) return false
      const key = `${workerBlockerPrefix}${statusTargetKey(s)}`
      const marker = await this.metaIn(tx, key)
      if (isRuntimeRecord(marker) && marker.revision === revision && marker.head === s.pr?.head?.sha) return false
      parseWait({ ...s.wait, evidenceKey })
      if (s.wait.evidenceKey === evidenceKey) return false
      s.recoveryHead = s.pr?.head?.sha; s.refresh = true
      delete s.wait
      this.dirty(s, 'wait:worker-release-changed')
      await this.put(tx, s)
      await this.setMetaIn(tx, key, { revision, head: s.pr?.head?.sha })
      // The corrected host can repair unchanged CI even when Actions reruns
      // are forbidden. Its old model fallback must not suppress that retry.
      await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`,
        [this.scope, `ci-permission-fallback:v1:${s.repository}:${s.pr?.head?.sha ?? ''}`])
      if (this.activityAuthors.size) await this.enqueueStatusProjectionIn(tx, s)
      return true
    })
  }
  private directMergeKey(repository: string, number: number): string { return `direct-merge:${repository}:${number}` }
  private stackFoldKey(repository: string, parent: number): string { return `stack-fold:${repository}:${parent}` }
  /** The stacked pull request whose merge into this pull request's branch has an unknown outcome. */
  private async foldingChildIn(tx: PullRequestInboxExecutor, repository: string, parent: number): Promise<number | undefined> {
    const fold = await this.metaIn(tx, this.stackFoldKey(repository, parent))
    if (!isRuntimeRecord(fold) || !isRuntimeNumber(fold.child)) return undefined
    const attempt = await this.metaIn(tx, this.directMergeKey(repository, fold.child))
    return isRuntimeRecord(attempt) && attempt.token === fold.token && attempt.foldInto === parent ? fold.child : undefined
  }
  /**
   * A closed child's fold has a known outcome, and its pending-merge path never runs again to clear it.
   * Retire the attempt with the parent's slot, so a reopened child must win the slot again before it folds.
   */
  private async retireFoldIn(tx: PullRequestInboxExecutor, repository: string, child: number): Promise<void> {
    const key = this.directMergeKey(repository, child)
    const attempt = await this.metaIn(tx, key)
    if (!isRuntimeRecord(attempt) || !isRuntimeNumber(attempt.foldInto)) return
    await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, key])
    const foldKey = this.stackFoldKey(repository, attempt.foldInto)
    const fold = await this.metaIn(tx, foldKey)
    if (isRuntimeRecord(fold) && fold.child === child && fold.token === attempt.token) await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, foldKey])
  }
  async foldingChild(repository: string, parent: number): Promise<number | undefined> {
    await this.init()
    return await this.foldingChildIn({ execute: (statement, args) => this.storage.execute(statement, args) }, repository, parent)
  }
  /**
   * Atomically records that a claim has started an irreversible merge request. With `foldInto`, the merge
   * targets that open parent's branch. A parent with a merge in flight refuses the fold, and a parent with
   * a fold in flight refuses its own merge, so a fold never lands on a branch that already merged.
   */
  async beginDirectMerge(claim: Claim, head: string, asynchronous = false, foldInto?: number): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s || s.lease !== claim.token || s.generation !== claim.generation ||
        (s.revision ?? 0) !== (claim.snapshot.revision ?? 0) || s.leaseUntil <= this.clock()) return false
      if (await this.metaIn(tx, this.directMergeKey(s.repository, s.number)) !== undefined) return false
      if (await this.foldingChildIn(tx, s.repository, s.number) !== undefined) return false
      // One fold at a time per parent: the parent's marker names one child, and a sibling must not replace it.
      if (foldInto !== undefined && (await this.metaIn(tx, this.directMergeKey(s.repository, foldInto)) !== undefined
        || await this.foldingChildIn(tx, s.repository, foldInto) !== undefined)) return false
      await this.setMetaIn(tx, this.directMergeKey(s.repository, s.number), {
        token: claim.token, generation: claim.generation, revision: claim.snapshot.revision ?? 0,
        head, startedAt: this.clock(), ...(asynchronous ? { asynchronous } : {}), ...(foldInto === undefined ? {} : { foldInto }),
      } satisfies DirectMergeAttempt)
      if (foldInto !== undefined) await this.setMetaIn(tx, this.stackFoldKey(s.repository, foldInto), { child: s.number, token: claim.token })
      return true
    })
  }
  async directMergeAttempt(repository: string, number: number): Promise<DirectMergeAttempt | undefined> {
    const value = await this.meta(this.directMergeKey(repository, number))
    if (!value || Object.prototype.toString.call(value) !== '[object Object]') return undefined
    // SAFETY: the tag check above excludes null, arrays, and non-object metadata.
    const attempt = value as Record<string, unknown>
    if (!isRuntimeString(attempt.token) || !Number.isFinite(attempt.generation) || !Number.isFinite(attempt.revision) ||
      !isRuntimeString(attempt.head) || !Number.isFinite(attempt.startedAt)) return undefined
    // SAFETY: the required fields were validated above before this DirectMergeAttempt assertion.
    return attempt as DirectMergeAttempt
  }
  /** Preserve a final enqueued result. */
  async recordDirectMergeEnqueued(repository: string, number: number, token: string): Promise<boolean> {
    return await this.transaction(async tx => {
      const key = this.directMergeKey(repository, number)
      const attempt = await this.metaIn(tx, key)
      if (!isRuntimeRecord(attempt) || attempt.token !== token || attempt.asynchronous !== true) return false
      await this.setMetaIn(tx, key, { ...attempt, enqueued: true })
      return true
    })
  }
  async clearDirectMerge(repository: string, number: number, token: string): Promise<boolean> {
    return await this.transaction(async tx => {
      const key = this.directMergeKey(repository, number)
      const attempt = await this.metaIn(tx, key)
      if (!isRuntimeRecord(attempt) || Array.isArray(attempt) || attempt.token !== token) return false
      await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, key])
      if (isRuntimeNumber(attempt.foldInto)) {
        const foldKey = this.stackFoldKey(repository, attempt.foldInto)
        const fold = await this.metaIn(tx, foldKey)
        if (isRuntimeRecord(fold) && fold.token === token) await tx.execute(`DELETE FROM ${this.tables.meta} WHERE scope=? AND key=?`, [this.scope, foldKey])
      }
      return true
    })
  }
  /** Shared provider scope should identify the credential/account, without including its secret. */
  async providerBudget(provider: string): Promise<ProviderBudget | undefined> {
    const value = await this.meta(`provider-budget:${provider}`)
    return value === undefined ? undefined : parseProviderBudget(value)
  }
  private async providerBudgetIn(tx: PullRequestInboxExecutor, provider: string): Promise<ProviderBudget | undefined> {
    const value = await this.metaIn(tx, `provider-budget:${provider}`)
    return value === undefined ? undefined : parseProviderBudget(value)
  }
  async reserveProviderAttempt(provider: string): Promise<ProviderAttempt | undefined> {
    return await this.transaction(async tx => {
      invariant(provider.trim(), 'the runtime reserves and resets provider attempts and progress only for budgets that it configured, with a named provider')
      const maxRetries = this.budgets.providerRetries
      invariant(maxRetries !== undefined, 'the runtime reserves and resets provider attempts and progress only for budgets that it configured, with a named provider')
      const budget = await this.providerBudgetIn(tx, provider) ?? { generation: randomUUID(), maxRetries, nextAttempt: 0, succeededThrough: 0, pending: [], failures: [] }
      // Pending attempts also consume capacity. A crashed dispatch fails closed.
      if (budget.pending.length + budget.failures.length >= budget.maxRetries + 1) return undefined
      const attempt = ++budget.nextAttempt
      budget.pending.push(attempt)
      await this.setMetaIn(tx, `provider-budget:${provider}`, budget)
      return { provider, generation: budget.generation, attempt }
    })
  }
  async finishProviderAttempt(token: ProviderAttempt, outcome: ProviderAttemptOutcome): Promise<boolean> {
    return await this.transaction(async tx => {
      const budget = await this.providerBudgetIn(tx, token.provider)
      if (!budget || budget.generation !== token.generation || !budget.pending.includes(token.attempt)) return false
      budget.pending = budget.pending.filter(attempt => attempt !== token.attempt)
      if (outcome === 'retryable-failure' && token.attempt > budget.succeededThrough) budget.failures.push(token.attempt)
      // A late success must not clear failures from newer admissions.
      else if (outcome === 'success') {
        budget.succeededThrough = Math.max(budget.succeededThrough, token.attempt)
        budget.failures = budget.failures.filter(attempt => attempt > budget.succeededThrough)
      }
      await this.setMetaIn(tx, `provider-budget:${token.provider}`, budget)
      return true
    })
  }
  async resetProviderBudget(provider: string, reason: string): Promise<void> {
    requireEvidence(reason)
    await this.transaction(async tx => {
      const maxRetries = this.budgets.providerRetries
      invariant(maxRetries !== undefined, 'the runtime reserves and resets provider attempts and progress only for budgets that it configured, with a named provider')
      await this.setMetaIn(tx, `provider-budget:${provider}`, { generation: randomUUID(), maxRetries, nextAttempt: 0, succeededThrough: 0, pending: [], failures: [], resetReason: reason })
    })
  }
  async resetProgressBudget(repository: string, number: number, head: string, reason: string): Promise<boolean> {
    requireEvidence(reason)
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, repository.toLowerCase(), number)
      if (!s || s.pr?.head?.sha !== head || s.status === 'terminal' || s.lease) return false
      const limit = this.budgets.noProgress
      invariant(limit !== undefined, 'the runtime reserves and resets provider attempts and progress only for budgets that it configured, with a named provider')
      const previous = s.progressBudget?.head === head ? s.progressBudget : undefined
      s.progressBudget = { head, limit, count: 0, exhausted: false, evidence: previous?.evidence,
        creditedEvidence: previous?.creditedEvidence ?? [], resetReason: reason, ...(previous?.grants ? { grants: previous.grants } : {}) }
      this.dirty(s, 'progress-budget:reset'); await this.put(tx, s)
      return true
    })
  }
  private dirty(s: Snapshot, reason: string) {
    if (s.generation === s.handled) s.dirtyAt = this.clock()
    s.generation++; s.nextAt = 0; s.attempts = 0
    s.revision = (s.revision ?? 0) + 1
    if (!s.lease) s.status = s.wait ? 'waiting' : 'ready'
    s.reasons = [...new Set([...s.reasons, reason])]
  }
  private updatePr(s: Snapshot, pr: GitHubPullRequestRecord, ownChanges?: GitHubDelivery['changes']) {
    pr = normalizePullRequest(pr)
    if (s.pr && stamp(pr) < stamp(s.pr)) return false
    const previous = s.pr
    const changed = !previous || (['state','draft','title','body','mergeable','mergeable_state'] as const).some(k => pr[k] !== undefined && pr[k] !== previous[k])
      || digest(pullRequestFilterContext(s.repository, pr)) !== digest(pullRequestFilterContext(s.repository, previous))
      || pr.head?.sha !== previous.head?.sha || pr.base?.sha !== previous.base?.sha || pr.base?.ref !== previous.base?.ref
    // Retain freshness even when only timestamps changed, so a delayed
    // delivery cannot subsequently regress the current head or closed state.
    if (!changed) {
      const next = { ...previous, ...pr }
      if (digest(previous) !== digest(next)) s.revision = (s.revision ?? 0) + 1
      s.pr = next
      return false
    }
    const newHead = previous?.head?.sha !== pr.head?.sha
    if (newHead && s.prospectivePush) {
      const position = s.prospectivePush.heads.indexOf(pr.head?.sha ?? '')
      if (position < 0) delete s.prospectivePush
      else s.prospectivePush.heads = s.prospectivePush.heads.slice(position)
    }
    if (pr.state === 'closed') delete s.prospectivePush
    // A wait on a pushed head survives that head's synchronize event.
    if (newHead && pr.head?.sha !== s.wait?.headSha || pr.state === 'closed') delete s.wait
    for (const field of ['title', 'body'] as const) {
      if (pr[field] === undefined || pr[field] === previous?.[field]) continue
      const edits = s.metadataEdits ??= {}
      const generation = s.generation + 1
      edits[field] = { generation, externalGeneration: ownChanges?.[field] ? edits[field]?.externalGeneration ?? 0 : generation }
    }
    s.pr = { ...previous, ...pr }
    if (previous && !newHead && conflicted(s.pr) && !conflicted(previous)) this.grantProgress(s, 'conflict')
    if (newHead) {
      delete s.ciEvidence
      s.checks = Object.fromEntries(Object.entries(s.checks).filter(([, check]) => check.head_sha === pr.head?.sha))
      s.statuses = Object.fromEntries(Object.entries(s.statuses).filter(([, status]) => status.sha === pr.head?.sha))
      s.hydrated = false; s.feedbackRefresh = true
    }
    s.refresh = false
    if (pr.state === 'closed') s.status = 'terminal'
    else if (s.status === 'terminal') {
      delete s.wait
      // A reopened PR starts new work. A claim from its closed lifetime
      // cannot retain publication authority or defer the new status.
      s.lease = null; s.leaseUntil = 0
      s.status = 'ready'
    }
    return true
  }
  /** Whether the PR carries one of `priorityLabels`. */
  isPriority(pr: GitHubPullRequestRecord | null | undefined): boolean {
    return Boolean(pr?.labels?.some(label => this.priorityLabels.includes((typeof label === 'string' ? label : label.name ?? '').toLowerCase())))
  }
  /** Whether the PR's head branch starts with `mainRepairBranchPrefix`. */
  isMainRepair(pr: GitHubPullRequestRecord | null | undefined): boolean {
    return this.mainRepairBranchPrefix !== undefined && Boolean(pr?.head?.ref?.startsWith(this.mainRepairBranchPrefix))
  }
  /**
   * Whether the runtime acts on `pr`. With `admitApproved`, a maintainer's approval of the head in
   * `snapshot` admits an author the filter leaves out. `writers` holds the reviewers whose write
   * permission the caller verified; without it, the review's association stands in, which only the
   * inbox's own bookkeeping relies on before a pass checks again.
   */
  eligible(repository: string, pr: GitHubPullRequestRecord | null, snapshot?: Pick<Snapshot, 'reviews' | 'hostHeads'>, writers?: ReadonlySet<string>): boolean {
    if (!pr || pr.state !== 'open') return false
    const context = pullRequestFilterContext(repository, pr)
    if (matchesBabysitterPullRequestFilter(context, this.filter, 'pull-request')) return true
    if (!this.admitApproved || !snapshot || !pr.head?.sha) return false
    // An approval stands in for the author allow lists. Deny lists and every other rule still apply.
    const { author, authorAssociation } = this.filter ?? {}
    const denyOnly = { ...this.filter, author: author?.deny ? { deny: author.deny } : undefined, authorAssociation: authorAssociation?.deny ? { deny: authorAssociation.deny } : undefined }
    if (!matchesBabysitterPullRequestFilter(context, denyOnly, 'pull-request')) return false
    const approval = maintainerApproval(snapshot, pr.head.sha, writers)
    return approval.approved && !approval.changesRequested.length
  }
  async seed(repository: string, value: unknown, signal?: AbortSignal): Promise<Snapshot> {
    repository = repository.toLowerCase()
    invariant(this.repositories.includes(repository), 'the runtime seeds only repositories that its repository source lists')
    const pr = normalizePullRequest(value)
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, repository, pr.number) ?? this.empty(repository, pr.number)
      if (this.updatePr(s, pr)) this.dirty(s, 'bootstrap')
      if (!this.eligible(repository, s.pr, s)) { delete s.wait; s.status = 'terminal'; s.handled = s.generation }
      else if (s.status === 'terminal') {
        delete s.wait
        s.status = 'ready'
        if (s.generation <= s.handled) this.dirty(s, 'bootstrap-recovery')
      }
      await this.put(tx, s); return s
    }, signal)
  }
  async ingest(id: string, event: string, value: unknown, signal?: AbortSignal): Promise<GitHubInboxDeliveryResult> {
    const payload = parseDelivery(value)
    return await this.transaction(async tx => {
      const t = this.tables
      if ((await tx.execute(`SELECT id FROM ${t.deliveries} WHERE scope=? AND id=?`, [this.scope, id])).length) return { accepted: true, duplicate: true, queued: [], updated: [] }
      const repository = String(payload.repository?.full_name ?? '').toLowerCase()
      const queued: number[] = []
      const updated: number[] = []
      const finish = async (reason?: string): Promise<GitHubInboxDeliveryResult> => {
        const result: GitHubInboxDeliveryResult = { accepted: true, queued, updated }
        if (reason) Object.assign(result, { ignored: true, reason })
        await tx.execute(`INSERT INTO ${t.deliveries} (scope, id, event, received, payload, result) VALUES (?,?,?,?,?,?)`, [this.scope, id, event, this.clock(), JSON.stringify(payload), JSON.stringify(result)])
        return result
      }
      if (!this.repositories.includes(repository)) return await finish('repository not configured')
      // Actual reviews remain evidence. Only authenticated activity and outcome
      // markers identify transport records from the host.
      const commentBody = String(payload.comment?.body ?? '')
      const marked = commentBody.startsWith('<!-- vitehub-agent-activity:')
      const repairMarked = commentBody.startsWith('<!-- vitehub-babysitter-repair:')
      const activity = marked && this.ownsComment(payload.comment)
      // Only authenticated activity markers are transport records. A public
      // marker on an external comment must remain actionable feedback.
      if (event === 'issue_comment' && !payload.issue?.pull_request) return await finish('issue is not a PR')
      // Ordinary issue comments do not wake repair agents. Marker-prefixed
      // comments from untrusted authors remain actionable feedback.
      if (event === 'issue_comment' && !activity && !isFeedback(payload.comment)) return await finish('irrelevant comment')
      const supported = ['pull_request','issue_comment','pull_request_review','pull_request_review_comment','pull_request_review_thread','check_run','check_suite','workflow_run','status','push']
      if (!supported.includes(event)) return await finish('irrelevant event')
      if (event === 'pull_request' && !['opened','synchronize','reopened','closed','edited','ready_for_review','converted_to_draft','labeled','unlabeled','enqueued','dequeued'].includes(payload.action ?? '')) return await finish('irrelevant PR action')
      if (event === 'pull_request_review_thread' && (!['resolved', 'unresolved'].includes(payload.action ?? '') || !payload.thread?.node_id)) return await finish('irrelevant review thread action')
      // The host's own check run and its suite report this inbox's state. As evidence they
      // would wake the PR on every status update and gate its merge on itself.
      if (event === 'check_run' && isBabysitterCheckRun(payload.check_run)) return await finish('own check run')
      if (event === 'check_suite' && this.activityAppId !== undefined && payload.check_suite?.app?.id === this.activityAppId) return await finish('own check suite')
      const check = payload.check_run ?? payload.check_suite ?? payload.workflow_run
      // Match commit-scoped evidence to the current head. Pull request
      // synchronize payloads also have `after`, but must advance that head.
      const sha = check?.head_sha ?? (event === 'status' ? payload.sha : event === 'push' ? payload.after : undefined)
      const numbers = new Set<number>()
      const direct = payload.pull_request?.number ?? (payload.issue?.pull_request ? payload.issue.number : undefined)
      if (direct) numbers.add(direct)
      for (const pr of check?.pull_requests ?? []) if (pr.number) numbers.add(pr.number)
      // Open PRs whose head matches the commit, or whose base or head branch received the push.
      const pushedRef = event === 'push' && isRuntimeString(payload.ref) && payload.ref.startsWith('refs/heads/') ? payload.ref.slice('refs/heads/'.length) : null
      const matches = await tx.execute(`SELECT number FROM ${t.pullRequests} WHERE scope=? AND repository=? AND state='open'
        AND ((? IS NOT NULL AND head_sha=?) OR (? IS NOT NULL AND (base_ref=? OR head_ref=?)))`, [this.scope, repository, sha ?? null, sha ?? null, pushedRef, pushedRef, pushedRef])
      for (const row of matches) numbers.add(Number(row.number))
      if (sha && (check || event === 'status')) {
        // Source-push and check deliveries can precede synchronize. Retain CI
        // for an active publication or its durable pushed-head wait.
        const pending = await tx.execute(`SELECT number FROM ${t.pullRequests} WHERE scope=? AND repository=? AND state='open' AND (lease IS NOT NULL OR waiting=1)
          AND (wait_head=? OR (lease IS NOT NULL AND lease_until>? AND EXISTS (SELECT 1 FROM json_each(lease_heads) WHERE value=?)))`, [this.scope, repository, sha, this.clock(), sha])
        for (const row of pending) numbers.add(Number(row.number))
      }
      for (const number of numbers) {
        let existing: Snapshot | undefined
        try { existing = await this.getIn(tx, repository, number) }
        catch (error) {
          // Replacing an unreadable row would lose its evidence. Skip it and keep the delivery.
          this.reportInvalidRow(repository, number, error)
          continue
        }
        const s = existing ?? this.empty(repository, number)
        // Event filters govern admission only. Lifecycle evidence must still
        // invalidate active work when the author, labels, head, or state changes.
        if (!existing && !matchesBabysitterPullRequestFilter({ ...pullRequestFilterContext(repository, payload.pull_request ?? null), actor: payload.sender?.login ?? payload.comment?.user?.login, action: payload.action }, { actor: this.filter?.actor, action: this.filter?.action }, 'event')) continue
        const pushRefMatch = event === 'push' && (payload.ref === `refs/heads/${s.pr?.base?.ref}` || payload.ref === `refs/heads/${s.pr?.head?.ref}`)
        const pendingHead = sha && (check || event === 'status') && (s.wait?.headSha === sha || s.lease && s.leaseUntil > this.clock() && (s.sourcePushHeads?.includes(sha) || s.prospectivePush?.token === s.lease && s.prospectivePush.heads.includes(sha)))
        if (sha && s.pr?.head?.sha && s.pr.head.sha !== sha && !pushRefMatch && !pendingHead) continue // unrelated old-head CI cannot wake current head
        let changed = false
        if (payload.pull_request) {
          const ownEdit = event === 'pull_request' && payload.action === 'edited'
            && payload.sender?.type?.toLowerCase() === 'bot' && this.activityAuthors.has(payload.sender.login?.toLowerCase() ?? '')
          changed = this.updatePr(s, payload.pull_request, ownEdit ? payload.changes : undefined)
        }
        if (event === 'pull_request' && payload.action === 'synchronize' && s.hostUpdates?.length) this.settleHostUpdate(s, payload)
        const upsert = (map: Record<string, GitHubEvidence>, value: GitHubEvidence | undefined, itemKey?: string) => {
          if (!value) return
          const key = itemKey ?? String(value.id)
          const old = map[key]
          if (old && stamp(value) < stamp(old)) return
          // Timestamp-only activity does not become another repair task.
          const semantic = (v: GitHubEvidence) => Object.fromEntries(Object.entries(v).filter(([k]) => !['updated_at','url','html_url'].includes(k)))
          const next = payload.action === 'deleted' ? { id: value.id, deleted: true, updated_at: value.updated_at } : value
          if (old && digest(semantic(old)) === digest(semantic(next))) {
            if (digest(old) !== digest(next)) s.revision = (s.revision ?? 0) + 1
            map[key] = next
            return
          }
          map[key] = next
          changed = true
        }
        if (event === 'issue_comment') {
          const feedback = !activity
          if (feedback) upsert(s.comments, payload.comment)
          // Agent activity comments are self-generated transport records; they
          // must not advance the repair generation or revoke the active claim.
          if (activity || repairMarked && this.ownsComment(payload.comment)) changed = false
        }
        if (event === 'pull_request_review_comment') {
          if (this.isOutcomeComment(payload.comment)) {
            // Retain ownership for later thread reads that contain only IDs.
            if (payload.comment) s.reviewComments[String(payload.comment.id)] = payload.comment
            this.cleanReviewComments(s)
          } else { upsert(s.reviewComments, payload.comment); if (changed) s.feedbackRefresh = true }
        }
        if (event === 'pull_request_review') { upsert(s.reviews, payload.review); if (changed) s.feedbackRefresh = true }
        if (event === 'pull_request_review_thread' && payload.thread) {
          const id = String(payload.thread.node_id)
          const position = s.threads.findIndex(thread => String(thread.node_id ?? thread.id) === id)
          const previous = position < 0 ? undefined : s.threads[position]
          const incoming = { ...s, threads: [payload.thread] }
          this.cleanReviewComments(incoming)
          s.ownedReviewCommentIds = incoming.ownedReviewCommentIds
          const incomingThread = incoming.threads[0]
          const incomingComments: GitHubEvidence[] = Array.isArray(incomingThread?.comments) ? incomingThread.comments : incomingThread?.comments?.nodes ?? []
          const previousComments: GitHubEvidence[] = Array.isArray(previous?.comments) ? previous.comments : previous?.comments?.nodes ?? []
          const comments = new Map(previousComments.map(comment => [String(comment.node_id ?? comment.id), comment]))
          for (const comment of incomingComments) {
            const key = String(comment.node_id ?? comment.id)
            const old = comments.get(key)
            if (!old || stamp(comment) >= stamp(old)) comments.set(key, comment)
            upsert(s.reviewComments, comment)
          }
          const isResolved = payload.action === 'resolved'
          if (!isResolved) {
            const reopens = s.threadReopens ??= {}
            reopens[id] = (reopens[id] ?? 0) + 1
            changed = true
          }
          if (!previous || previous.isResolved !== isResolved || digest(previousComments) !== digest([...comments.values()])) {
            const thread = { ...previous, id, node_id: id, isResolved,
              resolutionSource: 'webhook', resolutionObservedAt: new Date(this.clock()).toISOString(), comments: [...comments.values()] }
            if (position < 0) s.threads.push(thread)
            else s.threads[position] = thread
            changed = true
            // GitHub's thread payload has no ordering timestamp. A delayed
            // opposite transition can arrive last, so verify resolution with
            // one targeted thread read when this generation is claimed.
            s.feedbackRefresh = true
          }
          // REST review comments do not carry thread resolution. Only this
          // explicit event (or a targeted thread query) supplies that evidence.
          // Comments with no matching thread stay resolution-unknown.
        }
        if (check) upsert(s.checks, check, `${event}:${check.id}`)
        if (event === 'status') upsert(s.statuses, payload, payload.context)
        if (event === 'push') {
          // Preserve source-branch evidence before synchronize updates the PR head.
          // A same-named branch in the base repository is not a fork's source.
          if (payload.ref === `refs/heads/${s.pr?.head?.ref}` && (s.pr?.head?.repo?.full_name ?? repository).toLowerCase() === repository.toLowerCase()) {
            s.sourcePushHead = sha ?? 'unknown'
            if (s.lease) {
              const heads = s.sourcePushHeads ??= []
              if (!heads.includes(s.sourcePushHead)) {
                if (heads.length < 64) heads.push(s.sourcePushHead)
                else s.sourcePushOverflow = true
              }
            }
          }
          s.refresh = true; s.feedbackRefresh = true; changed = true
        }
        // Pending CI is evidence to retain, not another repair task. Terminal
        // results still wake the PR; revision invalidates in-flight hydration
        // even when this update does not need a new agent generation.
        const pendingCi = check && check.status !== 'completed' && !check.conclusion
          && ['queued', 'in_progress', 'pending', 'waiting', 'requested', 'rerequested', 'created'].includes(check.status ?? payload.action ?? '')
          || event === 'status' && payload.state === 'pending'
        const wake = (changed || !s.pr) && !pendingCi
        // New human feedback is new evidence on the same head. It resets an exhausted no-progress budget.
        // Use the feedback author's identity for feedback events. The webhook
        // sender is the actor that delivered the event and can differ from the
        // comment/review author (for example, imported or relayed activity).
        const actor = event === 'issue_comment' || event === 'pull_request_review' || event === 'pull_request_review_comment'
          ? (payload.comment?.user ?? payload.comment?.author ?? payload.review?.user ?? payload.review?.author ?? payload.sender)
          : payload.sender
        const human = String(actor?.type ?? '').toLowerCase() === 'user' && !this.activityAuthors.has(String(actor?.login ?? '').toLowerCase())
        const feedbackEvent = ['issue_comment', 'pull_request_review', 'pull_request_review_comment'].includes(event)
        if (changed && human && feedbackEvent && s.progressBudget?.exhausted) {
          s.progressBudget = { ...s.progressBudget, count: 0, exhausted: false, resetReason: `${event}:${payload.sender?.login ?? 'unknown'}` }
        }
        else if (changed && feedbackEvent && String(actor?.type ?? '').toLowerCase() === 'bot'
          && !this.activityAuthors.has(String(actor?.login ?? '').toLowerCase())) this.grantProgress(s, 'bot-feedback')
        if (wake) this.dirty(s, `${event}:${payload.action ?? check?.conclusion ?? payload.state ?? 'updated'}`)
        else if (changed) s.revision = (s.revision ?? 0) + 1
        if (changed && human && feedbackEvent) s.humanFeedbackGeneration = s.generation
        const exhausted = s.progressBudget?.exhausted && s.progressBudget.head === s.pr?.head?.sha
        const eligible = this.eligible(repository, s.pr, s)
        if (s.pr && !eligible) {
          // Filter ineligibility is terminal for this snapshot. Do not retain
          // an explicit wait across it: recovery must be admitted normally.
          delete s.wait
          s.status = 'terminal'; s.handled = s.generation
        } else if (s.status === 'terminal') {
          delete s.wait
          s.status = s.lease ? 'working' : 'ready'
        }
        await this.put(tx, s)
        if (changed || !s.pr) updated.push(number)
        if (wake && !s.wait && s.status !== 'terminal' && !exhausted) queued.push(number)
      }
      return await finish(numbers.size ? undefined : 'no matching PR head')
    }, signal)
  }
  /** Leases up to `limit` eligible PRs. `skip` leaves a candidate unclaimed for this call. */
  async claim(limit: number, options: { only?: (snapshot: Snapshot) => boolean; skip?: (snapshot: Snapshot) => boolean; includeBlocked?: boolean; signal?: AbortSignal } = {}): Promise<Claim[]> {
    if (!this.repositories.length || limit < 1) return []
    return await this.transaction(async tx => {
      options.signal?.throwIfAborted()
      const now = this.clock(), claims: Claim[] = [], t = this.tables
      const repositories = this.repositoryFilter('p.repository')
      // Columns select candidates; only these snapshots are parsed. A main repair comes first: a red base
      // fails every PR that tests against it. Then PRs with a priority label. A head with a stored review
      // needs only a host merge check, and a head whose checks all passed is close to it, so both come
      // before PRs that need a model pass. Then stack parents, weighted by their open children:
      // merging one unblocks every child based on its branch. The review lookup uses the meta key.
      const mainRepair = this.mainRepairBranchPrefix
      const priority = this.priorityLabels.map(() => '?').join(', ')
      const candidates = await tx.execute(`SELECT p.repository AS repository, p.number AS number, p.base_ref AS base_ref, COALESCE(CASE WHEN json_valid(p.value) THEN json_extract(p.value, '$.pr.base.repo.full_name') END, p.repository) AS base_repository FROM ${t.pullRequests} p
        WHERE p.scope=? AND ${repositories.sql} AND p.waiting=0 AND p.status<>'terminal' AND p.generation>p.handled AND p.next_at<=?
          AND (p.lease IS NULL OR p.lease_until<=?) AND (p.progress_blocked=0 OR ?=1)
        ORDER BY ${mainRepair === undefined ? '' : 'substr(p.head_ref, 1, ?)=? DESC,'}${priority ? `
          EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(p.value) THEN p.value END, '$.pr.labels') l
            WHERE lower(CASE WHEN l.type='text' THEN l.value ELSE json_extract(l.value, '$.name') END) IN (${priority})) DESC,` : ''}
          EXISTS (SELECT 1 FROM ${t.meta} m WHERE m.scope=p.scope AND m.key='review-assessment:' || p.repository || '#' || p.number AND CASE WHEN json_valid(m.value) THEN json_extract(m.value, '$.head') END=p.head_sha) DESC,
          COALESCE(CASE WHEN json_valid(p.summary) THEN json_extract(p.summary, '$.mergeReady') END, 0) DESC,
          (SELECT COUNT(*) FROM ${t.pullRequests} c WHERE c.scope=p.scope AND c.repository=p.repository AND c.state='open' AND c.base_ref=p.head_ref) DESC,
          p.dirty_at, p.number`, [this.scope, ...repositories.args, now, now, options.includeBlocked ? 1 : 0,
        ...mainRepair === undefined ? [] : [mainRepair.length, mainRepair], ...this.priorityLabels])
      for (const candidate of candidates) {
        options.signal?.throwIfAborted()
        if (claims.length >= limit) break
        const repository = stringValue(candidate.repository), number = Number(candidate.number)
        // Stack children remain local unless they repair alongside their parent; a parent merge's base push wakes them.
        if (!this.claimStackChildren && candidate.base_ref !== null && candidate.base_ref !== undefined && (await tx.execute(`SELECT 1 FROM ${t.pullRequests}
          WHERE scope=? AND repository=? AND number<>? AND state='open' AND head_ref=?
            AND CASE WHEN json_valid(value) THEN json_extract(value, '$.pr.head.repo.full_name') END = ? COLLATE NOCASE LIMIT 1`, [this.scope, repository, number, candidate.base_ref, candidate.base_repository])).length) continue
        const s = await this.getRowIn(tx, candidate)
        options.signal?.throwIfAborted()
        if (!s) continue
        if (s.pr && !this.eligible(s.repository, s.pr, s)) continue
        if (options.only && !options.only(s)) continue
        if (options.skip && options.skip(s)) continue
        s.lease = randomUUID(); s.leaseUntil = now + 2 * 60 * 60_000; s.status = 'working'; s.sourcePushHeads = []
        delete s.sourcePushOverflow
        await this.put(tx, s); claims.push({ token: s.lease, generation: s.generation, snapshot: structuredClone(s) })
      }
      options.signal?.throwIfAborted()
      return claims
    })
  }
  async hydrate(claim: Claim, patch: SnapshotPatch): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s || s.lease !== claim.token || s.generation !== claim.generation || (s.revision ?? 0) !== (claim.snapshot.revision ?? 0)) return false
      if (patch.pr) {
        const pr = normalizePullRequest(patch.pr)
        if (s.pr && stamp(pr) < stamp(s.pr)) return false
        patch = { ...patch, pr }
      }
      const before = s.pr
      Object.assign(s, patch)
      this.cleanSnapshot(s)
      if (patch.pr && before && before.head?.sha === s.pr?.head?.sha && conflicted(s.pr) && !conflicted(before)) this.grantProgress(s, 'conflict')
      if (s.pr && !this.eligible(s.repository, s.pr, s)) s.status = 'terminal'
      await this.put(tx, s); Object.assign(claim.snapshot, patch, { comments: s.comments, reviewComments: s.reviewComments, threads: s.threads, ownedReviewCommentIds: s.ownedReviewCommentIds, status: s.status, progressBudget: s.progressBudget }); return true
    })
  }
  async refreshThreads(observed: Snapshot, threads: GitHubReviewThread[], signal?: AbortSignal): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, observed.repository, observed.number)
      if (!s || s.lease || s.generation !== observed.generation || (s.revision ?? 0) !== (observed.revision ?? 0)) return false
      const incoming = { ...s, threads }
      this.cleanReviewComments(incoming)
      threads = incoming.threads
      s.ownedReviewCommentIds = incoming.ownedReviewCommentIds
      const semantic = (items: GitHubReviewThread[]) => items.map(thread => ({
        id: thread.node_id ?? thread.id, isResolved: thread.isResolved, isOutdated: thread.isOutdated,
        comments: (Array.isArray(thread.comments) ? thread.comments : thread.comments?.nodes ?? []).map((comment: GitHubEvidence) =>
          `${String(comment.node_id ?? comment.id)}:${String((comment.user ?? comment.author)?.login ?? '')}`).sort(),
      })).sort((a, b) => String(a.id).localeCompare(String(b.id)))
      const changed = digest(semantic(s.threads)) !== digest(semantic(threads))
      s.threads = threads; s.threadsHydrated = true; s.feedbackRefresh = false
      if (changed && s.status !== 'terminal') this.dirty(s, 'review-threads:reconciled')
      await this.put(tx, s); return true
    }, signal)
  }
  /** Retain a worker's verified thread resolution even when its webhook is missing. */
  async recordThreadResolution(claim: Claim, id: string, observed: Snapshot): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s || s.lease !== claim.token || s.leaseUntil <= this.clock() || s.status === 'terminal' || s.pr?.state !== 'open'
        || s.pr.head?.sha !== observed.pr?.head?.sha || s.sourcePushOverflow || s.sourcePushHead !== observed.sourcePushHead
        || digest(s.sourcePushHeads ?? []) !== digest(observed.sourcePushHeads ?? [])
        || (s.threadReopens?.[id] ?? 0) !== (observed.threadReopens?.[id] ?? 0)) return false
      const index = s.threads.findIndex(thread => String(thread.node_id ?? thread.id) === id)
      if (index < 0) return false
      const thread = s.threads[index]
      if (!thread) return false
      if (thread.isResolved === true) return true
      const unchanged = s.generation === claim.generation && (s.revision ?? 0) === (claim.snapshot.revision ?? 0)
      s.threads[index] = { ...thread, isResolved: true, resolutionSource: 'worker', resolutionObservedAt: new Date(this.clock()).toISOString() }
      s.revision = (s.revision ?? 0) + 1
      await this.put(tx, s)
      // Own writes keep an unchanged claim usable. Concurrent evidence stays unacknowledged.
      if (unchanged) Object.assign(claim.snapshot, { threads: structuredClone(s.threads), revision: s.revision })
      return true
    })
  }
  /**
   * Retain CI for an exact candidate before its source-push webhook arrives. This is not a publication receipt.
   * With `lineage.hostOnly`, it also records the head as the host's own work on `lineage.parent`, so an
   * approval of that parent carries over to it.
   */
  async registerProspectivePush(claim: Claim, head: string, lineage?: { parent: string; hostOnly: boolean }): Promise<boolean> {
    invariant(/^[a-f\d]{40}$/i.test(head), 'the runtime registers the full commit SHA that the host push returned')
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s || s.status === 'terminal' || s.sourcePushOverflow || s.lease !== claim.token || s.leaseUntil <= this.clock()
        || s.generation !== claim.generation || (s.revision ?? 0) !== (claim.snapshot.revision ?? 0)) return false
      const heads = s.prospectivePush?.token === claim.token ? s.prospectivePush.heads : []
      if (!heads.includes(head)) {
        invariant(heads.length < 64, 'a pass registers one head for each host push, and the push budgets end a pass long before 64 pushes')
        heads.push(head)
      }
      s.prospectivePush = { token: claim.token, heads }
      if (lineage?.hostOnly && /^[a-f\d]{40}$/i.test(lineage.parent)) this.addHostHead(s, head, lineage.parent, true)
      s.revision = (s.revision ?? 0) + 1
      await this.put(tx, s)
      return true
    })
  }
  /**
   * Records that the host asks GitHub to update the PR's branch from `from` with its base, before it sends
   * the request. GitHub writes the merge commit and the response carries no SHA, so the `synchronize`
   * delivery that the host's own identity sends from `from` records the new head as the host's work. A
   * merges API call returns the commit: pass it as `head` to record it at once. Anything but a full commit
   * SHA records nothing, so the approval does not carry over.
   */
  async registerHostUpdate(repository: string, number: number, from: string, head?: string): Promise<void> {
    if (!/^[a-f\d]{40}$/i.test(from) || head !== undefined && !/^[a-f\d]{40}$/i.test(head)) return
    await this.transaction(async tx => {
      const s = await this.getIn(tx, repository.toLowerCase(), number)
      if (!s) return
      if (head) this.addHostHead(s, head, from)
      else s.hostUpdates = [...(s.hostUpdates ?? []).filter(entry => entry !== from), from].slice(-8)
      await this.put(tx, s)
    })
  }
  private addHostHead(s: Snapshot, head: string, parent: string, repair = false): void {
    if (s.hostHeads?.some(entry => entry.head === head)) return
    // The newest 64 are enough: each approval needs only the chain since it, and push budgets keep that short.
    s.hostHeads = [...s.hostHeads ?? [], { head, parent, ...repair && { repair: true as const } }].slice(-64)
  }
  /**
   * A webhook head move ends every pending update. Only the host's own move from a registered head carries an
   * approval. A probe's synthetic `synchronize` has no `before` and leaves the updates for the webhook.
   */
  private settleHostUpdate(s: Snapshot, payload: GitHubDelivery): void {
    const before = payload.before, after = payload.after ?? payload.pull_request?.head?.sha
    if (typeof before !== 'string') return
    const sender = payload.sender
    const own = String(sender?.type ?? '').toLowerCase() === 'bot' && this.activityAuthors.has(String(sender?.login ?? '').trim().toLowerCase())
    if (own && typeof after === 'string' && /^[a-f\d]{40}$/i.test(after) && s.hostUpdates?.includes(before)) this.addHostHead(s, after, before)
    delete s.hostUpdates
  }
  async release(claim: Claim): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s || s.lease !== claim.token) return false
      s.lease = null; s.leaseUntil = 0
      if (s.status !== 'terminal') s.status = 'ready'
      await this.put(tx, s); return true
    })
  }
  async renew(claim: Claim, leaseUntil: number): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s || s.lease !== claim.token || s.generation !== claim.generation || s.leaseUntil <= this.clock()) return false
      s.leaseUntil = leaseUntil
      await this.put(tx, s)
      return true
    })
  }
  /**
   * Records that a claimed pass started the model, with the exemption that let it run past
   * `budgets.dailyPasses`. It changes no evidence, so the claim stays current.
   */
  async recordModelPass(claim: Claim, exemption?: string): Promise<number | false>
  async recordModelPass(claim: Claim, exemption?: string, observed?: Pick<Snapshot, 'generation' | 'revision'>): Promise<number | false | 'changed'>
  async recordModelPass(claim: Claim, exemption?: string, observed?: Pick<Snapshot, 'generation' | 'revision'>): Promise<number | false | 'changed'> {
    if (this.budgets.dailyPasses === undefined) return false
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      const at = this.clock()
      if (!s || s.lease !== claim.token || s.leaseUntil <= at) return false
      if (observed && (s.generation !== observed.generation || (s.revision ?? 0) !== (observed.revision ?? 0))) return 'changed'
      s.dailyPassBudget = nextDailyPassBudget(s.dailyPassBudget, at, s.humanFeedbackGeneration, exemption)
      s.revision = (s.revision ?? 0) + 1
      await this.put(tx, s)
      Object.assign(claim.snapshot, { dailyPassBudget: structuredClone(s.dailyPassBudget), revision: s.revision })
      return at
    })
  }
  /**
   * Gives back the pass that `recordModelPass` counted at `at`, and its exemption, when the provider
   * failed the pass before it did any work. It changes no evidence, so the claim stays current.
   */
  async releaseModelPass(claim: Claim, at: number, exemption?: string): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s?.dailyPassBudget?.passes.includes(at)) return false
      s.dailyPassBudget = { ...s.dailyPassBudget, passes: s.dailyPassBudget.passes.filter(pass => pass !== at),
        exemptions: exemption ? s.dailyPassBudget.exemptions.filter(item => item !== exemption) : s.dailyPassBudget.exemptions }
      await this.put(tx, s)
      return true
    })
  }
  /** Checks the durable claim fence immediately before an irreversible provider action. */
  async isClaimCurrent(claim: Claim): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      return Boolean(s && s.lease === claim.token && s.generation === claim.generation &&
        (s.revision ?? 0) === (claim.snapshot.revision ?? 0) && s.leaseUntil > this.clock())
    })
  }
  /**
   * Whether this claim still holds the lease on its claimed head, with no source push since the claim.
   * Unrelated events can move the generation or revision; a pinned wait from `finish()` still accepts them.
   */
  async holdsClaimedHead(claim: Claim): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      const head = claim.snapshot.pr?.head?.sha
      return Boolean(s && head && s.status !== 'terminal' && s.lease === claim.token && s.leaseUntil > this.clock()
        && s.pr?.head?.sha === head && !s.sourcePushOverflow
        && (s.sourcePushHead === claim.snapshot.sourcePushHead || s.sourcePushHead === head)
        && !s.sourcePushHeads?.some(pushed => pushed !== head))
    })
  }
  /**
   * Finishes a claimed pass. A `wait` without `headSha` binds to the claimed head and requires
   * unchanged evidence. A wait with `headSha`, such as the head of a repair push, keeps later events
   * unhandled, so `waitsToEvaluate()` returns the PR and the host decides whether they need work.
   */
  async finish(claim: Claim, result: { text: string; retry?: boolean; terminal?: boolean; progress?: ProgressOutcome; verifiedPushHeads?: readonly string[]; wait?: Omit<PullRequestWait, 'headSha'> & { headSha?: string } }): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, claim.snapshot.repository, claim.snapshot.number)
      if (!s || s.lease !== claim.token || s.leaseUntil <= this.clock()) return false
      // A push reached GitHub even when the evidence below rejects its wait, so it always counts.
      this.recordReviewPush(s, claim, result.progress)
      const pinnedHead = result.wait?.headSha
      if (result.wait && pinnedHead) {
        invariant(!result.retry && !result.terminal, 'the runtime builds each pass result, so a wait has no retry or terminal')
        invariant(!result.verifiedPushHeads || result.progress?.kind === 'verified' && result.progress.evidence === `push:${pinnedHead}`, 'the runtime builds each pass result, so it sets verified push heads only with their push receipt')
        const pushed = new Set([pinnedHead, ...result.verifiedPushHeads ?? []])
        const published = new Set([claim.snapshot.pr?.head?.sha, ...pushed])
        // Generation changes must not discard a pinned wait: feedback and terminal
        // CI stay dirty via handled below, and the host evaluates them against the
        // pass's saved evidence. Only the publication/head fence rejects the wait.
        // Synchronize can lag several successful pushes. Accept only this pass's
        // verified publication chain, and fence a different source push even
        // while the PR snapshot still exposes its original head.
        if (s.status === 'terminal' || s.sourcePushOverflow || !published.has(s.pr?.head?.sha)
          || s.sourcePushHead !== claim.snapshot.sourcePushHead && !pushed.has(s.sourcePushHead ?? "")
          || s.sourcePushHeads?.some(head => !pushed.has(head))) {
          s.lease = null; s.leaseUntil = 0
          if (s.status !== 'terminal') { s.status = 'ready'; s.nextAt = 0 }
          this.recordRejectedProgress(s, claim, result.progress)
          await this.put(tx, s)
          return false
        }
        s.wait = parseWait({ ...result.wait, headSha: pinnedHead })
        s.lease = null; s.leaseUntil = 0; s.lastResult = result.text
        this.recordProgress(s, claim, result.progress)
        s.status = 'waiting'; s.handled = Math.max(s.handled, claim.generation); s.reasons = s.generation > claim.generation ? s.reasons : []
        s.revision = (s.revision ?? 0) + 1
        await this.put(tx, s)
        const ownSynchronize = s.generation === claim.generation + 1
          && pinnedHead !== claim.snapshot.pr?.head?.sha && s.pr?.head?.sha === pinnedHead
          && s.reasons.includes('pull_request:synchronize')
          && s.reasons.every(reason => reason === 'pull_request:synchronize' || claim.snapshot.reasons.includes(reason))
        if (s.generation === claim.generation || ownSynchronize) await this.enqueueStatusResult(tx, s, claim, pinnedHead)
        return true
      }
      if (result.wait) {
        invariant(!result.retry && !result.terminal, 'the runtime builds each pass result, so a wait has no retry or terminal')
        if (s.status === 'terminal' || !s.pr?.head?.sha || s.pr.head.sha !== claim.snapshot.pr?.head?.sha
          || s.generation !== claim.generation || (s.revision ?? 0) !== (claim.snapshot.revision ?? 0)) {
          s.lease = null; s.leaseUntil = 0
          if (s.status !== 'terminal') { s.status = 'ready'; s.nextAt = 0 }
          this.recordRejectedProgress(s, claim, result.progress)
          await this.put(tx, s)
          return false
        }
        s.wait = parseWait({ ...result.wait, headSha: s.pr.head.sha })
        s.revision = (s.revision ?? 0) + 1
      }
      delete s.recoveryHead
      const head = s.pr?.head?.sha
      this.recordProgress(s, claim, result.progress)
      s.lease = null; s.leaseUntil = 0; s.lastResult = result.text
      if (s.status === 'terminal' || result.terminal && s.generation === claim.generation) { s.status = 'terminal'; s.handled = s.generation }
      else if (s.generation !== claim.generation) { s.status = 'ready'; s.handled = Math.max(s.handled, claim.generation); s.nextAt = 0 }
      else if (result.retry) {
        s.attempts++
        // Escalate the delay, not a permanent dead end. A new event resets
        // this retry delay and still preempts the unchanged generation.
        s.status = 'ready'; s.nextAt = this.clock() + Math.min(30 * 60_000, 60_000 * 2 ** Math.min(s.attempts, 5))
      }
      else { s.status = 'waiting'; s.handled = s.generation; s.reasons = [] }
      if (s.status !== 'terminal' && s.progressBudget?.exhausted && s.progressBudget.head === head) {
        s.status = 'waiting'; s.nextAt = 0; s.reasons = ['no-progress-budget-exhausted']
        const due = (s.progressBudget.exhaustedAt ?? this.clock()) + progressCooldownMs
        if (s.wait) s.wait.retryAt = Math.min(s.wait.retryAt ?? due, due)
      }
      await this.put(tx, s)
      if (s.generation === claim.generation) await this.enqueueStatusResult(tx, s, claim)
      return true
    })
  }
  /**
   * A wait rejected by new evidence still used its pass. Checks and bot reviews arrive during most
   * passes, so the pass counts unless a person commented after the claim: the next pass answers them.
   */
  private recordRejectedProgress(s: Snapshot, claim: Claim, progress: ProgressOutcome | undefined): void {
    if ((s.humanFeedbackGeneration ?? 0) <= claim.generation) this.recordProgress(s, claim, progress)
  }
  /**
   * An exhausted head gets one more pass for new evidence that a pass can act on: a new merge
   * conflict, or new bot feedback. Each kind is granted once per head. A person's feedback resets the budget instead.
   */
  private grantProgress(s: Snapshot, grant: ProgressGrant): void {
    const budget = s.progressBudget
    if (!budget?.exhausted || budget.head !== s.pr?.head?.sha || budget.grants?.includes(grant)) return
    s.progressBudget = { ...budget, count: budget.limit - 1, exhausted: false, resetReason: grant, grants: [...budget.grants ?? [], grant] }
  }
  private recordReviewPush(s: Snapshot, claim: Claim, progress: ProgressOutcome | undefined): void {
    const limit = this.budgets.reviewPushes
    if (limit === undefined) return
    const head = claim.snapshot.pr?.head?.sha
    const rounds = this.budgets.minorReviewRounds
    if (rounds !== undefined && claim.automatedReview && head) s.reviewPushBudget = nextMinorReviewRound(s.reviewPushBudget, limit, rounds, claim.automatedReview, head)
    if (!progress || progress.kind === 'no-progress' && (s.reviewPushBudget?.count ?? 0) < limit) return
    s.reviewPushBudget = nextReviewPushBudget(s.reviewPushBudget, limit, progress, head)
  }
  private recordProgress(s: Snapshot, claim: Claim, progress: ProgressOutcome | undefined): void {
    const head = s.pr?.head?.sha
    if (progress?.kind === 'verified') requireEvidence(progress.evidence)
    const previous = s.progressBudget?.head === head ? s.progressBudget : undefined
    const limit = previous?.limit ?? this.budgets.noProgress
    if (progress && head && head === claim.snapshot.pr?.head?.sha && limit !== undefined) {
      const creditedEvidence = previous?.creditedEvidence ?? []
      const verified = progress.kind === 'verified' && !creditedEvidence.includes(progress.evidence)
      const count = verified ? 0 : (previous?.count ?? 0) + 1
      // A main repair gates every PR that inherits the base's failures, so only the daily pass budget caps it.
      s.progressBudget = { head, limit, count, exhausted: count >= limit && !this.isMainRepair(s.pr),
        ...count >= limit ? { exhaustedAt: previous?.exhausted ? previous.exhaustedAt : this.clock() } : {},
        evidence: verified ? progress.evidence : previous?.evidence,
        creditedEvidence: verified ? [...creditedEvidence, progress.evidence] : creditedEvidence,
        resetReason: previous?.resetReason, ...(previous?.grants ? { grants: previous.grants } : {}) }
    }
  }
  /** Waiting PRs that received events since the host last evaluated their wait. */
  async waitsToEvaluate(includeExternal = false, includeIdle = false): Promise<Snapshot[]> {
    if (!this.repositories.length) return []
    const repositories = this.repositoryFilter()
    const rows = await this.read(`SELECT repository, number, value FROM ${this.tables.pullRequests} WHERE scope=? AND ${repositories.sql}
      AND waiting=1 AND status<>'terminal' AND lease IS NULL ${includeExternal || includeIdle ? '' : 'AND generation>handled'} ORDER BY dirty_at, number`, [this.scope, ...repositories.args])
    return rows.flatMap(row => this.parseRow(row, value => this.cleanSnapshot(parseSnapshot(value))) ?? []).filter(snapshot => snapshot.generation > snapshot.handled || includeExternal && (snapshot.wait?.wake || snapshot.wait?.retryAt !== undefined) || includeIdle && !snapshot.wait?.wake)
  }
  /** Records that the host evaluated a wait's new events and the wait still holds. */
  async acknowledgeWait(observed: Snapshot, signal?: AbortSignal): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, observed.repository, observed.number)
      if (!s?.wait || s.lease || s.status === 'terminal' || s.generation !== observed.generation
        || (s.revision ?? 0) !== (observed.revision ?? 0)) return false
      s.handled = s.generation; s.reasons = []
      await this.put(tx, s)
      await this.enqueueStatusResult(tx, s, undefined, s.wait.headSha)
      return true
    }, signal)
  }
  /** Re-evaluate structured evidence outside an Agent invocation before calling this method. */
  async wake(observed: Snapshot, evidenceKey: string, options: { recovery?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
    return await this.transaction(async tx => {
      const s = await this.getIn(tx, observed.repository, observed.number)
      if (!s?.wait || s.lease || s.status === 'terminal' || s.generation !== observed.generation
        || (s.revision ?? 0) !== (observed.revision ?? 0) || s.pr?.head?.sha !== observed.pr?.head?.sha) return false
      parseWait({ ...s.wait, evidenceKey })
      if (s.wait.evidenceKey === evidenceKey) return false
      const budget = s.progressBudget
      if (budget?.exhausted && budget.head === s.pr?.head?.sha && this.clock() - (budget.exhaustedAt ?? 0) >= progressCooldownMs) {
        s.progressBudget = { ...budget, count: budget.limit - 1, exhausted: false, exhaustedAt: undefined, resetReason: 'cooldown' }
      }
      if (options.recovery) { s.recoveryHead = s.pr?.head?.sha; s.refresh = true }
      else delete s.recoveryHead
      delete s.wait
      this.dirty(s, 'wait:evidence-changed')
      await this.put(tx, s)
      return true
    }, options.signal)
  }
  /**
   * Frees every lease in this scope at startup and returns how many were held. Call it only when one
   * process owns the scope: a pass cannot survive a restart, so its lease only delays the PR.
   */
  async releaseLeases(): Promise<number> {
    return await this.transaction(async tx => {
      const rows = await tx.execute(`SELECT repository, number FROM ${this.tables.pullRequests} WHERE scope=? AND lease IS NOT NULL`, [this.scope])
      let released = 0
      for (const row of rows) {
        const s = await this.getRowIn(tx, row)
        if (!s?.lease) continue
        s.lease = null; s.leaseUntil = 0
        if (s.status !== 'terminal') s.status = s.wait ? 'waiting' : 'ready'
        await this.put(tx, s)
        released++
      }
      return released
    })
  }
  async recoverLeases(signal?: AbortSignal): Promise<void> {
    // Only expired leases are recoverable, including when other processes share the database.
    await this.transaction(async tx => {
      signal?.throwIfAborted()
      const now = this.clock()
      const rows = await tx.execute(`SELECT repository, number FROM ${this.tables.pullRequests} WHERE scope=? AND lease IS NOT NULL AND lease_until<=?`, [this.scope, now])
      for (const row of rows) {
        const s = await this.getRowIn(tx, row)
        signal?.throwIfAborted()
        if (!s?.lease || s.leaseUntil > now) continue
        s.lease = null; s.leaseUntil = 0
        if (s.status !== 'terminal') s.status = 'ready'
        await this.put(tx, s)
      }
      signal?.throwIfAborted()
    })
  }
  async summary(): Promise<GitHubInboxSummary[]> {
    if (!this.repositories.length) return []
    const repositories = this.repositoryFilter()
    // `+parent.number` keeps SQLite on the refs index; ordering by the primary key scanned every PR value.
    const rows = await this.read(`SELECT p.repository, p.number, p.summary, p.state, p.dirty_at, (SELECT parent.number FROM ${this.tables.pullRequests} parent
      WHERE parent.scope=p.scope AND parent.repository=p.repository AND parent.number<>p.number
        AND parent.state='open' AND parent.head_ref=p.base_ref
        AND json_extract(CASE WHEN json_valid(parent.value) THEN parent.value ELSE '{}' END, '$.pr.head.repo.full_name') = COALESCE(json_extract(CASE WHEN json_valid(p.value) THEN p.value ELSE '{}' END, '$.pr.base.repo.full_name'), p.repository) COLLATE NOCASE ORDER BY +parent.number LIMIT 1) AS stack_parent
      FROM ${this.tables.pullRequests} p WHERE p.scope=? AND p.${repositories.sql} ORDER BY p.repository, p.number`, [this.scope, ...repositories.args])
    return rows.flatMap(row => {
      const parsed = this.parseRow(row, parseSummary, 'summary')
      if (!parsed) return []
      const summary = { ...parsed, state: stringValue(row.state), dirtyAt: Number(row.dirty_at) }
      if (this.claimStackChildren || summary.status !== 'ready' || !summary.dirty || row.stack_parent === null || row.stack_parent === undefined) return summary
      return { ...summary, stackBlocked: true, stackParent: { number: Number(row.stack_parent), state: 'open' } }
    })
  }
  /** The open, unleased PR that a reconciliation probe checked longest ago, with that probe time. */
  async nextProbe(): Promise<{ repository: string; number: number; probedAt: number } | undefined> {
    if (!this.repositories.length) return undefined
    const repositories = this.repositoryFilter()
    const [row] = await this.read(`SELECT p.repository AS repository, p.number AS number, COALESCE(CAST(m.value AS INTEGER), 0) AS probed_at
      FROM ${this.tables.pullRequests} p LEFT JOIN ${this.tables.meta} m ON m.scope=p.scope AND m.key=('snapshot-probe:' || p.repository || ':' || p.number)
      WHERE p.scope=? AND p.${repositories.sql} AND p.lease IS NULL AND p.status<>'terminal'
      ORDER BY probed_at, p.repository, p.number LIMIT 1`, [this.scope, ...repositories.args])
    return row ? { repository: stringValue(row.repository), number: Number(row.number), probedAt: Number(row.probed_at) } : undefined
  }
  /**
   * Copies a pre-Agent-State inbox file once: snapshots, metadata except probe schedules, and
   * delivery IDs from the last 30 days. Leases are cleared, so stop the old process first.
   * The source file is opened read-only and left unchanged.
   */
  async importLegacyFile(path: string): Promise<{ imported: boolean; snapshots: number; skipped: number; deliveries: number }> {
    const { existsSync } = await import('node:fs')
    if (await this.meta('legacy-import:v1') !== undefined || !existsSync(path)) return { imported: false, snapshots: 0, skipped: 0, deliveries: 0 }
    const { DatabaseSync } = await import('node:sqlite')
    const source = new DatabaseSync(path, { readOnly: true })
    try {
      const tables = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => stringValue(row.name)))
      const requiredTables = ['pr_snapshots', 'deliveries', 'inbox_meta']
      if (!requiredTables.every(table => tables.has(table))) return { imported: false, snapshots: 0, skipped: 0, deliveries: 0 }
      const snapshots = source.prepare('SELECT value FROM pr_snapshots').all()
      const meta = source.prepare('SELECT key, value FROM inbox_meta').all()
      const deliveries = source.prepare(`SELECT id, event, received FROM deliveries WHERE received >= ${this.clock() - 30 * 24 * 60 * 60_000}`).all()
      return await this.transaction(async tx => {
        if (await this.metaIn(tx, 'legacy-import:v1') !== undefined) return { imported: false, snapshots: 0, skipped: 0, deliveries: 0 }
        let imported = 0, skipped = 0
        for (const row of snapshots) {
          const snapshot = legacySnapshot(JSON.parse(stringValue(row.value)))
          if (!snapshot || !this.repositories.includes(snapshot.repository)) { skipped++; continue }
          const existing = await this.getIn(tx, snapshot.repository, snapshot.number)
          if (existing && (existing.lease !== null || existing.generation >= snapshot.generation)) { skipped++; continue }
          await this.put(tx, snapshot); imported++
        }
        for (const row of meta) {
          const key = stringValue(row.key)
          if (key.startsWith('snapshot-probe:') || key === 'snapshot-reconcile-next') continue
          // Destination metadata is authoritative when both files contain a key.
          // Preserve newer durable evidence during the one-shot migration.
          await tx.execute(`INSERT OR IGNORE INTO ${this.tables.meta} (scope, key, value) VALUES (?,?,?)`, [this.scope, key, stringValue(row.value)])
        }
        for (const row of deliveries) {
          await tx.execute(`INSERT OR IGNORE INTO ${this.tables.deliveries} (scope, id, event, received, payload, result) VALUES (?,?,?,?,NULL,NULL)`,
            [this.scope, stringValue(row.id), row.event === null ? null : stringValue(row.event), Number(row.received)])
        }
        const result = { imported: true, snapshots: imported, skipped, deliveries: deliveries.length }
        await this.setMetaIn(tx, 'legacy-import:v1', { at: new Date(this.clock()).toISOString(), source: path, ...result })
        return result
      })
    }
    finally {
      source.close()
    }
  }
  /** Drops delivery payloads after `payloadMs` and delivery IDs after `idMs`. Recent IDs still deduplicate redeliveries. */
  async pruneDeliveries({ payloadMs = 864e5, idMs = 6048e5, signal }: { payloadMs?: number; idMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    const now = this.clock()
    // CI metadata and full logs share the delivery payload retention window.
    // Entries written before timestamps were introduced are expired too.
    await this.transaction(async tx => {
      signal?.throwIfAborted()
      const meta = this.tables.meta, evidenceKeys = `key>='${ciEvidencePrefix}' AND key<'ci-evidence:v1;'`
      // Entries written before fetch-time rows existed are read once here to add their row; the rest have no fetch time.
      const unindexed = `scope=? AND ${evidenceKeys} AND NOT EXISTS (SELECT 1 FROM ${meta} WHERE scope=evidence.scope
        AND key='${ciEvidenceAtPrefix}' || substr(evidence.key, ${ciEvidencePrefix.length + 1}))`
      await tx.execute(`INSERT INTO ${meta} (scope, key, value) SELECT scope, '${ciEvidenceAtPrefix}' || substr(key, ${ciEvidencePrefix.length + 1}),
        json_extract(value, '$.fetchedAt') FROM ${meta} AS evidence WHERE ${unindexed} AND json_valid(value) AND json_type(value)='object'
        AND json_type(value, '$.fetchedAt') IN ('integer', 'real')`, [this.scope])
      await tx.execute(`DELETE FROM ${meta} AS evidence WHERE ${unindexed}`, [this.scope])
      const expiredAt = `key>='${ciEvidenceAtPrefix}' AND key<'ci-evidence-at:v1;' AND CAST(value AS REAL)<?`
      await tx.execute(`DELETE FROM ${meta} WHERE scope=? AND key IN (SELECT '${ciEvidencePrefix}' || substr(key, ${ciEvidenceAtPrefix.length + 1})
        FROM ${meta} WHERE scope=? AND ${expiredAt})`, [this.scope, this.scope, now - payloadMs])
      await tx.execute(`DELETE FROM ${meta} WHERE scope=? AND ${expiredAt}`, [this.scope, now - payloadMs])
      signal?.throwIfAborted()
      await tx.execute(`DELETE FROM ${this.tables.deliveries} WHERE scope=? AND received<?`, [this.scope, now - idMs])
      signal?.throwIfAborted()
      // Only an insert writes a payload, stamped with the clock, so rows below the last cutoff
      // hold none. Scanning them all again visited every week-old delivery each hour.
      const cutoff = now - payloadMs
      const prunedBefore = await this.metaIn(tx, 'deliveries-payload-pruned-before')
      const from = isRuntimeNumber(prunedBefore) && prunedBefore <= cutoff ? prunedBefore : 0
      await tx.execute(`UPDATE ${this.tables.deliveries} SET payload=NULL WHERE scope=? AND received>=? AND received<? AND payload IS NOT NULL`, [this.scope, from, cutoff])
      await this.setMetaIn(tx, 'deliveries-payload-pruned-before', cutoff)
      signal?.throwIfAborted()
    })
  }
}
