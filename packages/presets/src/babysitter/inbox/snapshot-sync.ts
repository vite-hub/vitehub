import * as v from 'valibot'
import { parseEvidence, parsePullRequest, type GitHubReviewThread, type GitHubEvidence, type GitHubDelivery, type GitHubPullRequestRecord } from './types.ts'
import { createHash } from 'node:crypto'
import { type Claim, type PullRequestInbox, type Snapshot, type SnapshotPatch } from './store.ts'
import { forgeErrorStatus, NotFoundError, repoRef, type GitHubProvider } from '@vite-hub/forge'
import { isBabysitterCheckRun } from '../check-run.ts'
import { presetsErrorDiagnostics } from '../../error-diagnostics.ts'
import { isRuntimeRecord } from '../../internal/runtime-type.ts'
import { isTransientNetworkError } from '../transient.ts'

/** Reads every page of a GitHub REST list endpoint, or `[resource]` when `projection` is `"."`. */
export type ReadGitHubSnapshot = (path: string, projection?: string, signal?: AbortSignal) => Promise<unknown[]>
export type ReadThreads = (repository: string, number: number, signal?: AbortSignal) => Promise<GitHubReviewThread[]>
export type ReadGraphql = (query: string, variables: Record<string, string | number | null>) => Promise<unknown>

