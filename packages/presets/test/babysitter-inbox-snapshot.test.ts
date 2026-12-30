import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createNodeSqliteInboxStorage } from '../src/babysitter/inbox/storage.ts'
import { PullRequestInbox } from '../src/babysitter/inbox/store.ts'
import { hydrateSnapshot, reconcileOneSnapshot, readForgePullRequestThreads, readHeadChecks, readSnapshot } from '../src/babysitter/inbox/snapshot-sync.ts'
import { createGitHubRest } from '../src/babysitter/github-rest.ts'
import { createGitHubHost } from '../src/github/host.ts'
import { forgeProvider } from '@vite-hub/forge'
import { directMergeReadiness, hasHumanComment } from '../src/babysitter/merge.ts'
import type { Snapshot } from '../src/babysitter/inbox/store.ts'
const repo = 'vite-hub/vitehub'
const pr = { number: 7, state: 'open', user: { login: 'onmax' }, head: { sha: 'a', ref: 'fix' }, base: { ref: 'main', sha: 'base' } }
const check = { id: 1, head_sha: 'a', name: 'ci', status: 'completed', conclusion: 'success' }
const read = async (path: string) => path.endsWith('/pulls/7') ? [pr] : path.includes('check-runs') ? [check] : []
test('unknown mergeability rereads only the pull request', async t => {
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo]}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 const paths: string[] = []
 const fetch = async (path: string) => { paths.push(path); return path.endsWith('/pulls/7') ? [{ ...pr, mergeable: true, mergeable_state: 'blocked' }] : read(path) }
 const claim = (await inbox.claim(1))[0]!
 assert.equal(await hydrateSnapshot(inbox, claim, fetch), true)
 await inbox.finish(claim, { text: 'Waiting for CI' })
 await inbox.ingest('edited', 'pull_request', { repository: { full_name: repo }, action: 'edited', pull_request: { ...pr, title: 'Renamed', mergeable: null, mergeable_state: 'unknown' } })
 paths.length = 0
 const next = (await inbox.claim(1))[0]!
 assert.equal(next.snapshot.pr?.mergeable, null)
 assert.equal(await hydrateSnapshot(inbox, next, fetch), true)
 assert.deepEqual(paths, [`repos/${repo}/pulls/7`])
 assert.equal(next.snapshot.pr?.mergeable_state, 'blocked')
 assert.equal(next.snapshot.checks['check_run:1']?.conclusion, 'success')
})
test('new webhook during hydration wins over stale REST projection', async t => {
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo]}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 const claim = (await inbox.claim(1))[0]!
 const fetch = async (path: string) => {
  if (path.endsWith('/pulls/7')) await inbox.ingest('new-head', 'pull_request', { repository: { full_name: repo }, action: 'synchronize', pull_request: { ...pr, head: { sha: 'b', ref: 'fix' } } })
  return read(path)
 }
 assert.equal(await hydrateSnapshot(inbox, claim, fetch), false)
 assert.equal((await inbox.get(repo, 7))?.pr?.head?.sha, 'b')
 await inbox.release(claim); assert.equal((await inbox.claim(1))[0]?.snapshot.pr?.head?.sha, 'b')
})
test('missed completed check wakes waiting generation, unchanged recovery does not', async t => {
 let now = 1000
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo], clock: () => now}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 await inbox.finish((await inbox.claim(1))[0]!, { text: 'Waiting for CI' })
 await reconcileOneSnapshot(inbox, read, now)
 assert.equal((await inbox.claim(1)).length, 0)
 now += 15 * 60_000
 await reconcileOneSnapshot(inbox, read, now)
 const claim = (await inbox.claim(1))[0]!; assert.ok(claim)
 await inbox.finish(claim, { text: 'Inspected completed CI' })
 now += 15 * 60_000
 await reconcileOneSnapshot(inbox, read, now)
 assert.equal((await inbox.claim(1)).length, 0)
})

