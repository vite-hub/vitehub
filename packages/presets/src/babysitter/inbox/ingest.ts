/**
 * Batched GitHub webhook ingestion inside one inbox SQLite transaction.
 *
 * Owns delivery deduplication, indexed pull request matching, snapshot mutation,
 * and batched persistence for concurrent webhook bursts. Preserves FIFO delivery
 * order, event freshness, terminal side effects, and per-delivery abort isolation.
 * Does not own transaction scheduling, webhook authentication, or schema migration.
 */
import { createHash } from 'node:crypto'
import type { GitHubPullRequestFilter } from '@vite-hub/agent/channels'
import { isRuntimeString } from '../../internal/runtime-type.ts'
import { isBabysitterCheckRun } from '../check-run.ts'
import { matchesBabysitterPullRequestFilter } from '../pull-request-filter.ts'
import { hasRepository } from '../repositories.ts'
import { checksStillRunning } from '../wait.ts'
import type { ProgressGrant } from './budgets.ts'
import { readSnapshotRows, snapshotBatchSize, type PullRequestInboxExecutor, type PullRequestInboxRow } from './storage.ts'
import type { GitHubInboxDeliveryResult, Snapshot } from './store.ts'
import type { GitHubDelivery, GitHubEvidence, GitHubPullRequestRecord, SnapshotPatch } from './types.ts'

export const maxIngestBatchSize = 64

export type IngestMarks = { parsed: number; transaction: number; persist: number }

export interface IngestDelivery {
  id: string
  event: string
  payload: GitHubDelivery
  signal?: AbortSignal
  marks?: IngestMarks
}

export interface PendingIngest extends IngestDelivery {
  resolve: (result: GitHubInboxDeliveryResult) => void
  reject: (error: unknown) => void
}

export type IngestBatchOutcome =
  | { aborted: true; error: unknown }
  | { aborted: false; result: GitHubInboxDeliveryResult }

export interface IngestBatchContext {
  tx: PullRequestInboxExecutor
  scope: string
  tables: { pullRequests: string; deliveries: string }
  repositories: readonly string[]
  filter?: GitHubPullRequestFilter
  activityAuthors: ReadonlySet<string>
  activityAppId?: number
  clock(): number
  ownsComment(comment: GitHubEvidence | undefined): boolean
  isFeedback(comment: GitHubEvidence | undefined): boolean
  isOutcomeComment(comment: GitHubEvidence | undefined): boolean
  cleanReviewComments(snapshot: Snapshot): void
  readSnapshotRow(tx: PullRequestInboxExecutor, repository: string, number: number): Promise<PullRequestInboxRow | undefined>
  decodeSnapshot(row: PullRequestInboxRow): Snapshot
  put(tx: PullRequestInboxExecutor, snapshot: Snapshot, prior: PullRequestInboxRow | null): Promise<void>
  empty(repository: string, number: number): Snapshot
  filterContext(repository: string, pr: GitHubPullRequestRecord | null): ReturnType<typeof import('./store.ts').pullRequestFilterContext>
  updatePr(snapshot: Snapshot, pr: GitHubPullRequestRecord, ownChanges?: GitHubDelivery['changes']): boolean
  settleHostUpdate(snapshot: Snapshot, payload: GitHubDelivery): void
  grantProgress(snapshot: Snapshot, grant: ProgressGrant): void
  dirty(snapshot: Snapshot, reason: string): void
  eligible(repository: string, pr: GitHubPullRequestRecord | null, snapshot?: Pick<Snapshot, 'reviews' | 'hostHeads'>): boolean
  reportInvalidRow(repository: string, number: number, error: unknown): void
}

const supportedIngestEvents = new Set(['pull_request', 'issue_comment', 'pull_request_review', 'pull_request_review_comment', 'pull_request_review_thread', 'check_run', 'check_suite', 'workflow_run', 'status', 'push'])
const supportedPullRequestActions = new Set(['opened', 'synchronize', 'reopened', 'closed', 'edited', 'ready_for_review', 'converted_to_draft', 'labeled', 'unlabeled', 'enqueued', 'dequeued'])
const pendingCheckStates = new Set(['queued', 'in_progress', 'pending', 'waiting', 'requested', 'rerequested', 'created'])

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const stamp = (value: GitHubEvidence) => Date.parse(value.updated_at ?? value.updatedAt ?? value.submitted_at ?? value.completed_at ?? value.started_at ?? value.created_at ?? '') || 0
const stringValue = (value: unknown): string => isRuntimeString(value) ? value : String(value)

