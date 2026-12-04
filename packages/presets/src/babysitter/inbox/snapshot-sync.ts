import * as v from 'valibot'
import { parseEvidence, parsePullRequest, type GitHubReviewThread, type GitHubEvidence, type GitHubDelivery, type GitHubPullRequestRecord } from './types.ts'
import { createHash } from 'node:crypto'
import { type Claim, type PullRequestInbox, type Snapshot, type SnapshotPatch } from './store.ts'
import { repoRef, type GitHubProvider } from '@vite-hub/forge'
import { isBabysitterCheckRun } from '../check-run.ts'
import { presetsErrorDiagnostics } from '../../error-diagnostics.ts'

export type ReadGitHubSnapshot = (path: string, projection?: string, signal?: AbortSignal) => Promise<unknown[]>
export type ReadThreads = (repository: string, number: number, signal?: AbortSignal) => Promise<GitHubReviewThread[]>
export type ReadGraphql = (query: string, variables: Record<string, string | number | null>) => Promise<unknown>

/** Read review conversations through forges `threads.reviewThreads()`. */
export async function readForgePullRequestThreads(provider: GitHubProvider, repository: string, number: number, signal?: AbortSignal): Promise<GitHubReviewThread[]> {
  const repo = repoRef(provider, repository)
  const ref = { forge: provider.forge, instance: provider.instance, repo, kind: 'pull_request' as const, number: String(number) }
  const threads: GitHubReviewThread[] = []
  for await (const thread of provider.threads.reviewThreads(ref, { perPage: 100, signal })) {
    // forges 0.3.1 omits nested pagination. A full page may hide human feedback.
    const comments = thread.comments.length >= 100 || thread.comments.some(comment => !comment.ref)
      ? await readThreadComments(async (query, variables) => {
        const response = await provider.request<unknown>('POST', '/graphql', {
          body: { query, variables, operationName: 'GitHubPullRequestThreadComments' }, signal,
        })
        return reviewThreadData(response.data)
      }, thread.id)
      : thread.comments.flatMap(comment => comment.ref ? [{ id: comment.ref.id, ...commentAuthor(comment.author) }] : [])
    threads.push({
      id: thread.id, node_id: thread.id, isResolved: thread.resolved, isOutdated: thread.outdated,
      ...(thread.path === undefined ? {} : { path: thread.path }),
      ...(thread.line === undefined ? {} : { line: thread.line }),
      ...(thread.startLine === undefined ? {} : { startLine: thread.startLine }),
      comments,
      resolutionSource: 'forge',
    })
  }
  return threads
}
function commentAuthor(author: { login: string; isBotHint: boolean; typeRaw?: string } | undefined) {
  return author ? { user: { login: author.login, type: author.isBotHint ? 'Bot' : author.typeRaw ?? 'User' } } : {}
}
const index = (items: GitHubEvidence[]) => Object.fromEntries(items.map(item => [String(item.id), item]))
const pageInfo = v.object({ hasNextPage: v.boolean(), endCursor: v.nullish(v.string()) })
const commentConnection = v.object({ nodes: v.array(v.object({ id: v.string(), databaseId: v.nullish(v.number()), author: v.nullish(v.object({ login: v.string(), __typename: v.optional(v.string()) })) })), pageInfo })
const envelope = v.object({ data: v.optional(v.unknown()), errors: v.optional(v.array(v.object({ message: v.string() }))) })