test('thread hydration caches known resolution and reuses it without any GitHub read', async t => {
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo]}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 const claim = (await inbox.claim(1))[0]!; let restCalls = 0; let threadCalls = 0
 const fetch = async (path: string) => { restCalls++; return read(path) }
 const threads = async () => { threadCalls++; return [{ id: 'PRRT_1', isResolved: false, comments: [{ databaseId: 1 }] }] }
 assert.equal(await hydrateSnapshot(inbox, claim, fetch, threads), true)
 assert.equal(claim.snapshot.threadsHydrated, true); assert.equal(claim.snapshot.threads[0]?.isResolved, false)
 assert.equal(await hydrateSnapshot(inbox, claim, fetch, threads), true)
 assert.equal(restCalls, 6); assert.equal(threadCalls, 1)
 await inbox.finish(claim, { text: 'wait' })
 await inbox.ingest('review-comment', 'pull_request_review_comment', { repository: { full_name: repo }, action: 'created', pull_request: pr, comment: { id: 1, body: 'repair', user: { login: 'human' } } })
 assert.equal(await hydrateSnapshot(inbox, (await inbox.claim(1))[0]!, fetch, threads), true)
 assert.equal(restCalls, 6); assert.equal(threadCalls, 2)
})
test('thread hydration error defers instead of claiming resolution is known', async t => {
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo]}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 const claim = (await inbox.claim(1))[0]!
 await assert.rejects(hydrateSnapshot(inbox, claim, read, async () => { throw new Error('rate limit') }), /rate limit/)
 assert.equal((await inbox.get(repo, 7))?.threadsHydrated, undefined)
 assert.equal((await inbox.get(repo, 7))?.hydrated, false)
})
test('forge thread reader preserves identities after the upstream 100-comment limit', async () => {
 const calls: Array<{ query: string; variables: Record<string, unknown> }> = []
 const first = Array.from({ length: 100 }, (_, i) => ({ id: `c${i + 1}`, databaseId: i + 1 }))
 const provider = await forgeProvider({ forge: 'github', token: 'token', fetch: async (input, init) => {
  const call = await new Request(input, init).json() as typeof calls[number]
  calls.push(call)
  if (call.query.includes('ReviewThreadPage')) return Response.json({ data: { repository: { pullRequest: { reviewThreads: {
   nodes: [{ id: 't1', isResolved: false, isOutdated: false, comments: { nodes: first } }],
   pageInfo: { hasNextPage: false, endCursor: null },
  } } } } })
  assert.equal(call.variables.id, 't1')
  const more = call.variables.after === 'comment-next'
  return Response.json({ data: { node: { comments: {
   nodes: more ? [{ id: 'human', databaseId: 101 }] : first,
   pageInfo: { hasNextPage: !more, endCursor: more ? null : 'comment-next' },
  } } } })
 } })
 const threads = await readForgePullRequestThreads(provider, repo, 7)
 assert.ok(Array.isArray(threads[0]?.comments))
 assert.equal(threads[0].comments.length, 101)
 assert.deepEqual(threads[0].comments.at(-1), { id: 'human', databaseId: 101 })
 assert.equal(calls.length, 3)
 assert.equal(calls[2]?.variables.after, 'comment-next')
})

test('forge thread reader rejects incomplete comment reads', async () => {
 for (const [response, error] of [
  [{ data: { node: { comments: { nodes: [] } } } }, /pageInfo/],
  [{ errors: [{ message: 'quota exceeded' }], data: { node: null } }, /quota exceeded/],
  [{ data: { node: { comments: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } } }, /pagination cursor/],
 ] as const) {
  const provider = await forgeProvider({ forge: 'github', token: 'token', fetch: async (input, init) => {
   const { query } = await new Request(input, init).json() as { query: string }
   if (!query.includes('ReviewThreadPage')) return Response.json(response)
   return Response.json({ data: { repository: { pullRequest: { reviewThreads: {
    nodes: [{ id: 't1', isResolved: false, comments: { nodes: Array.from({ length: 100 }, (_, i) => ({ databaseId: i + 1 })) } }],
    pageInfo: { hasNextPage: false, endCursor: null },
   } } } } })
  } })
  await assert.rejects(readForgePullRequestThreads(provider, repo, 7), error)
 }
})