/** Whether two copies of a comment, review or commit status on one commit say the same. Webhooks write a review state in lower case and REST in upper case. */
export function saysTheSame(left: GitHubEvidence, right: GitHubEvidence): boolean {
  return left.id === right.id && left.sha === right.sha && (left.body ?? '') === (right.body ?? '') && String(left.state).toLowerCase() === String(right.state).toLowerCase()
}
const standing = ['author_association', 'user', 'performed_via_github_app', 'submitted_at', 'updated_at'] as const
function withStanding(old: GitHubEvidence, item: GitHubEvidence): GitHubEvidence {
  const fields = item.path === undefined ? [...standing, 'commit_id'] : standing
  const reported = fields.filter(field => item[field] !== undefined && (item[field] ?? null) !== (old[field] ?? null))
  return { ...old, ...Object.fromEntries(reported.map(field => [field, item[field]])) }
}
export function isPerson(actor: GitHubEvidence['user'], activityAuthors: ReadonlySet<string>): boolean {
  return String(actor?.type ?? '').toLowerCase() === 'user' && !activityAuthors.has(String(actor?.login ?? '').toLowerCase())
}

/**
 * Applies a read of GitHub to a snapshot. An item that says the same as its stored copy keeps that wording, because
 * saved assessments hash it and REST words some fields unlike webhooks. Who it counts for always comes from the read,
 * and so does a review's commit; GitHub moves the commit of a comment on a line, so that one stays. After a new head
 * only the review state keeps its wording. A person's item that a complete snapshot lacks counts as if its webhook had
 * arrived. `clean` drops the Babysitter's own comments; threads that differ only by those keep their stored copy too.
 * Only webhooks report check suites and workflow runs, so a partial read keeps those of this head and a full read drops them.
 */
export function applyRead(stored: Snapshot, patch: SnapshotPatch, activityAuthors: ReadonlySet<string>, clean: (snapshot: Snapshot) => Snapshot): Snapshot {
  const next: Snapshot = { ...stored, ...patch }
  const head = next.pr?.head?.sha
  const sameHead = stored.pr?.head?.sha === head
  for (const kind of ['comments', 'reviews', 'reviewComments', 'statuses'] as const) {
    const read = patch[kind]
    if (!read) continue
    next[kind] = Object.fromEntries(Object.entries(read).map(([key, item]) => {
      const old = Object.hasOwn(stored[kind], key) ? stored[kind][key] : undefined
      if (kind === 'reviewComments' && patch.hydrated && !stored.hydrated) return [key, item]
      if (old && saysTheSame(old, item)) return [key, sameHead ? withStanding(old, item) : { ...item, ...old.state === undefined ? {} : { state: old.state } }]
      if (stored.hydrated && kind !== 'statuses' && isPerson(item.user ?? item.author, activityAuthors)) next.humanFeedbackGeneration = stored.generation
      return [key, item]
    }))
  }
  if (patch.checks && !patch.hydrated) {
    const suites = Object.entries(stored.checks).filter(([key, check]) => !key.startsWith('check_run:') && check.head_sha === head)
    next.checks = { ...Object.fromEntries(suites), ...patch.checks }
  }
  clean(next)
  const known = clean({ ...stored, ownedReviewCommentIds: next.ownedReviewCommentIds })
  if (JSON.stringify(known.threads) === JSON.stringify(next.threads)) next.threads = stored.threads
  return next
}

export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