function reviewThreadData(raw: unknown): unknown {
  const response = v.parse(envelope, raw)
  if (response.errors?.length) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_QUERY_FAILED({ query: 'review thread', errors: response.errors.map(error => error.message).join('; ') })
  return response.data ?? raw
}
function nextCursor(connection: { pageInfo: v.InferOutput<typeof pageInfo> }, seen: Set<string>): string | null {
  if (!connection.pageInfo.hasNextPage) return null
  const cursor = connection.pageInfo.endCursor
  if (!cursor || seen.has(cursor)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_CURSOR_INVALID({ kind: 'review thread pagination' })
  seen.add(cursor); return cursor
}
async function readThreadComments(request: ReadGraphql, id: string) {
  const comments: v.InferOutput<typeof commentConnection>['nodes'] = []
  const pages = new Set<string>()
  let after: string | null = null
  do {
    const more = v.parse(v.object({ node: v.object({ comments: commentConnection }) }), await request(`query GitHubPullRequestThreadComments($id:ID!,$after:String) {
      node(id:$id) { ... on PullRequestReviewThread { comments(first:100,after:$after) {
        nodes { id databaseId author { login __typename } } pageInfo { hasNextPage endCursor }
      } } }
    }`, { id, after }))
    after = nextCursor(more.node.comments, pages)
    comments.push(...more.node.comments.nodes.map(({ author, ...comment }) => author ? { ...comment, author } : comment))
  } while (after)
  return comments
}

/** The check runs and commit statuses that GitHub reports for one commit now. */
export async function readHeadChecks(read: ReadGitHubSnapshot, repository: string, head: string, signal?: AbortSignal): Promise<Required<Pick<SnapshotPatch, 'checks' | 'statuses'>>> {
  const readAll = async (path: string, projection?: string) => {
    const items: unknown[] = []
    for (let page = 1; ; page++) {
      const batch = await read(`${path}&page=${page}`, projection, signal)
      signal?.throwIfAborted()
      items.push(...batch)
      if (batch.length < 100) return items
    }
  }
  const [checks, statuses] = await Promise.all([
    readAll(`repos/${repository}/commits/${head}/check-runs?per_page=100`, '.check_runs[]'),
    readAll(`repos/${repository}/commits/${head}/statuses?per_page=100`),
  ])
  return {
    checks: Object.fromEntries(checks.map(parseEvidence).filter(c => !isBabysitterCheckRun(c)).map(c => [`check_run:${c.id}`, c])),
    statuses: Object.fromEntries(statuses.map(parseEvidence).reverse().map(s => [s.context, { ...s, sha: head }])),
  }
}

/** REST snapshots fill webhook gaps without asking an LLM to poll GitHub. */
export async function readSnapshot(read: ReadGitHubSnapshot, repository: string, number: number, readThreads?: ReadThreads, activityAuthors: readonly string[] = [], signal?: AbortSignal): Promise<import('./store.ts').SnapshotPatch & { pr: GitHubPullRequestRecord }> {
  const prefix = `repos/${repository}`
  signal?.throwIfAborted()
  const [raw] = await read(`${prefix}/pulls/${number}`, '.', signal)
  signal?.throwIfAborted()
  const pr = parsePullRequest(raw)
  if (!pr.head?.sha) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_HEAD_MISSING()
  if (pr.state !== 'open') return { pr }
  const readAll = async (path: string, projection?: string) => {
    const items: unknown[] = []
    for (let page = 1; ; page++) {
      const batch = await read(`${path}&page=${page}`, projection, signal)
      signal?.throwIfAborted()
      items.push(...batch)
      if (batch.length < 100) return items
    }
  }
  const [comments, reviews, reviewComments, headChecks, threads] = await Promise.all([
    readAll(`${prefix}/issues/${number}/comments?per_page=100`),
    readAll(`${prefix}/pulls/${number}/reviews?per_page=100`),
    readAll(`${prefix}/pulls/${number}/comments?per_page=100`),
    readHeadChecks(read, repository, pr.head.sha, signal),
    readThreads?.(repository, number, signal),
  ])
  const normalizedActivityAuthors = new Set(activityAuthors.map(author => author.trim().toLowerCase()))
  const snapshot = { pr, comments: index(comments.map(parseEvidence).filter(comment => !((normalizedActivityAuthors.has(String(comment.user?.login ?? comment.author?.login ?? '').trim().toLowerCase())) && String(comment.body ?? '').startsWith('<!-- vitehub-agent-activity:')))), reviews: index(reviews.map(parseEvidence)),
    reviewComments: index(reviewComments.map(parseEvidence)),
    ...headChecks, hydrated: true,
  }
  if (threads) Object.assign(snapshot, { threads, threadsHydrated: true, feedbackRefresh: false })
  return snapshot
}

export async function hydrateSnapshot(inbox: PullRequestInbox, claim: Claim, read: ReadGitHubSnapshot, readThreads?: ReadThreads, activityAuthors: readonly string[] = [], signal?: AbortSignal): Promise<boolean> {
  const { snapshot: current } = claim
  const readAll = async () => {
    const snapshot = await readSnapshot(read, current.repository, current.number, readThreads, activityAuthors, signal)
    // CAS keeps an event received while REST requests ran from being overwritten.
    return await inbox.hydrate(claim, { ...snapshot, refresh: false })
  }
  if (!current.hydrated || current.refresh) return await readAll()
  const patch: SnapshotPatch = {}
  // Pull request webhooks carry no mergeability; GitHub computes it after the event. Webhooks keep
  // the evidence lists current, so only the pull request itself needs another read.
  if (current.pr?.mergeable === null || current.pr?.mergeable_state === 'unknown') {
    const [raw] = await read(`repos/${current.repository}/pulls/${current.number}`, '.')
    patch.pr = parsePullRequest(raw)
    if (patch.pr.head?.sha !== current.pr?.head?.sha) return await readAll()
  }
  if (readThreads && (!current.threadsHydrated || current.feedbackRefresh)) {
    Object.assign(patch, { threads: await readThreads(current.repository, current.number, signal), threadsHydrated: true, feedbackRefresh: false })
  }
  return Object.keys(patch).length ? await inbox.hydrate(claim, patch) : true
}

export async function reconcileOneSnapshot(inbox: PullRequestInbox, read: ReadGitHubSnapshot, now: number = Date.now(), readThreads?: ReadThreads, activityAuthors: readonly string[] = [], signal?: AbortSignal): Promise<void> {
  // No more than one PR per minute, and no PR more often than every 15 minutes.
  // The first probe is delayed because bootstrap/claims already hydrate state.
  const globalKey = 'snapshot-reconcile-next'
  const globalNext = await inbox.metaNumber(globalKey)
  signal?.throwIfAborted()
  if (globalNext === undefined) { await inbox.setMeta(globalKey, now + 15 * 60_000, signal); return }
  if (globalNext > now) return
  await inbox.setMeta(globalKey, now + 60_000, signal)
  signal?.throwIfAborted()
  const next = await inbox.nextProbe()
  signal?.throwIfAborted()
  if (!next || next.probedAt > now) return
  const s = await inbox.get(next.repository, next.number)
  if (!s) return
  await probeSnapshot(inbox, read, s, now, readThreads, activityAuthors, signal)
}

/** Reads one PR over REST and ingests it as synthetic deliveries, so missed webhooks are recovered. */
async function probeSnapshot(inbox: PullRequestInbox, read: ReadGitHubSnapshot, s: Snapshot, now: number, readThreads?: ReadThreads, activityAuthors: readonly string[] = [], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  await inbox.setMeta(`snapshot-probe:${s.repository}:${s.number}`, now + 15 * 60_000, signal)
  const snapshot = await readSnapshot(read, s.repository, s.number, readThreads, activityAuthors, signal)
  signal?.throwIfAborted()
  // Apply only if no webhook or claim arrived while this targeted probe ran.
  // New resolution evidence wakes a waiting PR without repeated full queries
  // in every agent pass.
  if (snapshot.threads) await inbox.refreshThreads(s, snapshot.threads, signal)
  const ingest = async (event: string, payload: GitHubDelivery) => {
    signal?.throwIfAborted()
    const full = { repository: { full_name: s.repository }, ...payload }
    // Reviews and comments embed the whole PR, whose updated_at and mergeability change with any
    // activity. Hash only its number and head so an unchanged review keeps its delivery ID.
    const pr = full.pull_request as { number?: number, head?: { sha?: string } } | undefined
    const identity = event === 'pull_request' || !pr ? full : { ...full, pull_request: { number: pr.number, head: pr.head?.sha } }
    const id = `reconcile:${createHash('sha256').update(JSON.stringify([event, identity])).digest('hex')}`
    await inbox.ingest(id, event, full, signal)
  }
  await ingest('pull_request', { action: snapshot.pr.state === 'closed' ? 'closed' : 'synchronize', pull_request: snapshot.pr })
  if (snapshot.pr.state !== 'open') return
  for (const comment of Object.values(snapshot.comments ?? {})) await ingest('issue_comment', { action: 'edited', issue: { number: s.number, pull_request: {} }, comment })
  for (const review of Object.values(snapshot.reviews ?? {})) await ingest('pull_request_review', { action: 'submitted', pull_request: snapshot.pr, review })
  for (const comment of Object.values(snapshot.reviewComments ?? {})) await ingest('pull_request_review_comment', { action: 'edited', pull_request: snapshot.pr, comment })
  for (const check_run of Object.values(snapshot.checks ?? {})) await ingest('check_run', { action: check_run.status, check_run })
  for (const status of Object.values(snapshot.statuses ?? {}) ) await ingest('status', { ...status, sha: snapshot.pr.head?.sha })
  // Workflow runs and check suites come only from webhooks, and the check runs read above do not
  // replace them. A lost `workflow_run.completed` keeps a green PR not merge-ready after every
  // probe. Read again each one that still runs on the current head.
  for (const [key, item] of Object.entries(s.checks)) {
    const kind = key.slice(0, key.indexOf(':'))
    if ((kind !== 'workflow_run' && kind !== 'check_suite') || item.deleted || item.status === 'completed' || item.head_sha !== snapshot.pr.head?.sha) continue
    signal?.throwIfAborted()
    const [fresh] = await read(kind === 'workflow_run' ? `repos/${s.repository}/actions/runs/${item.id}` : `repos/${s.repository}/check-suites/${item.id}`, '.', signal)
    const evidence = parseEvidence(fresh)
    await ingest(kind, { action: evidence.status === 'completed' ? 'completed' : String(evidence.status ?? ''), [kind]: evidence })
  }
}

const OPEN_PULL_REQUESTS = `query BabysitterOpenPullRequests($owner:String!,$name:String!,$after:String) {
  repository(owner:$owner,name:$name) { pullRequests(states:OPEN,first:50,after:$after) {
    nodes { number title isDraft headRefOid headRefName baseRefName baseRefOid mergeable updatedAt url authorAssociation totalCommentsCount
      author { login __typename } headRepository { nameWithOwner } labels(first:100) { nodes { name } }
      commits(last:1) { nodes { commit { statusCheckRollup { state contexts(first:100) {
        nodes { __typename ... on CheckRun { databaseId status conclusion } ... on StatusContext { context state } }
        pageInfo { hasNextPage } } } } } }
      latestReviews(first:100) { nodes { id state } pageInfo { hasNextPage } }
      reviewThreads(first:100) { nodes { id isResolved comments { totalCount } } pageInfo { hasNextPage } } }
    pageInfo { hasNextPage endCursor } } }
}`
const nodes = v.object({ nodes: v.array(v.unknown()), pageInfo: v.optional(v.object({ hasNextPage: v.boolean() })) })
const openPullRequestSchema = v.object({
  number: v.pipe(v.number(), v.integer(), v.minValue(1)), title: v.nullish(v.string()), isDraft: v.boolean(),
  headRefOid: v.string(), headRefName: v.string(), baseRefName: v.string(), baseRefOid: v.nullish(v.string()),
  mergeable: v.nullish(v.string()), updatedAt: v.string(), url: v.string(), authorAssociation: v.nullish(v.string()), totalCommentsCount: v.nullish(v.number()),
  author: v.nullish(v.object({ login: v.string(), __typename: v.optional(v.string()) })), headRepository: v.nullish(v.object({ nameWithOwner: v.string() })),
  labels: v.object({ nodes: v.array(v.object({ name: v.string() })) }),
  commits: v.object({ nodes: v.array(v.object({ commit: v.object({ statusCheckRollup: v.nullish(v.object({ state: v.nullish(v.string()), contexts: nodes })) }) })) }),
  latestReviews: nodes, reviewThreads: nodes,
})
const approvedReview = v.object({ state: v.literal('APPROVED') })
const openPullRequestsSchema = v.object({ repository: v.object({ pullRequests: v.object({
  nodes: v.array(openPullRequestSchema), pageInfo: v.object({ hasNextPage: v.boolean(), endCursor: v.nullish(v.string()) }),
}) }) })
interface OpenPullRequestConnection { nodes: unknown[]; pageInfo?: { hasNextPage: boolean } }
/** One open PR from the change detection query. */
export interface OpenPullRequest {
  number: number; title?: string | null; isDraft: boolean; headRefOid: string; headRefName: string; baseRefName: string; baseRefOid?: string | null
  mergeable?: string | null; updatedAt: string; url: string; authorAssociation?: string | null; totalCommentsCount?: number | null
  author?: { login: string; __typename?: string } | null; headRepository?: { nameWithOwner: string } | null; labels: { nodes: Array<{ name: string }> }
  commits: { nodes: Array<{ commit: { statusCheckRollup?: { state?: string | null; contexts: OpenPullRequestConnection } | null } }> }
  latestReviews: OpenPullRequestConnection; reviewThreads: OpenPullRequestConnection
}

/** Row order and an UNKNOWN mergeability are not changes; the base SHA is left to push deliveries. */
export function openPullRequestFingerprint(pr: OpenPullRequest): string {
  const rows = (connection: OpenPullRequestConnection | undefined) =>
    [...(connection?.nodes ?? []).map(node => JSON.stringify(node)).sort(), ...(connection?.pageInfo?.hasNextPage ? ['truncated'] : [])]
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup
  return createHash('sha256').update(JSON.stringify({
    head: pr.headRefOid, base: pr.baseRefName, draft: pr.isDraft, conflicting: pr.mergeable === 'CONFLICTING', title: pr.title,
    labels: pr.labels.nodes.map(label => label.name).sort(), comments: pr.totalCommentsCount, ci: rollup?.state ?? null,
    checks: rows(rollup?.contexts), reviews: rows(pr.latestReviews), threads: rows(pr.reviewThreads),
  })).digest('hex')
}

/**
 * A PR that change detection marked for a REST probe. `settled` means its checks stopped running or it
 * closed, so the probe can wake a merge or a repair. `markedAt` keeps the first mark time for ordering.
 */
type PendingChange = { fingerprint: string; retryAt: number; settled?: boolean; markedAt?: number }
const pendingChangeSchema = v.object({ fingerprint: v.string(), retryAt: v.number(), settled: v.optional(v.boolean()), markedAt: v.optional(v.number()) })
const runningRollup = new Set(['PENDING', 'EXPECTED'])

/** True when the PR's checks stopped running: a lost `check_suite.completed` hides a green or red head. */
export function openPullRequestChecksSettled(pr: OpenPullRequest): boolean {
  const state = pr.commits.nodes[0]?.commit.statusCheckRollup?.state
  return typeof state === 'string' && !runningRollup.has(state)
}
// Webhooks can wake the reconciler concurrently. Keep the expensive open-PR
// snapshot scan single-flight per inbox so each wake cannot reread every large
// snapshot row before the durable minute gate is observed.
const changeDetectionInFlight = new WeakMap<PullRequestInbox, { signal?: AbortSignal }>()

/**
 * Reads every open PR of each repository in one GraphQL query per 50 PRs, at most once a minute,
 * and at most once per 1.5 seconds per repository, so many repositories stay within the GraphQL rate limit.
 * Seeds new PRs and marks PRs whose fingerprint changed, or that closed, for a targeted REST probe.
 * This recovers lost webhook deliveries without probing unchanged PRs.
 */
export async function detectChangedPullRequests(inbox: PullRequestInbox, graphql: (repository: string) => ReadGraphql, repositories: readonly string[], now: number = Date.now(), allowSeed = true, onError?: (repository: string, error: unknown) => void, signal?: AbortSignal): Promise<void> {
  const pendingRun = changeDetectionInFlight.get(inbox)
  if (pendingRun && !pendingRun.signal?.aborted) return
  const run = { signal }
  changeDetectionInFlight.set(inbox, run)
  try {
  if (((await inbox.metaNumber('change-detect-next')) ?? 0) > now) return
  signal?.throwIfAborted()
  await inbox.setMeta('change-detect-next', now + Math.max(60_000, repositories.length * 1_500), signal)
  signal?.throwIfAborted()
  // The summary query already contains every tracked PR. Reuse it for both
  // change detection and the closed-PR sweep instead of issuing one SQLite
  // read per open PR. On a busy inbox this turns an O(open PRs) sequence of
  // transactions into one indexed read.
  const tracked = await inbox.summary()
  const trackedKeys = new Set(tracked.map(item => `${item.repository}:${item.number}`))
  for (const repository of repositories.map(r => r.toLowerCase())) {
    try {
    const [owner, name] = repository.split('/')
    if (!owner || !name) continue
    const open = new Map<number, OpenPullRequest>()
    const cursors = new Set<string>()
    let after: string | null = null
    do {
      signal?.throwIfAborted()
      const raw = await graphql(repository)(OPEN_PULL_REQUESTS, { owner, name, after })
      signal?.throwIfAborted()
      const response = v.parse(envelope, raw)
      if (response.errors?.length) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_QUERY_FAILED({ query: 'open pull request', errors: response.errors.map(error => error.message).join('; ') })
      const page = v.parse(openPullRequestsSchema, response.data ?? raw).repository.pullRequests
      for (const pr of page.nodes) open.set(pr.number, pr)
      after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor ?? '' : null
      if (after !== null && (!after || cursors.has(after))) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_CURSOR_INVALID({ kind: 'open pull request' })
      if (after) cursors.add(after)
    } while (after)
    // Mark changes only after every page succeeded, so a partial list never looks like closed PRs.
    const mark = async (number: number, fingerprint: string, settled: boolean) => {
      signal?.throwIfAborted()
      const key = `snapshot-changed:${repository}:${number}`
      const pending = v.safeParse(pendingChangeSchema, await inbox.meta(key))
      signal?.throwIfAborted()
      if (await inbox.meta(`change-fingerprint:${repository}:${number}`) === fingerprint || pending.success && pending.output.fingerprint === fingerprint) return
      signal?.throwIfAborted()
      await inbox.setMeta(key, { fingerprint, retryAt: 0, settled, markedAt: pending.success ? pending.output.markedAt ?? now : now } satisfies PendingChange, signal)
    }
    for (const [number, pr] of open) {
      signal?.throwIfAborted()
      const fingerprint = openPullRequestFingerprint(pr)
      const key = `${repository}:${number}`
      // The summary is a point-in-time snapshot. A delivery can insert a row
      // while GraphQL is scanning, so confirm only summary misses before
      // deciding to bootstrap the PR. Existing rows keep the no-read fast path.
      if (trackedKeys.has(key) || await inbox.get(repository, number)) { await mark(number, fingerprint, openPullRequestChecksSettled(pr)); continue }
      signal?.throwIfAborted()
      if (!allowSeed) continue
      // A PR that no delivery reported yet. Seeding applies the filter; the claim hydrates it over REST.
      const seeded = await inbox.seed(repository, { number, title: pr.title, state: 'open', draft: pr.isDraft, user: pr.author ? { login: pr.author.login } : null,
        author_association: pr.authorAssociation, html_url: pr.url, updated_at: pr.updatedAt, labels: pr.labels.nodes.map(label => label.name),
        head: { sha: pr.headRefOid, ref: pr.headRefName, repo: pr.headRepository ? { full_name: pr.headRepository.nameWithOwner } : null },
        base: { sha: pr.baseRefOid ?? undefined, ref: pr.baseRefName } }, signal)
      signal?.throwIfAborted()
      // The seed carries no reviews, so an approval that admits the PR needs the probe to read them.
      if (seeded.status === 'terminal' && inbox.admitApproved && pr.latestReviews.nodes.some(review => v.is(approvedReview, review))) await mark(number, fingerprint, openPullRequestChecksSettled(pr))
      else await inbox.setMeta(`change-fingerprint:${repository}:${number}`, fingerprint, signal)
    }
    // An inbox PR missing from the open list closed or merged.
    for (const item of tracked) if (item.repository === repository && item.status !== 'terminal' && !open.has(item.number)) await mark(item.number, 'closed', true)
    } catch (error) {
      signal?.throwIfAborted()
      // A repository failure must not prevent detection for later repositories.
      // The next interval retries this repository; partial pages are never marked.
      onError?.(repository, error)
    }
  }

  } finally {
    if (changeDetectionInFlight.get(inbox) === run) changeDetectionInFlight.delete(inbox)
  }
}

/**
 * Probes up to `limit` PRs that change detection marked, then records their fingerprints. PRs whose
 * checks settled or that closed come first, up to `settledLimit`: when many webhook deliveries are
 * lost, green PRs must not wait while the probes read PRs whose checks are still running. Older marks come before newer ones.
 */
export async function probeChangedSnapshots(inbox: PullRequestInbox, read: ReadGitHubSnapshot, now: number = Date.now(), readThreads?: ReadThreads, activityAuthors: readonly string[] = [], limit = 3, settledLimit = 10, signal?: AbortSignal): Promise<number> {
  let probed = 0
  const due: Array<{ key: string; repository: string; number: string; pending: PendingChange }> = []
  for (const [key, value] of await inbox.metaEntries('snapshot-changed:')) {
    signal?.throwIfAborted()
    const pending = v.safeParse(pendingChangeSchema, value)
    const [, repository, number] = /^snapshot-changed:(.+):(\d+)$/.exec(key) ?? []
    if (!pending.success || !repository || !number) { await inbox.deleteMeta(key, signal); continue }
    if (pending.output.retryAt <= now) due.push({ key, repository, number, pending: pending.output })
  }
  due.sort((a, b) => Number(Boolean(b.pending.settled)) - Number(Boolean(a.pending.settled)) || (a.pending.markedAt ?? 0) - (b.pending.markedAt ?? 0))
  let settled = 0
  for (const { key, repository, number, pending } of due) {
    signal?.throwIfAborted()
    if (pending.settled ? settled >= settledLimit : probed - settled >= limit) continue
    const s = await inbox.get(repository, Number(number))
    signal?.throwIfAborted()
    if (!s) { await inbox.deleteMeta(key, signal); continue }
    // A failed probe retries later, not on every reconcile tick.
    await inbox.setMeta(key, { ...pending, retryAt: now + 2 * 60_000 } satisfies PendingChange, signal)
    probed++
    if (pending.settled) settled++
    await probeSnapshot(inbox, read, s, now, readThreads, activityAuthors, signal)
    signal?.throwIfAborted()
    await inbox.setMeta(`change-fingerprint:${repository}:${number}`, pending.fingerprint, signal)
    signal?.throwIfAborted()
    await inbox.deleteMeta(key, signal)
  }
  return probed
}