test('changed resolution webhook requests one targeted verification because deliveries can arrive out of order', async t => {
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo]}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 const claim = (await inbox.claim(1))[0]!; let threadCalls = 0
 const threads = async () => { threadCalls++; return [{ id: 'thread', isResolved: false, comments: [] }] }
 await hydrateSnapshot(inbox, claim, read, threads)
 await inbox.finish(claim, { text: 'wait' })
 await inbox.ingest('late-resolved', 'pull_request_review_thread', { repository: { full_name: repo }, action: 'resolved', pull_request: pr, thread: { node_id: 'thread', comments: [] } })
 assert.equal((await inbox.get(repo, 7))?.feedbackRefresh, true)
 assert.equal((await inbox.get(repo, 7))?.threads[0]?.isResolved, true)
 const next = (await inbox.claim(1))[0]!
 await hydrateSnapshot(inbox, next, async () => { throw new Error('Must not reread REST for a thread-only change') }, threads)
 assert.equal(threadCalls, 2)
 assert.equal(next.snapshot.threads[0]?.isResolved, false)
 assert.equal(next.snapshot.feedbackRefresh, false)
})

test('REST hydration preserves all reviewer bots and maps full inline text to explicit thread state', async t => {
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo]}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 const user = { login: 'future-reviewer-bot[bot]', type: 'Bot' }
 const fetch = async (path: string) => {
  if (/(?:^|\/)repos\/vite-hub\/vitehub\/pulls\/7\/reviews\?per_page=100(?:&|$)/.test(path)) return [{ id: 8, user, state: 'CHANGES_REQUESTED', body: 'Entire reviewer body' }]
  if (path.includes('/pulls/7/comments')) return [{ id: 9, node_id: 'inline-node', user, body: 'Entire inline finding' }]
  return read(path)
 }
 const claim = (await inbox.claim(1))[0]!
 await hydrateSnapshot(inbox, claim, fetch, async () => [{ id: 'thread', isResolved: false, comments: [{ id: 'inline-node', databaseId: 9 }] }])
 assert.equal(claim.snapshot.reviews['8']?.body, 'Entire reviewer body')
 assert.equal(claim.snapshot.reviewComments['9']?.body, 'Entire inline finding')
 assert.ok(Array.isArray(claim.snapshot.threads[0]?.comments)); assert.equal(claim.snapshot.threads[0].comments[0]?.databaseId, 9)
 assert.equal(claim.snapshot.threads[0]?.isResolved, false)
})