/** Read review conversations through forges `threads.reviewThreads()`. */
export async function readForgePullRequestThreads(provider: GitHubProvider, repository: string, number: number, signal?: AbortSignal): Promise<GitHubReviewThread[]> {
  const repo = repoRef(provider, repository)
  const ref = { forge: provider.forge, instance: provider.instance, repo, kind: 'pull_request' as const, number: String(number) }
  const threads: GitHubReviewThread[] = []
  for await (const thread of provider.threads.reviewThreads(ref, { perPage: 100, signal })) {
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
const envelope = v.object({ data: v.optional(v.unknown()), errors: v.optional(v.array(v.object({ message: v.string(), path: v.optional(v.array(v.union([v.string(), v.number()]))) }))) })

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
  const [checks, statuses] = await Promise.all([
    read(`repos/${repository}/commits/${head}/check-runs?per_page=100`, '.check_runs[]', signal),
    read(`repos/${repository}/commits/${head}/statuses?per_page=100`, undefined, signal),
  ])
  signal?.throwIfAborted()
  return {
    checks: Object.fromEntries(checks.map(parseEvidence).filter(c => !isBabysitterCheckRun(c)).map(c => [`check_run:${c.id}`, c])),
    statuses: Object.fromEntries(statuses.map(parseEvidence).reverse().map(s => [s.context, { ...s, sha: head }])),
  }
}

/** The comments, reviews and review threads that GitHub reports for one pull request now. */
export async function readFeedback(read: ReadGitHubSnapshot, repository: string, number: number, readThreads?: ReadThreads, activityAuthors: readonly string[] = [], signal?: AbortSignal): Promise<Omit<SnapshotPatch, 'pr'>> {
  const [comments, reviews, reviewComments, threads] = await Promise.all([
    read(`repos/${repository}/issues/${number}/comments?per_page=100`, undefined, signal),
    read(`repos/${repository}/pulls/${number}/reviews?per_page=100`, undefined, signal),
    read(`repos/${repository}/pulls/${number}/comments?per_page=100`, undefined, signal),
    readThreads?.(repository, number, signal),
  ])
  signal?.throwIfAborted()
  const normalizedActivityAuthors = new Set(activityAuthors.map(author => author.trim().toLowerCase()))
  const ownStatus = (comment: GitHubEvidence) => normalizedActivityAuthors.has(String(comment.user?.login ?? comment.author?.login ?? '').trim().toLowerCase())
    && String(comment.body ?? '').startsWith('<!-- vitehub-agent-activity:')
  return {
    comments: index(comments.map(parseEvidence).filter(comment => !ownStatus(comment))),
    reviews: index(reviews.map(parseEvidence)),
    reviewComments: index(reviewComments.map(parseEvidence)),
    ...threads ? { threads, threadsHydrated: true, feedbackRefresh: false } : {},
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
  const [feedback, headChecks] = await Promise.all([
    readFeedback(read, repository, number, readThreads, activityAuthors, signal),
    readHeadChecks(read, repository, pr.head.sha, signal),
  ])
  return { pr, ...feedback, ...headChecks, hydrated: true }
}

export async function hydrateSnapshot(inbox: PullRequestInbox, claim: Claim, read: ReadGitHubSnapshot, readThreads?: ReadThreads, activityAuthors: readonly string[] = [], signal?: AbortSignal): Promise<boolean> {
  const { snapshot: current } = claim
  const readAll = async () => {
    const snapshot = await readSnapshot(read, current.repository, current.number, readThreads, activityAuthors, signal)
    return await inbox.hydrate(claim, { ...snapshot, refresh: false })
  }
  if (!current.hydrated || current.refresh) return await readAll()
  const patch: SnapshotPatch = {}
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

async function probeSnapshot(inbox: PullRequestInbox, read: ReadGitHubSnapshot, s: Snapshot, now: number, readThreads?: ReadThreads, activityAuthors: readonly string[] = [], signal?: AbortSignal, leftOpenList = false): Promise<void> {
  signal?.throwIfAborted()
  await inbox.setMeta(`snapshot-probe:${s.repository}:${s.number}`, now + 15 * 60_000, signal)
  let snapshot: Awaited<ReturnType<typeof readSnapshot>>
  try {
    snapshot = await readSnapshot(read, s.repository, s.number, readThreads, activityAuthors, signal)
  } catch (error) {
    if (!leftOpenList || !s.pr || !(error instanceof NotFoundError)) throw error
    snapshot = { pr: { ...s.pr, state: 'closed' } }
  }
  signal?.throwIfAborted()
  if (snapshot.threads) await inbox.refreshThreads(s, snapshot.threads, signal)
  const delivery = (event: string, payload: GitHubDelivery) => {
    signal?.throwIfAborted()
    const full = { repository: { full_name: s.repository }, ...payload }
    const pr = full.pull_request as { number?: number, head?: { sha?: string } } | undefined
    const identity = event === 'pull_request' || !pr ? full : { ...full, pull_request: { number: pr.number, head: pr.head?.sha } }
    const id = `reconcile:${createHash('sha256').update(JSON.stringify([event, identity])).digest('hex')}`
    return { id, event, payload: full }
  }
  const ingest = async (event: string, payload: GitHubDelivery) => {
    const item = delivery(event, payload)
    await inbox.ingest(item.id, item.event, item.payload, signal)
  }
  await ingest('pull_request', { action: snapshot.pr.state === 'closed' ? 'closed' : 'synchronize', pull_request: snapshot.pr })
  if (snapshot.pr.state !== 'open') return
  const evidence: ReturnType<typeof delivery>[] = []
  for (const comment of Object.values(snapshot.comments ?? {})) evidence.push(delivery('issue_comment', { action: 'edited', issue: { number: s.number, pull_request: {} }, comment }))
  for (const review of Object.values(snapshot.reviews ?? {})) evidence.push(delivery('pull_request_review', { action: 'submitted', pull_request: snapshot.pr, review }))
  for (const comment of Object.values(snapshot.reviewComments ?? {})) evidence.push(delivery('pull_request_review_comment', { action: 'edited', pull_request: snapshot.pr, comment }))
  for (const check_run of Object.values(snapshot.checks ?? {})) evidence.push(delivery('check_run', { action: check_run.status, check_run }))
  for (const status of Object.values(snapshot.statuses ?? {})) evidence.push(delivery('status', { ...status, sha: snapshot.pr.head?.sha }))
  await inbox.replaySnapshot(evidence, signal)
  for (const [key, item] of Object.entries(s.checks)) {
    const kind = key.slice(0, key.indexOf(':'))
    if ((kind !== 'workflow_run' && kind !== 'check_suite') || item.deleted || item.status === 'completed' || item.head_sha !== snapshot.pr.head?.sha) continue
    signal?.throwIfAborted()
    const [fresh] = await read(kind === 'workflow_run' ? `repos/${s.repository}/actions/runs/${item.id}` : `repos/${s.repository}/check-suites/${item.id}`, '.', signal)
    const evidence = parseEvidence(fresh)
    await ingest(kind, { action: evidence.status === 'completed' ? 'completed' : String(evidence.status ?? ''), [kind]: evidence })
  }
}

const openPullRequestsPage = (issues: boolean, alias: string, index: number) => `${alias}: repository(owner:$o${index},name:$n${index}) { pullRequests(states:OPEN,first:50,after:$a${index}) {
    nodes { number title isDraft headRefOid headRefName baseRefName baseRefOid mergeable updatedAt url authorAssociation totalCommentsCount
      ${issues ? 'closingIssuesReferences(first:1) { totalCount }' : ''}
      author { login __typename } headRepository { nameWithOwner } labels(first:100) { nodes { name } }
      commits(last:1) { nodes { commit { statusCheckRollup { state contexts(first:100) {
        nodes { __typename ... on CheckRun { databaseId status conclusion } ... on StatusContext { context state } }
        pageInfo { hasNextPage } } } } } }
      latestReviews(first:100) { nodes { id state } pageInfo { hasNextPage } }
      reviewThreads(first:100) { nodes { id isResolved comments { totalCount } } pageInfo { hasNextPage } } }
    pageInfo { hasNextPage endCursor } } }`
const openPullRequestsQuery = (issues: boolean, count: number) => {
  const indexes = Array.from({ length: count }, (_, index) => index)
  return `query BabysitterOpenPullRequests(${indexes.map(index => `$o${index}:String!,$n${index}:String!,$a${index}:String`).join(',')}) {
  ${indexes.map(index => openPullRequestsPage(issues, `r${index}`, index)).join('\n  ')}
}`
}
const nodes = v.object({ nodes: v.array(v.unknown()), pageInfo: v.optional(v.object({ hasNextPage: v.boolean() })) })
const openPullRequestSchema = v.object({
  number: v.pipe(v.number(), v.integer(), v.minValue(1)), title: v.nullish(v.string()), isDraft: v.boolean(),
  headRefOid: v.string(), headRefName: v.string(), baseRefName: v.string(), baseRefOid: v.nullish(v.string()),
  mergeable: v.nullish(v.string()), updatedAt: v.string(), url: v.string(), authorAssociation: v.nullish(v.string()), totalCommentsCount: v.nullish(v.number()),
  author: v.nullish(v.object({ login: v.string(), __typename: v.optional(v.string()) })), headRepository: v.nullish(v.object({ nameWithOwner: v.string() })),
  closingIssuesReferences: v.optional(v.object({ totalCount: v.number() })),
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
  closingIssuesReferences?: { totalCount: number }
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

type PendingChange = { fingerprint: string; retryAt: number; settled?: boolean; markedAt?: number }
const pendingChangeSchema = v.object({ fingerprint: v.string(), retryAt: v.number(), settled: v.optional(v.boolean()), markedAt: v.optional(v.number()) })
const runningRollup = new Set(['PENDING', 'EXPECTED'])

/** True when the PR's checks stopped running: a lost `check_suite.completed` hides a green or red head. */
export function openPullRequestChecksSettled(pr: OpenPullRequest): boolean {
  const state = pr.commits.nodes[0]?.commit.statusCheckRollup?.state
  return typeof state === 'string' && !runningRollup.has(state)
}
const soloRepositories = new WeakMap<PullRequestInbox, Set<string>>()
const changeDetectionInFlight = new WeakMap<PullRequestInbox, { signal?: AbortSignal }>()
const detectConcurrency = 4
const detectBatchSize = 10
const probeConcurrency = 3

async function runBounded<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!items.length) return
  let next = 0
  let failed: unknown
  let hasFailed = false
  const run = async () => {
    while (!hasFailed) {
      const index = next++
      if (index >= items.length) return
      const item = items[index]
      if (item === undefined) return
      try {
        signal?.throwIfAborted()
        await worker(item)
      } catch (error) {
        if (!hasFailed) { hasFailed = true; failed = error }
        return
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run))
  if (hasFailed) throw failed
}

interface OpenRead { repository: string; owner: string; name: string; open: Map<number, OpenPullRequest>; cursors: Set<string>; after: string | null; failure?: { error: unknown } }

const installationNotFound = (error: unknown) => isRuntimeRecord(error) && forgeErrorStatus(error.cause) === 404

interface DetectCycle { solo: Set<string>; failedAlone: number; stopped?: { error: unknown } }
const rateLimitMessage = /rate limit/i
const failedAloneLimit = 3

function recordSoloFailure(cycle: DetectCycle, read: OpenRead, error: unknown) {
  cycle.solo.delete(read.repository)
  cycle.solo.add(read.repository)
  if (++cycle.failedAlone >= failedAloneLimit) cycle.stopped = { error }
}

async function readOpenPullRequests(reads: OpenRead[], graphql: (repository: string) => ReadGraphql, issues: boolean, cycle: DetectCycle, signal?: AbortSignal): Promise<void> {
  let pending = reads
  const readEach = () => runBounded(pending, 1, read => readOpenPullRequests([read], graphql, issues, cycle, signal), signal)
  while (pending.length) {
    signal?.throwIfAborted()
    if (cycle.stopped) {
      for (const read of pending) read.failure = cycle.stopped
      return
    }
    const variables: Record<string, string | null> = {}
    pending.forEach((read, index) => Object.assign(variables, { [`o${index}`]: read.owner, [`n${index}`]: read.name, [`a${index}`]: read.after }))
    let raw: unknown
    try {
      raw = await graphql(pending[0]!.repository)(openPullRequestsQuery(issues, pending.length), variables)
    } catch (error) {
      signal?.throwIfAborted()
      if (pending.length > 1 && installationNotFound(error)) {
        pending[0]!.failure = { error }
        pending = pending.slice(1)
        continue
      }
      if (pending.length > 1 && isTransientNetworkError(error)) { await readEach(); return }
      for (const read of pending) read.failure = { error }
      if (pending.length === 1 && isTransientNetworkError(error)) recordSoloFailure(cycle, pending[0]!, error)
      return
    }
    signal?.throwIfAborted()
    const response = v.safeParse(envelope, raw)
    if (!response.success) {
      for (const read of pending) read.failure = { error: new v.ValiError(response.issues) }
      return
    }
    const errors = response.output.errors ?? []
    const unscoped = errors.filter(error => typeof error.path?.[0] !== 'string' || !/^r\d+$/.test(error.path[0]))
    const retryableQueryError = unscoped.length > 0 && !unscoped.some(error => rateLimitMessage.test(error.message))
    if (pending.length > 1 && retryableQueryError) { await readEach(); return }
    const data = isRuntimeRecord(response.output.data) ? response.output.data : {}
    const next: OpenRead[] = []
    pending.forEach((read, index) => {
      const own = errors.filter(error => { const root = error.path?.[0]; return root === `r${index}` || typeof root !== 'string' || !/^r\d+$/.test(root) })
      try {
        if (own.length) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_QUERY_FAILED({ query: 'open pull request', errors: own.map(error => error.message).join('; ') })
        const page = v.parse(openPullRequestsSchema, { repository: data[`r${index}`] }).repository.pullRequests
        for (const pr of page.nodes) read.open.set(pr.number, pr)
        read.after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor ?? '' : null
        if (read.after !== null && (!read.after || read.cursors.has(read.after))) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_CURSOR_INVALID({ kind: 'open pull request' })
        if (read.after) { read.cursors.add(read.after); next.push(read) }
      } catch (error) {
        read.failure = { error }
        if (retryableQueryError) recordSoloFailure(cycle, read, error)
      }
    })
    if (!next.length && pending.length === 1 && !pending[0]!.failure) {
      cycle.failedAlone = 0
      cycle.solo.delete(pending[0]!.repository)
    }
    pending = next
  }
}

/**
 * Reads every open PR of each repository, ten repositories of one owner in one GraphQL query per 50 PRs, at most once a minute,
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
  const tracked = await inbox.openStatuses()
  const byOwner = new Map<string, OpenRead[]>()
  for (const repository of repositories.map(r => r.toLowerCase())) {
    const [owner, name] = repository.split('/')
    if (!owner || !name) continue
    let reads = byOwner.get(owner)
    if (!reads) {
      reads = []
      byOwner.set(owner, reads)
    }
    reads.push({ repository, owner, name, open: new Map(), cursors: new Set(), after: null })
  }
  const solo = soloRepositories.get(inbox) ?? new Set<string>()
  soloRepositories.set(inbox, solo)
  const cycle: DetectCycle = { solo, failedAlone: 0 }
  const individual = new Map<string, OpenRead>()
  const batches = [...byOwner.values()].flatMap(reads => {
    const shared: OpenRead[] = []
    for (const read of reads) {
      if (solo.has(read.repository)) individual.set(read.repository, read)
      else shared.push(read)
    }
    return Array.from({ length: Math.ceil(shared.length / detectBatchSize) }, (_, index) => shared.slice(index * detectBatchSize, (index + 1) * detectBatchSize))
  })
  const retries: OpenRead[][] = []
  for (const repository of solo) {
    const read = individual.get(repository)
    if (read) retries.push([read])
  }
  const processBatch = async (batch: OpenRead[]) => {
    await readOpenPullRequests(batch, graphql, Boolean(inbox.issuePriorityOwner), cycle, signal)
    for (const { repository, open, failure } of batch) {
    try {
    if (failure) throw failure.error
    const statuses = tracked.get(repository)
    const metaWrites: Array<[string, unknown]> = []
    if (inbox.issuePriorityOwner) {
      const ranks: Record<number, number> = {}
      for (const pr of open.values()) {
        if (pr.closingIssuesReferences?.totalCount)
          ranks[pr.number] = pr.author && pr.author.login.toLowerCase() !== inbox.issuePriorityOwner ? 2 : 1
      }
      metaWrites.push([`issue-priority:${repository}`, ranks])
    }
    signal?.throwIfAborted()
    const closed: number[] = []
    for (const number of statuses?.keys() ?? []) if (!open.has(number)) closed.push(number)
    const fingerprintKey = (number: number) => `change-fingerprint:${repository}:${number}`
    const changedKey = (number: number) => `snapshot-changed:${repository}:${number}`
    const fingerprints = await inbox.metaByKeys([...open.keys(), ...closed].map(fingerprintKey))
    signal?.throwIfAborted()
    const toMark: Array<{ number: number; fingerprint: string; settled: boolean }> = []
    const queueMark = (number: number, fingerprint: string, settled: boolean) => {
      if (fingerprints.get(fingerprintKey(number)) === fingerprint) return
      toMark.push({ number, fingerprint, settled })
    }
    const untracked: Array<{ number: number; pr: OpenPullRequest; fingerprint: string }> = []
    for (const [number, pr] of open) {
      signal?.throwIfAborted()
      const fingerprint = openPullRequestFingerprint(pr)
      if (statuses?.has(number)) { queueMark(number, fingerprint, openPullRequestChecksSettled(pr)); continue }
      untracked.push({ number, pr, fingerprint })
    }
    if (untracked.length) {
      const trackedNumbers = await inbox.trackedNumbers(repository, untracked.map(item => item.number))
      signal?.throwIfAborted()
      const toSeed: Array<{ number: number; pr: OpenPullRequest; fingerprint: string; value: Record<string, unknown> }> = []
      for (const item of untracked) {
        if (trackedNumbers.has(item.number)) { queueMark(item.number, item.fingerprint, openPullRequestChecksSettled(item.pr)); continue }
        if (!allowSeed) continue
        const { number, pr, fingerprint } = item
        toSeed.push({
          number, pr, fingerprint,
          value: { number, title: pr.title, state: 'open', draft: pr.isDraft, user: pr.author ? { login: pr.author.login } : null,
            author_association: pr.authorAssociation, html_url: pr.url, updated_at: pr.updatedAt, labels: pr.labels.nodes.map(label => label.name),
            head: { sha: pr.headRefOid, ref: pr.headRefName, repo: pr.headRepository ? { full_name: pr.headRepository.nameWithOwner } : null },
            base: { sha: pr.baseRefOid ?? undefined, ref: pr.baseRefName } },
        })
      }
      if (toSeed.length) {
        const seededList = await inbox.seedMany(repository, toSeed.map(item => item.value), signal)
        signal?.throwIfAborted()
        const seededByNumber = new Map(seededList.map(snapshot => [snapshot.number, snapshot]))
        for (const { number, pr, fingerprint } of toSeed) {
          const seeded = seededByNumber.get(number)
          if (seeded?.status === 'terminal' && inbox.admitApproved && pr.latestReviews.nodes.some(review => v.is(approvedReview, review))) queueMark(number, fingerprint, openPullRequestChecksSettled(pr))
          else metaWrites.push([fingerprintKey(number), fingerprint])
        }
      }
    }
    for (const number of closed) queueMark(number, 'closed', true)
    if (toMark.length) {
      const pendingMeta = await inbox.metaByKeys(toMark.map(item => changedKey(item.number)))
      signal?.throwIfAborted()
      for (const { number, fingerprint, settled } of toMark) {
        const key = changedKey(number)
        const pending = v.safeParse(pendingChangeSchema, pendingMeta.get(key))
        if (pending.success && pending.output.fingerprint === fingerprint) continue
        metaWrites.push([key, { fingerprint, retryAt: 0, settled, markedAt: pending.success ? pending.output.markedAt ?? now : now } satisfies PendingChange])
      }
    }
    signal?.throwIfAborted()
    await inbox.setMetaMany(metaWrites, signal)
    } catch (error) {
      signal?.throwIfAborted()
      onError?.(repository, error)
    }
    }
  }
  await runBounded(batches, detectConcurrency, processBatch, signal)
  await runBounded(retries, detectConcurrency, processBatch, signal)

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
  const due: Array<{ key: string; repository: string; number: string; pending: PendingChange }> = []
  for (const [key, value] of await inbox.metaEntries('snapshot-changed:')) {
    signal?.throwIfAborted()
    const pending = v.safeParse(pendingChangeSchema, value)
    const [, repository, number] = /^snapshot-changed:(.+):(\d+)$/.exec(key) ?? []
    if (!pending.success || !repository || !number) { await inbox.deleteMeta(key, signal); continue }
    if (pending.output.retryAt <= now) due.push({ key, repository, number, pending: pending.output })
  }
  due.sort((a, b) => Number(Boolean(b.pending.settled)) - Number(Boolean(a.pending.settled)) || (a.pending.markedAt ?? 0) - (b.pending.markedAt ?? 0))
  const selected: Array<{ key: string; repository: string; number: string; pending: PendingChange; snapshot: Snapshot }> = []
  let settled = 0
  for (const item of due) {
    signal?.throwIfAborted()
    if (item.pending.settled ? settled >= settledLimit : selected.length - settled >= limit) continue
    const snapshot = item.pending.fingerprint === 'closed'
      ? await inbox.get(item.repository, Number(item.number))
      : await inbox.getUnlessLeased(item.repository, Number(item.number))
    signal?.throwIfAborted()
    if (!snapshot) { await inbox.deleteMeta(item.key, signal); continue }
    if (snapshot === 'leased') continue
    selected.push({ ...item, snapshot })
    if (item.pending.settled) settled++
  }
  let probed = 0
  await runBounded(selected, probeConcurrency, async ({ key, repository, number, pending, snapshot }) => {
    await inbox.setMeta(key, { ...pending, retryAt: now + 2 * 60_000 } satisfies PendingChange, signal)
    probed++
    await probeSnapshot(inbox, read, snapshot, now, readThreads, activityAuthors, signal, pending.fingerprint === 'closed')
    signal?.throwIfAborted()
    await inbox.setMeta(`change-fingerprint:${repository}:${number}`, pending.fingerprint, signal)
    signal?.throwIfAborted()
    await inbox.deleteMeta(key, signal)
  }, signal)
  return probed
}