export async function executeIngestBatch(batch: IngestDelivery[], context: IngestBatchContext): Promise<IngestBatchOutcome[]> {
  const { tx, scope, tables: t } = context
  const txStarted = performance.now()
  for (const item of batch) if (item.marks) item.marks.transaction = txStarted
  const uniqueIds = [...new Set(batch.filter(item => !item.signal?.aborted).map(item => item.id))]
  const existingIds = new Set<string>()
  if (uniqueIds.length) {
    const placeholders = uniqueIds.map(() => '?').join(',')
    const rows = await tx.execute(`SELECT id FROM ${t.deliveries} WHERE scope=? AND id IN (${placeholders})`, [scope, ...uniqueIds])
    for (const row of rows) existingIds.add(stringValue(row.id))
  }
  const snapshotKey = (repository: string, number: number) => `${repository}\0${number}`
  const snapshots = new Map<string, Snapshot | undefined>()
  const prior = new Map<string, PullRequestInboxRow | null>()
  const invalidKeys = new Set<string>()
  const dirtyKeys = new Set<string>()
  const modifiedKeys = new Set<string>()
  const headMatches = new Map<string, number[]>()
  const refMatches = new Map<string, number[]>()
  const pendingMatches = new Map<string, number[]>()
  const pendingDeliveries: Array<[string, string, string, number, string | null, string]> = []
  const pendingMarks: IngestMarks[] = []
  const matchesPendingHead = (s: Snapshot, sha: string, now: number) =>
    s.wait?.headSha === sha || Boolean(s.lease && s.leaseUntil > now && (s.sourcePushHeads?.includes(sha) || s.prospectivePush?.token === s.lease && s.prospectivePush.heads.includes(sha)))
  const lookupHead = async (repository: string, sha: string): Promise<number[]> => {
    const cacheKey = `${repository}\0${sha}`
    let rows = headMatches.get(cacheKey)
    if (!rows) {
      const found = await tx.execute(`SELECT number FROM ${t.pullRequests} WHERE scope=? AND repository=? AND state='open' AND head_sha=?`, [scope, repository, sha])
      rows = found.map(row => Number(row.number))
      headMatches.set(cacheKey, rows)
    }
    return rows
  }
  const lookupRef = async (repository: string, ref: string): Promise<number[]> => {
    const cacheKey = `${repository}\0${ref}`
    let rows = refMatches.get(cacheKey)
    if (!rows) {
      const found = await tx.execute(`SELECT number FROM ${t.pullRequests} WHERE scope=? AND repository=? AND state='open' AND head_ref=?
        UNION ALL SELECT number FROM ${t.pullRequests} WHERE scope=? AND repository=? AND state='open' AND base_ref=?`, [scope, repository, ref, scope, repository, ref])
      rows = found.map(row => Number(row.number))
      refMatches.set(cacheKey, rows)
    }
    return rows
  }
  const lookupPending = async (repository: string, sha: string, now: number): Promise<number[]> => {
    const cacheKey = `${repository}\0${sha}`
    let rows = pendingMatches.get(cacheKey)
    if (!rows) {
      const found = await tx.execute(`SELECT number FROM ${t.pullRequests} INDEXED BY ${t.pullRequests}_wait_head
        WHERE scope=? AND repository=? AND state='open' AND wait_head IS NOT NULL AND wait_head=? AND (waiting=1 OR lease IS NOT NULL)
        UNION ALL
        SELECT number FROM ${t.pullRequests} INDEXED BY ${t.pullRequests}_lease
        WHERE scope=? AND lease IS NOT NULL AND lease_until>? AND repository=? AND state='open' AND lease_heads IS NOT NULL
          AND EXISTS (SELECT 1 FROM json_each(lease_heads) WHERE value=?)`, [scope, repository, sha, scope, now, repository, sha])
      rows = found.map(row => Number(row.number))
      pendingMatches.set(cacheKey, rows)
    }
    return rows
  }
  const outcomes: IngestBatchOutcome[] = []
  for (const item of batch) {
    if (item.signal?.aborted) {
      outcomes.push({ aborted: true, error: abortReason(item.signal) })
      continue
    }
    const { id, event, payload, marks } = item
    if (existingIds.has(id)) {
      outcomes.push({ aborted: false, result: { accepted: true, duplicate: true, queued: [], updated: [] } })
      continue
    }
    const repository = String(payload.repository?.full_name ?? '').toLowerCase()
    const queued: number[] = []
    const updated: number[] = []
    const finish = (reason?: string): GitHubInboxDeliveryResult => {
      const result: GitHubInboxDeliveryResult = { accepted: true, queued, updated }
      if (reason) Object.assign(result, { ignored: true, reason })
      existingIds.add(id)
      pendingDeliveries.push([scope, id, event, context.clock(), null, JSON.stringify(result)])
      if (marks) pendingMarks.push(marks)
      return result
    }
    if (!hasRepository(context.repositories, repository)) { outcomes.push({ aborted: false, result: finish('repository not configured') }); continue }
    const commentBody = String(payload.comment?.body ?? '')
    const marked = commentBody.startsWith('<!-- vitehub-agent-activity:')
    const repairMarked = commentBody.startsWith('<!-- vitehub-babysitter-repair:')
    const activity = marked && context.ownsComment(payload.comment)
    if (event === 'issue_comment' && !payload.issue?.pull_request) { outcomes.push({ aborted: false, result: finish('issue is not a PR') }); continue }
    if (event === 'issue_comment' && !activity && !context.isFeedback(payload.comment)) { outcomes.push({ aborted: false, result: finish('irrelevant comment') }); continue }
    if (!supportedIngestEvents.has(event)) { outcomes.push({ aborted: false, result: finish('irrelevant event') }); continue }
    if (event === 'pull_request' && !supportedPullRequestActions.has(payload.action ?? '')) { outcomes.push({ aborted: false, result: finish('irrelevant PR action') }); continue }
    if (event === 'pull_request_review_thread' && (!['resolved', 'unresolved'].includes(payload.action ?? '') || !payload.thread?.node_id)) { outcomes.push({ aborted: false, result: finish('irrelevant review thread action') }); continue }
    if (event === 'check_run' && isBabysitterCheckRun(payload.check_run)) { outcomes.push({ aborted: false, result: finish('own check run') }); continue }
    if (event === 'check_suite' && context.activityAppId !== undefined && payload.check_suite?.app?.id === context.activityAppId) { outcomes.push({ aborted: false, result: finish('own check suite') }); continue }
    const check = payload.check_run ?? payload.check_suite ?? payload.workflow_run
    const sha = check?.head_sha ?? (event === 'status' ? payload.sha : event === 'push' ? payload.after : undefined)
    const numbers = new Set<number>()
    const direct = payload.pull_request?.number ?? (payload.issue?.pull_request ? payload.issue.number : undefined)
    if (direct) numbers.add(direct)
    for (const pr of check?.pull_requests ?? []) if (pr.number) numbers.add(pr.number)
    const pushedRef = event === 'push' && isRuntimeString(payload.ref) && payload.ref.startsWith('refs/heads/') ? payload.ref.slice('refs/heads/'.length) : null
    const now = context.clock()
    if (sha) {
      for (const number of await lookupHead(repository, sha)) {
        const cached = snapshots.get(snapshotKey(repository, number))
        if (!cached || cached.pr?.state === 'open' && cached.pr.head?.sha === sha) numbers.add(number)
      }
    }
    if (pushedRef !== null) {
      for (const number of await lookupRef(repository, pushedRef)) {
        const cached = snapshots.get(snapshotKey(repository, number))
        if (!cached || cached.pr?.state === 'open' && (cached.pr.base?.ref === pushedRef || cached.pr.head?.ref === pushedRef)) numbers.add(number)
      }
    }
    if (sha && (check || event === 'status')) {
      for (const number of await lookupPending(repository, sha, now)) {
        const cached = snapshots.get(snapshotKey(repository, number))
        if (!cached || cached.pr?.state === 'open' && matchesPendingHead(cached, sha, now)) numbers.add(number)
      }
    }
    if (sha || pushedRef !== null) {
      for (const key of modifiedKeys) {
        const cached = snapshots.get(key)
        if (!cached || cached.repository !== repository || cached.pr?.state !== 'open') continue
        if (sha && cached.pr.head?.sha === sha
          || pushedRef !== null && (cached.pr.base?.ref === pushedRef || cached.pr.head?.ref === pushedRef)
          || sha && (check || event === 'status') && matchesPendingHead(cached, sha, now)) {
          numbers.add(cached.number)
        }
      }
    }
    const ordered = [...numbers]
    let rows: Map<number, PullRequestInboxRow> | undefined
    for (const [index, number] of ordered.entries()) {
      if (ordered.length > 1 && index % snapshotBatchSize === 0) {
        const missing = ordered.slice(index, index + snapshotBatchSize).filter(n => {
          const key = snapshotKey(repository, n)
          return !snapshots.has(key) && !invalidKeys.has(key)
        })
        rows = undefined
        if (missing.length > 1) {
          try { rows = await readSnapshotRows(tx, t.pullRequests, scope, repository, missing) }
          catch (error) {
            if (!(error instanceof Error && /(?:response|result).*too large/i.test(error.message))) throw error
          }
        }
      }
      const key = snapshotKey(repository, number)
      if (invalidKeys.has(key)) continue
      if (!snapshots.has(key)) {
        const row = rows ? rows.get(number) : await context.readSnapshotRow(tx, repository, number)
        if (context.activityAuthors.size) prior.set(key, row ? { status: row.status, generation: row.generation } : null)
        try { snapshots.set(key, row && context.decodeSnapshot(row)) }
        catch (error) {
          invalidKeys.add(key)
          context.reportInvalidRow(repository, number, error)
          continue
        }
      }
      const existing = snapshots.get(key)
      const s = existing ?? context.empty(repository, number)
      if (!existing && !matchesBabysitterPullRequestFilter({ ...context.filterContext(repository, payload.pull_request ?? null), actor: payload.sender?.login ?? payload.comment?.user?.login, action: payload.action }, { actor: context.filter?.actor, action: context.filter?.action }, 'event')) continue
      const pushRefMatch = event === 'push' && (payload.ref === `refs/heads/${s.pr?.base?.ref}` || payload.ref === `refs/heads/${s.pr?.head?.ref}`)
      const pendingHead = Boolean(sha && (check || event === 'status') && matchesPendingHead(s, sha, context.clock()))
      if (sha && s.pr?.head?.sha && s.pr.head.sha !== sha && !pushRefMatch && !pendingHead) continue
      const wasTerminal = existing?.status === 'terminal'
      let changed = false
      if (payload.pull_request) {
        const ownEdit = event === 'pull_request' && payload.action === 'edited'
          && payload.sender?.type?.toLowerCase() === 'bot' && context.activityAuthors.has(payload.sender.login?.toLowerCase() ?? '')
        changed = context.updatePr(s, payload.pull_request, ownEdit ? payload.changes : undefined)
      }
      if (event === 'pull_request' && payload.action === 'synchronize' && s.hostUpdates?.length) context.settleHostUpdate(s, payload)
      const upsert = (map: Record<string, GitHubEvidence>, value: GitHubEvidence | undefined, itemKey?: string) => {
        if (!value) return
        const entryKey = itemKey ?? String(value.id)
        const old = Object.hasOwn(map, entryKey) ? map[entryKey] : undefined
        if (old && stamp(value) < stamp(old)) return
        const semantic = (v: GitHubEvidence) => Object.fromEntries(Object.entries(v).filter(([k]) => !['updated_at', 'url', 'html_url'].includes(k)))
        const next = payload.action === 'deleted' ? { id: value.id, deleted: true, updated_at: value.updated_at }
          : old && !check && saysTheSame(old, value) ? withStanding(old, value) : value
        if (old && digest(semantic(old)) === digest(semantic(next))) {
          if (digest(old) !== digest(next)) s.revision = (s.revision ?? 0) + 1
          map[entryKey] = next
          return
        }
        map[entryKey] = next
        changed = true
      }
      if (event === 'issue_comment') {
        const feedback = !activity
        if (feedback) upsert(s.comments, payload.comment)
        if (activity || repairMarked && context.ownsComment(payload.comment)) changed = false
      }
      if (event === 'pull_request_review_comment') {
        if (context.isOutcomeComment(payload.comment)) {
          if (payload.comment) s.reviewComments[String(payload.comment.id)] = payload.comment
          context.cleanReviewComments(s)
        } else { upsert(s.reviewComments, payload.comment); if (changed) s.feedbackRefresh = true }
      }
      if (event === 'pull_request_review') { upsert(s.reviews, payload.review); if (changed) s.feedbackRefresh = true }
      if (event === 'pull_request_review_thread' && payload.thread) {
        const threadId = String(payload.thread.node_id)
        const position = s.threads.findIndex(thread => String(thread.node_id ?? thread.id) === threadId)
        const previous = position < 0 ? undefined : s.threads[position]
        const incoming = { ...s, threads: [payload.thread] }
        context.cleanReviewComments(incoming)
        s.ownedReviewCommentIds = incoming.ownedReviewCommentIds
        const incomingThread = incoming.threads[0]
        const incomingComments: GitHubEvidence[] = Array.isArray(incomingThread?.comments) ? incomingThread.comments : incomingThread?.comments?.nodes ?? []
        const previousComments: GitHubEvidence[] = Array.isArray(previous?.comments) ? previous.comments : previous?.comments?.nodes ?? []
        const comments = new Map(previousComments.map(comment => [String(comment.node_id ?? comment.id), comment]))
        for (const comment of incomingComments) {
          const commentKey = String(comment.node_id ?? comment.id)
          const old = comments.get(commentKey)
          if (!old || stamp(comment) >= stamp(old)) comments.set(commentKey, comment)
          upsert(s.reviewComments, comment)
        }
        const isResolved = payload.action === 'resolved'
        if (!isResolved) {
          const reopens = s.threadReopens ??= {}
          reopens[threadId] = (reopens[threadId] ?? 0) + 1
          changed = true
        }
        if (!previous || previous.isResolved !== isResolved || digest(previousComments) !== digest([...comments.values()])) {
          const thread = { ...previous, id: threadId, node_id: threadId, isResolved,
            resolutionSource: 'webhook', resolutionObservedAt: new Date(context.clock()).toISOString(), comments: [...comments.values()] }
          if (position < 0) s.threads.push(thread)
          else s.threads[position] = thread
          changed = true
          s.feedbackRefresh = true
        }
      }
      if (check) upsert(s.checks, check, `${event}:${check.id}`)
      if (event === 'status') upsert(s.statuses, payload, payload.context)
      if (event === 'push') {
        if (payload.ref === `refs/heads/${s.pr?.head?.ref}` && (s.pr?.head?.repo?.full_name ?? repository).toLowerCase() === repository.toLowerCase()) {
          s.sourcePushHead = sha ?? 'unknown'
          if (s.lease) {
            const heads = s.sourcePushHeads ??= []
            if (!heads.includes(s.sourcePushHead)) {
              if (heads.length < 64) heads.push(s.sourcePushHead)
              else s.sourcePushOverflow = true
            }
          }
        } else if (pushedRef === s.pr?.base?.ref && s.status === 'waiting' && s.wait?.kind === 'checks'
          && s.wait.defer !== 'checks' && s.wait.headSha === s.pr.head?.sha && checksStillRunning(s, now)) {
          if (!s.refresh) {
            s.refresh = true
            s.revision = (s.revision ?? 0) + 1
            dirtyKeys.add(key)
          }
          continue
        }
        s.refresh = true; s.feedbackRefresh = true; changed = true
      }
      const pendingCi = check && check.status !== 'completed' && !check.conclusion
        && pendingCheckStates.has(check.status ?? payload.action ?? '')
        || event === 'status' && payload.state === 'pending'
      const wake = (changed || !s.pr) && !pendingCi
      const actor = event === 'issue_comment' || event === 'pull_request_review' || event === 'pull_request_review_comment'
        ? (payload.comment?.user ?? payload.comment?.author ?? payload.review?.user ?? payload.review?.author ?? payload.sender)
        : payload.sender
      const human = isPerson(actor, context.activityAuthors)
      const feedbackEvent = event === 'issue_comment' || event === 'pull_request_review' || event === 'pull_request_review_comment'
      if (changed && human && feedbackEvent && s.progressBudget?.exhausted) {
        s.progressBudget = { ...s.progressBudget, count: 0, exhausted: false, resetReason: `${event}:${payload.sender?.login ?? 'unknown'}` }
      }
      else if (changed && feedbackEvent && String(actor?.type ?? '').toLowerCase() === 'bot'
        && !context.activityAuthors.has(String(actor?.login ?? '').toLowerCase())) context.grantProgress(s, 'bot-feedback')
      if (wake) context.dirty(s, `${event}:${payload.action ?? check?.conclusion ?? payload.state ?? 'updated'}`)
      else if (changed) s.revision = (s.revision ?? 0) + 1
      if (changed && human && feedbackEvent) s.humanFeedbackGeneration = s.generation
      const exhausted = s.progressBudget?.exhausted && s.progressBudget.head === s.pr?.head?.sha
      const eligible = context.eligible(repository, s.pr, s)
      if (s.pr && !eligible) {
        delete s.wait
        s.status = 'terminal'; s.handled = s.generation
      } else if (s.status === 'terminal') {
        delete s.wait
        s.status = s.lease ? 'working' : 'ready'
      }
      snapshots.set(key, s)
      modifiedKeys.add(key)
      if (s.status === 'terminal' || wasTerminal) {
        await context.put(tx, s, prior.get(key) ?? null)
        if (context.activityAuthors.size) prior.set(key, { status: s.status, generation: s.generation })
        dirtyKeys.delete(key)
      } else {
        dirtyKeys.add(key)
      }
      if (changed || !s.pr) updated.push(number)
      if (wake && !s.wait && s.status !== 'terminal' && !exhausted) queued.push(number)
    }
    outcomes.push({ aborted: false, result: finish(numbers.size ? undefined : 'no matching PR head') })
  }
  const persistStarted = performance.now()
  for (const marks of pendingMarks) marks.persist = persistStarted
  for (const key of dirtyKeys) await context.put(tx, snapshots.get(key)!, prior.get(key) ?? null)
  if (pendingDeliveries.length) {
    const placeholders = pendingDeliveries.map(() => '(?,?,?,?,?,?)').join(',')
    await tx.execute(`INSERT INTO ${t.deliveries} (scope, id, event, received, payload, result) VALUES ${placeholders}`, pendingDeliveries.flat())
  }
  return outcomes
}