test('reconcile keeps review and comment delivery IDs when only the embedded PR changed', async t => {
 let now = 1000
 const storage = createNodeSqliteInboxStorage(':memory:')
 const inbox = new PullRequestInbox({storage, repositories: [repo], clock: () => now}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 let current = { ...pr, updated_at: '2026-11-01T00:00:00Z', mergeable_state: 'clean' }
 const review = { id: 9, state: 'COMMENTED', body: 'nit', user: { login: 'human' }, commit_id: 'a' }
 const comment = { id: 5, body: 'repair', user: { login: 'human' }, path: 'a.ts' }
 const fetch = async (path: string) => path.endsWith('/pulls/7') ? [current] : path.includes('/reviews') ? [review] : path.includes('/pulls/7/comments') ? [comment] : read(path)
 const stored = async () => (await storage.execute(`SELECT id FROM ${storage.tablePrefix}deliveries WHERE event IN ('pull_request_review', 'pull_request_review_comment') ORDER BY id`))
 await reconcileOneSnapshot(inbox, fetch, now)
 now += 15 * 60_000; await reconcileOneSnapshot(inbox, fetch, now)
 const first = await stored()
 assert.equal(first.length, 2)
 current = { ...current, updated_at: '2026-11-01T00:15:00Z', mergeable_state: 'blocked' }
 now += 15 * 60_000; await reconcileOneSnapshot(inbox, fetch, now)
 assert.deepEqual(await stored(), first)
 current = { ...current, head: { sha: 'b', ref: 'fix' } }
 now += 15 * 60_000; await reconcileOneSnapshot(inbox, fetch, now)
 assert.equal((await stored()).length, 4)
})

test('forge thread reader keeps comment authors, so a bot-only thread does not block a ready pull request', async () => {
 const bot = { __typename: 'Bot', login: 'chatgpt-codex-connector', databaseId: 1 }
 const person = { __typename: 'User', login: 'maintainer', databaseId: 2 }
 const overflow = Array.from({ length: 100 }, (_, i) => ({ id: `c${i + 1}`, databaseId: i + 10, body: 'P2', author: bot }))
 const provider = await forgeProvider({ forge: 'github', token: 'token', fetch: async (input, init) => {
  const call = await new Request(input, init).json() as { query: string; variables: Record<string, unknown> }
  if (call.query.includes('ReviewThreadPage')) return Response.json({ data: { repository: { pullRequest: { reviewThreads: {
   nodes: [
    { id: 'bot', isResolved: false, isOutdated: false, comments: { nodes: [{ databaseId: 7, body: 'P2: renew loading blobs', author: bot }] } },
    { id: 'person', isResolved: false, isOutdated: false, comments: { nodes: [{ databaseId: 8, body: 'Why?', author: person }] } },
    { id: 'long', isResolved: false, isOutdated: false, comments: { nodes: overflow } },
   ],
   pageInfo: { hasNextPage: false, endCursor: null },
  } } } } })
  return Response.json({ data: { node: { comments: { nodes: [...overflow, { id: 'late', databaseId: 200, author: person }], pageInfo: { hasNextPage: false, endCursor: null } } } } })
 } })
 const [botThread, personThread, longThread] = await readForgePullRequestThreads(provider, repo, 7)
 assert.equal(hasHumanComment(botThread!), false)
 assert.equal(hasHumanComment(personThread!), true)
 assert.equal(hasHumanComment(longThread!), true)
 const head = 'a'.repeat(40)
 const ready: Snapshot = {
  repository: repo, number: 7, pr: { number: 7, state: 'open', draft: false, head: { sha: head, ref: 'fix' }, base: { ref: 'main' } },
  generation: 1, handled: 0, dirtyAt: 1, nextAt: 0, status: 'ready', lease: null, leaseUntil: 0,
  attempts: 0, hydrated: true, refresh: false, feedbackRefresh: false, comments: {}, reviews: {},
  reviewComments: {}, checks: {}, statuses: {}, threads: [botThread!], threadsHydrated: true, reasons: [],
 }
 assert.deepEqual(directMergeReadiness(ready, 'passed', { ignoreAssessedBotThreads: true }), { ready: true, head })
 assert.deepEqual(directMergeReadiness({ ...ready, threads: [botThread!, personThread!] }, 'passed', { ignoreAssessedBotThreads: true }), { ready: false, reason: 'unresolved review threads' })
})

test('reconcile wakes a pull request whose stored threads predate comment authors, and its bot-only thread no longer blocks', async t => {
 let now = 1000
 const inbox = new PullRequestInbox({path: ':memory:', repositories: [repo], clock: () => now}); t.onTestFinished(() => inbox.close()); await inbox.seed(repo, pr)
 const claim = (await inbox.claim(1))[0]!
 const authorless = [{ id: 'PRRT_bot', node_id: 'PRRT_bot', isResolved: false, isOutdated: false, comments: [{ id: 'c1' }], resolutionSource: 'forge' }]
 assert.equal(await hydrateSnapshot(inbox, claim, read, async () => authorless), true)
 assert.equal(hasHumanComment(claim.snapshot.threads[0]!), true)
 await inbox.finish(claim, { text: 'Same-head repair budget is exhausted' })
 const authored = [{ ...authorless[0]!, comments: [{ id: 'c1', user: { login: 'chatgpt-codex-connector', type: 'Bot' } }] }]
 await reconcileOneSnapshot(inbox, read, now, async () => authored)
 now += 15 * 60_000; await reconcileOneSnapshot(inbox, read, now, async () => authored)
 const woken = (await inbox.claim(1))[0]
 assert.ok(woken, 'the refreshed authors wake the parked pull request without a webhook')
 assert.equal(hasHumanComment(woken.snapshot.threads[0]!), false)
 await inbox.finish(woken, { text: 'merged' })
 now += 15 * 60_000; await reconcileOneSnapshot(inbox, read, now, async () => authored)
 assert.equal((await inbox.claim(1)).length, 0)
})

test('readSnapshot and readHeadChecks paginate once via Link headers and share conditional ETags with direct REST reads', async () => {
 const head = 'c'.repeat(40)
 const comments = Array.from({ length: 250 }, (_, index) => ({ id: index + 1, body: `comment ${index + 1}`, user: { login: 'reviewer', type: 'User' } }))
 const reviews = Array.from({ length: 100 }, (_, index) => ({ id: index + 1, state: 'COMMENTED', body: `review ${index + 1}`, user: { login: 'reviewer', type: 'User' }, commit_id: head }))
 const reviewComments = Array.from({ length: 200 }, (_, index) => ({ id: index + 1, body: `inline ${index + 1}`, user: { login: 'reviewer', type: 'User' } }))
 const checkRuns = Array.from({ length: 250 }, (_, index) => ({ id: index + 1, head_sha: head, name: `job-${index + 1}`, status: 'completed', conclusion: 'success' }))
 const statuses = [
  { id: 200, context: 'shared', state: 'success' },
  ...Array.from({ length: 100 }, (_, index) => ({ id: index + 1, context: index === 99 ? 'shared' : `ctx-${index + 1}`, state: index === 99 ? 'failure' : 'success' })),
 ]
 const requests: Array<{ path: string; status: number }> = []
 const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input))
  const headers = new Headers(init?.headers)
  const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'))
  const perPage = Math.max(1, Number(url.searchParams.get('per_page') ?? '100'))
  const normalized = url.pathname.replace(/^\/repositories\/42\//, `/repos/${repo}/`)
  const etag = `"${normalized}:${page}"`
  if (headers.get('if-none-match') === etag) {
   requests.push({ path: `${url.pathname}${url.search}`, status: 304 })
   return new Response(null, { status: 304, headers: { etag } })
  }
  requests.push({ path: `${url.pathname}${url.search}`, status: 200 })
  if (normalized === `/repos/${repo}/pulls/7`) {
   return Response.json(
    { number: 7, state: 'open', user: { login: 'dev' }, head: { sha: head, ref: 'fix' }, base: { ref: 'main', sha: 'd'.repeat(40) } },
    { headers: { etag, link: `<https://api.github.com/repositories/42/pulls/7?page=2>; rel="next"` } },
   )
  }
  const collections: Record<string, { items: unknown[]; key?: string }> = {
   [`/repos/${repo}/issues/7/comments`]: { items: comments },
   [`/repos/${repo}/pulls/7/reviews`]: { items: reviews },
   [`/repos/${repo}/pulls/7/comments`]: { items: reviewComments },
   [`/repos/${repo}/commits/${head}/check-runs`]: { items: checkRuns, key: 'check_runs' },
   [`/repos/${repo}/commits/${head}/statuses`]: { items: statuses },
  }
  const collection = collections[normalized]
  if (!collection) return Response.json({ message: 'Not Found' }, { status: 404 })
  const start = (page - 1) * perPage
  const slice = collection.items.slice(start, start + perPage)
  const responseHeaders: Record<string, string> = { etag }
  if (start + perPage < collection.items.length) {
   const next = `https://api.github.com/repositories/42${normalized.slice(`/repos/${repo}`.length)}?per_page=${perPage}&page=${page + 1}`
   responseHeaders.link = `<${next}>; rel="next"`
  }
  return Response.json(collection.key ? { total_count: collection.items.length, [collection.key]: slice } : slice, { headers: responseHeaders })
 }
 const host = createGitHubHost({ credentials: () => ({ token: 'pagination-test-token' }), fetch: fetcher })
 const rest = createGitHubRest(async (repository, signal) => ({ provider: await host.forge({ repository, signal }) }))

 const snapshot = await readSnapshot(rest.readRest, repo, 7)
 assert.equal(Object.keys(snapshot.comments ?? {}).length, 250)
 assert.equal(Object.keys(snapshot.reviews ?? {}).length, 100)
 assert.equal(Object.keys(snapshot.reviewComments ?? {}).length, 200)
 assert.equal(Object.keys(snapshot.checks ?? {}).length, 250)
 assert.equal(Object.keys(snapshot.statuses ?? {}).length, 100)
 assert.equal(snapshot.statuses?.shared?.state, 'success')
 assert.equal(requests.length, 12)

 requests.length = 0
 const freshReviews = await rest.readRest(`repos/${repo}/pulls/7/reviews?per_page=100`, '.[]')
 const freshChecks = await readHeadChecks(rest.readRest, repo, head)
 assert.equal(freshReviews.length, 100)
 assert.equal(Object.keys(freshChecks.checks).length, 250)
 assert.equal(freshChecks.statuses.shared?.state, 'success')
 assert.equal(requests.length, 6)
 assert.equal(requests.filter(request => request.status !== 304).length, 0)
})

test('snapshot replay bounds transaction count and ignores repeated evidence', async t => {
 const base = createNodeSqliteInboxStorage(':memory:')
 let transactions = 0
 const inbox = new PullRequestInbox({ repositories: [repo], storage: {
  ...base, transaction: run => { transactions++; return base.transaction(run) },
 } })
 t.onTestFinished(() => inbox.close())
 await inbox.seed(repo, pr)
 await inbox.setMeta('snapshot-reconcile-next', 0)
 const comments = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, body: 'Please fix', user: { login: 'human' } }))
 const fetch = async (path: string) => path.includes('/issues/') ? comments : read(path)
 transactions = 0
 await reconcileOneSnapshot(inbox, fetch, 1000)
 assert.ok(transactions <= 6)
 const first = await inbox.get(repo, 7)
 assert.equal(Object.keys(first!.comments).length, 130)
 assert.equal(first!.checks['check_run:1']?.conclusion, 'success')
 await reconcileOneSnapshot(inbox, fetch, 1000 + 15 * 60_000)
 assert.deepEqual(await inbox.get(repo, 7), first)
})

test('a failed snapshot batch stops at the bad delivery and retries the remaining evidence later', async t => {
 const storage = createNodeSqliteInboxStorage(':memory:')
 const inbox = new PullRequestInbox({ storage, repositories: [repo] })
 t.onTestFinished(() => inbox.close())
 await inbox.seed(repo, pr)
 const deliveries = [1, 2, 3].map(id => ({
  id: String(id), event: 'issue_comment',
  payload: { repository: { full_name: repo }, action: 'edited', issue: { number: 7, pull_request: {} },
   comment: { id, user: { login: 'human' }, body: 'Please fix' } },
 }))
 await storage.execute(`CREATE TRIGGER reject_second BEFORE INSERT ON ${storage.tablePrefix}deliveries
  WHEN NEW.id = '2' BEGIN SELECT RAISE(ABORT, 'reject second'); END`)
 await assert.rejects(inbox.replaySnapshot(deliveries), /reject second/)
 assert.deepEqual(Object.keys((await inbox.get(repo, 7))!.comments), ['1'])
 await storage.execute('DROP TRIGGER reject_second')
 await inbox.replaySnapshot(deliveries)
 assert.deepEqual(Object.keys((await inbox.get(repo, 7))!.comments), ['1', '2', '3'])
})

test('aborting inside a snapshot batch rolls it back and leaves earlier batches committed', async t => {
 const base = createNodeSqliteInboxStorage(':memory:')
 const controller = new AbortController()
 let inserts = 0
 const inbox = new PullRequestInbox({ repositories: [repo], storage: {
  ...base, transaction: run => base.transaction(tx => run({
   execute: async (sql, args) => {
    const rows = await tx.execute(sql, args)
    if (sql.startsWith(`INSERT INTO ${base.tablePrefix}deliveries`) && ++inserts === 3) controller.abort()
    return rows
   },
  })),
 } })
 t.onTestFinished(() => inbox.close())
 await inbox.seed(repo, pr)
 await inbox.setMeta('snapshot-reconcile-next', 0)
 const comments = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, body: 'Please fix', user: { login: 'human' } }))
 const fetch = async (path: string) => path.includes('/issues/') ? comments : read(path)
 await assert.rejects(reconcileOneSnapshot(inbox, fetch, 1000, undefined, [], controller.signal), { name: 'AbortError' })
 assert.equal(Object.keys((await inbox.get(repo, 7))!.comments).length, 64)
 await reconcileOneSnapshot(inbox, fetch, 1000 + 15 * 60_000)
 assert.equal(Object.keys((await inbox.get(repo, 7))!.comments).length, 130)
})

test('mixed snapshot evidence has the same state and queued deliveries as serial replay', async t => {
 const user = { login: 'human', type: 'User' }
 const fetch = async (path: string) => {
  if (path.includes('/issues/')) return [{ id: 1, user, body: 'Please fix' }]
  if (path.includes('/reviews?')) return [{ id: 2, user, state: 'CHANGES_REQUESTED', body: 'Needs work' }]
  if (path.includes('/comments?')) return [{ id: 3, user, body: 'Change this line' }]
  if (path.includes('/statuses?')) return [{ id: 4, context: 'test', state: 'success' }]
  return read(path)
 }
 const reconcile = async (serial: boolean) => {
  const storage = createNodeSqliteInboxStorage(':memory:')
  const inbox = new PullRequestInbox({ storage, repositories: [repo], clock: () => 1000, activityAuthors: ['bot'] })
  t.onTestFinished(() => inbox.close())
  if (serial) inbox.replaySnapshot = async (items, signal) => {
   for (const item of items) await inbox.ingest(item.id, item.event, item.payload, signal)
  }
  await inbox.seed(repo, pr)
  await inbox.setMeta('snapshot-reconcile-next', 0)
  await reconcileOneSnapshot(inbox, fetch, 1000)
  const snapshot = await inbox.get(repo, 7)
  const deliveries = await storage.execute(`SELECT id, event, result FROM ${storage.tablePrefix}deliveries ORDER BY rowid`)
  assert.equal(deliveries.length, 6)
  return { snapshot, deliveries }
 }
 assert.deepEqual(await reconcile(false), await reconcile(true))
})

test('a transient snapshot read failure retries the batch without losing comments', async t => {
 const base = createNodeSqliteInboxStorage(':memory:')
 let failRead = false
 const inbox = new PullRequestInbox({ repositories: [repo], storage: {
  ...base, transaction: run => base.transaction(tx => run({
   execute: async (sql, args) => {
    if (failRead && sql.startsWith('SELECT value, summary, status, generation FROM')) {
     failRead = false
     throw new Error('snapshot read failed')
    }
    return tx.execute(sql, args)
   },
  })),
 } })
 t.onTestFinished(() => inbox.close())
 await inbox.seed(repo, pr)
 failRead = true
 await inbox.replaySnapshot([1, 2].map(id => ({
  id: String(id), event: 'issue_comment',
  payload: { repository: { full_name: repo }, action: 'edited', issue: { number: 7, pull_request: {} },
   comment: { id, user: { login: 'human' }, body: 'Please fix' } },
 })))
 assert.equal(failRead, false)
 assert.deepEqual(Object.keys((await inbox.get(repo, 7))!.comments), ['1', '2'])
})
