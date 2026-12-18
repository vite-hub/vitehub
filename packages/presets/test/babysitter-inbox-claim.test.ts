import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PullRequestInbox, type Claim } from '../src/babysitter/inbox/store.ts'
import { createNodeSqliteInboxStorage } from '../src/babysitter/inbox/storage.ts'
import { snapshotPullRequest, claimStopReason, createClaimStopCheck, claimStateOf } from '../src/babysitter/inbox/claim-state.ts'

async function fixture(clock?: () => number) {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: ['vite-hub/vitehub'], clock})
  await inbox.seed('vite-hub/vitehub', { number: 42, state: 'open', user: { login: 'onmax' }, head: { sha: 'new', ref: 'feature', repo: { full_name: 'vite-hub/vitehub' } }, base: { sha: 'base', ref: 'main' }, headRefOid: 'stale', headRefName: 'stale-branch', title: 'Test', html_url: 'https://github.com/vite-hub/vitehub/pull/42', updated_at: '2026-09-13T00:00:00Z' })
  return inbox
}

test('REST webhook head overrides persisted stale GraphQL aliases for checkout', async () => {
  const inbox = await fixture()
  try {
    const claim = (await inbox.claim(1))[0]!
    assert.ok(claim)
    const pr = snapshotPullRequest(claim.snapshot)
    assert.equal(pr.headRefOid, 'new')
    assert.equal(pr.headRefName, 'feature')
    assert.equal(pr.state, 'OPEN')
    assert.equal(pr.url, 'https://github.com/vite-hub/vitehub/pull/42')
  } finally { await inbox.close() }
})

test('same-head feedback leaves active pass running; new head cancels without network polling', async () => {
  const inbox = await fixture()
  try {
    const claim = (await inbox.claim(1))[0]!
    const current = structuredClone(claim.snapshot)
    current.generation++
    assert.equal(claimStopReason(claim, claimStateOf(current)), undefined)
    current.pr!.head!.sha = 'newer'
    assert.equal(claimStopReason(claim, claimStateOf(current)), 'Pull request head changed.')
  } finally { await inbox.close() }
})

test('terminal webhook and lost lease cancel active pass', async () => {
  const inbox = await fixture()
  try {
    const claim = (await inbox.claim(1))[0]!
    const current = structuredClone(claim.snapshot)
    current.status = 'terminal'
    assert.equal(claimStopReason(claim, claimStateOf(current)), 'Pull request is no longer open.')
    current.lease = 'another-owner'
    assert.equal(claimStopReason(claim, claimStateOf(current)), 'Pull request lease lost.')
  } finally { await inbox.close() }
})

test('new generation remains claimable after old pass parks, without second completion gate', async () => {
  const inbox = await fixture()
  try {
    const old = (await inbox.claim(1))[0]!
    await inbox.ingest('comment', 'issue_comment', { repository: { full_name: 'vite-hub/vitehub' }, issue: { number: 42, pull_request: {} }, action: 'created', comment: { id: 1, body: 'Please fix test', user: { login: 'onmax', type: 'User' } } })
    await inbox.finish(old, { text: 'Waiting for checks' })
    const next = (await inbox.claim(1))[0]!
    assert.ok(next)
    assert.ok(next.generation > old.generation)
    assert.equal(next.snapshot.comments['1']!.body, 'Please fix test')
  } finally { await inbox.close() }
})

test('own repair head proven from provider Git survives cleanup; external head still cancels', async () => {
 const inbox = await fixture()
 try {
  const claim = (await inbox.claim(1))[0]!
  const current = structuredClone(claim.snapshot)
  let reads = 0, cleanup = false
  const check = createClaimStopCheck(claim, async () => claimStateOf(current), async () => { reads++; if (cleanup) throw new Error('provider directory removed'); return 'repair' })
  assert.equal(await check(), undefined)
  assert.equal(reads, 0)
  current.pr!.head!.sha = 'repair'
  assert.equal(await check(), undefined)
  assert.equal(reads, 1)
  cleanup = true
  assert.equal(await check(), undefined)
  assert.equal(reads, 1)
  current.pr!.head!.sha = 'external'
  assert.equal(await check(), 'Pull request head changed.')
  assert.equal(reads, 2)
 } finally { await inbox.close() }
})

test('head change without a provider HEAD match cancels regardless of bot identity', async () => {
 const inbox = await fixture()
 try {
  const claim = (await inbox.claim(1))[0]!, current = structuredClone(claim.snapshot)
  current.pr!.head!.sha = 'external'; current.pr!.user = { login: 'vitehub-bot' }
  for (const providerHead of [undefined, 'different']) {
   const check = createClaimStopCheck(claim, async () => claimStateOf(current), async () => providerHead)
   assert.equal(await check(), 'Pull request head changed.')
  }
  const failed = createClaimStopCheck(claim, async () => claimStateOf(current), async () => { throw new Error('git failed') })
  assert.equal(await failed(), 'Pull request head changed.')
 } finally { await inbox.close() }
})

test('closed PR and lease loss win even after a verified repair push', async () => {
 const inbox = await fixture()
 try {
  const claim = (await inbox.claim(1))[0]!, current = structuredClone(claim.snapshot)
  current.pr!.head!.sha = 'repair'
  const check = createClaimStopCheck(claim, async () => claimStateOf(current), async () => 'repair')
  assert.equal(await check(), undefined)
  current.status = 'terminal'
  assert.equal(await check(), 'Pull request is no longer open.')
  current.status = 'working'; current.lease = 'different'
  assert.equal(await check(), 'Pull request lease lost.')
 } finally { await inbox.close() }
})

test('new remote event during provider HEAD read is rechecked before accepting proof', async () => {
 const inbox = await fixture()
 try {
  const claim = (await inbox.claim(1))[0]!, current = structuredClone(claim.snapshot)
  current.pr!.head!.sha = 'repair'
  const check = createClaimStopCheck(claim, async () => claimStateOf(current), async () => { current.pr!.head!.sha = 'external'; return 'repair' })
  assert.equal(await check(), 'Pull request head changed.')
 } finally { await inbox.close() }
})

test('expired lease cancels before recovery changes its token', async () => {
  const inbox = await fixture()
  try {
    const claim = (await inbox.claim(1))[0]!
    const current = structuredClone(claim.snapshot)
    current.leaseUntil = Date.now() - 1
    assert.equal(claimStopReason(claim, claimStateOf(current)), 'Pull request lease lost.')
  } finally { await inbox.close() }
})

test('an expired owner cannot park a published head before lease recovery changes its token', async () => {
  let now = Date.now()
  const inbox = await fixture(() => now)
  try {
    const claim = (await inbox.claim(1))[0]!
    now = claim.snapshot.leaseUntil
    const finished = await inbox.finish(claim, { text: 'Repair pushed.', wait: { kind: 'checks', headSha: 'published', reason: 'Waiting for CI.', evidenceKey: 'push-receipt' } })
    assert.equal(finished, false)
    const current = await inbox.get('vite-hub/vitehub', 42)
    assert.equal(current?.lease, claim.token)
    assert.equal(current?.status, 'working')
    assert.equal(current?.lastResult, undefined)
  } finally { await inbox.close() }
})

test('durable claim fence rejects a released claim before an irreversible action', async () => {
  const inbox = await fixture()
  try {
    const claim = (await inbox.claim(1))[0]!
    assert.equal(await inbox.isClaimCurrent(claim), true)
    await inbox.release(claim)
    assert.equal(await inbox.isClaimCurrent(claim), false)
  } finally { await inbox.close() }
})

test('stack parents are claimed before older independent work', async () => {
  let now = 1_000
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: ['acme/app'], clock: () => now++ })
  try {
    const pr = (number: number, head: string, base: string) => ({ number, state: 'open', head: { sha: `${head}-sha`, ref: head, repo: { full_name: 'acme/app' } }, base: { ref: base, repo: { full_name: 'acme/app' } }, updated_at: '2026-10-01T00:00:00Z' })
    await inbox.seed('acme/app', pr(3, 'independent', 'main'))
    await inbox.seed('acme/app', pr(1, 'parent', 'main'))
    await inbox.seed('acme/app', pr(2, 'child', 'parent'))
    const claims = await inbox.claim(3)
    assert.deepEqual(claims.map(claim => claim.snapshot.number), [1, 3])
  } finally { await inbox.close() }
})

test('stack children are claimed beside their open parent when the inbox claims them', async () => {
  let now = 1_000
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: ['acme/app'], clock: () => now++, claimStackChildren: true })
  try {
    const pr = (number: number, head: string, base: string) => ({ number, state: 'open', head: { sha: `${head}-sha`, ref: head, repo: { full_name: 'acme/app' } }, base: { ref: base, repo: { full_name: 'acme/app' } }, updated_at: '2026-10-01T00:00:00Z' })
    await inbox.seed('acme/app', pr(1, 'parent', 'main'))
    await inbox.seed('acme/app', pr(2, 'child', 'parent'))
    assert.equal((await inbox.summary()).some(item => item.stackBlocked), false)
    assert.deepEqual((await inbox.claim(2)).map(claim => claim.snapshot.number), [1, 2])
  } finally { await inbox.close() }
})

test('startup releases every held lease and keeps recorded waits', async () => {
  const inbox = await fixture()
  try {
    await inbox.seed('vite-hub/vitehub', { number: 43, state: 'open', head: { sha: 'other', ref: 'other' }, base: { ref: 'main' }, updated_at: '2026-09-13T00:00:00Z' })
    const [first, second] = await inbox.claim(2)
    await inbox.finish(second!, { text: 'Waiting', wait: { headSha: 'other', reason: 'checks', evidenceKey: 'key' } })
    const parked = await inbox.claim(1)
    assert.equal(parked.length, 0)
    assert.equal(await inbox.releaseLeases(), 1)
    const released = await inbox.get('vite-hub/vitehub', first!.snapshot.number)
    assert.equal(released?.lease, null)
    assert.equal(released?.status, 'ready')
    assert.equal((await inbox.get('vite-hub/vitehub', second!.snapshot.number))?.status, 'waiting')
    assert.equal(await inbox.releaseLeases(), 0)
    assert.equal((await inbox.claim(1))[0]?.snapshot.number, first!.snapshot.number)
  } finally { await inbox.close() }
})

test('a verified repair head rejects rollback even if the provider also rolls back', async () => {
 const inbox = await fixture()
 try {
  const claim = (await inbox.claim(1))[0]!, current = structuredClone(claim.snapshot)
  current.pr!.head!.sha = 'repair'
  const check = createClaimStopCheck(claim, async () => claimStateOf(current), async () => current.pr!.head!.sha)
  assert.equal(await check(), undefined)
  current.pr!.head!.sha = claim.snapshot.pr!.head!.sha
  assert.equal(await check(), 'Pull request head changed.')
 } finally { await inbox.close() }
})


test('each successive worker repair head is verified while unrelated heads still cancel', async () => {
  const inbox = await fixture()
  try {
    const claim = (await inbox.claim(1))[0]!, current = structuredClone(claim.snapshot)
    let providerHead = 'repair-first', reads = 0
    const check = createClaimStopCheck(claim, async () => claimStateOf(current), async () => { reads++; return providerHead })
    current.pr!.head!.sha = providerHead
    assert.equal(await check(), undefined)
    assert.equal(reads, 1)
    providerHead = 'repair-second'; current.pr!.head!.sha = providerHead
    assert.equal(await check(), undefined)
    assert.equal(reads, 2)
    assert.equal(await check(), undefined)
    assert.equal(reads, 2, 'an already proven head survives cleanup without repeated Git reads')
    current.pr!.head!.sha = 'external'
    assert.equal(await check(), 'Pull request head changed.')
    assert.equal(reads, 3)
  } finally { await inbox.close() }
})


test('an original-head source rollback cannot park a verified repair head', async () => {
  const inbox = await fixture()
  try {
    const claim = (await inbox.claim(1))[0]!
    await inbox.ingest('repair-push', 'push', { repository: { full_name: 'vite-hub/vitehub' }, ref: 'refs/heads/feature', after: 'repair' })
    await inbox.ingest('rollback-push', 'push', { repository: { full_name: 'vite-hub/vitehub' }, ref: 'refs/heads/feature', after: 'new' })
    const finished = await inbox.finish(claim, { text: 'Repair pushed.', wait: { kind: 'checks', headSha: 'repair', reason: 'Waiting for CI.', evidenceKey: 'push-receipt' }, progress: { kind: 'verified', evidence: 'push:repair' }, verifiedPushHeads: ['repair'] })
    assert.equal(finished, false)
    assert.equal((await inbox.get('vite-hub/vitehub', 42))?.status, 'ready')
    assert.equal((await inbox.get('vite-hub/vitehub', 42))?.wait, undefined)
  } finally { await inbox.close() }
})


test('prospective publication CI association survives opening a new inbox process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'prospective-publication-'))
  const options = { path: join(root, 'inbox.sqlite'), repositories: ['vite-hub/vitehub'] }
  let inbox = new PullRequestInbox(options)
  const head = 'b'.repeat(40)
  try {
    await inbox.seed('vite-hub/vitehub', { number: 42, state: 'open', head: { sha: 'a'.repeat(40), ref: 'feature' }, base: { ref: 'main' } })
    const claim = (await inbox.claim(1))[0]!
    await assert.rejects(inbox.registerProspectivePush(claim, 'unvalidated'), { code: 'INTERNAL_INVARIANT_FAILED', message: /full commit SHA/ })
    assert.equal(await inbox.registerProspectivePush(claim, head), true)
    await inbox.close()
    inbox = new PullRequestInbox(options)
    assert.equal((await inbox.get('vite-hub/vitehub', 42))?.prospectivePush?.token, claim.token)
    await inbox.ingest('ci-before-source-push', 'status', { repository: { full_name: 'vite-hub/vitehub' }, sha: head, context: 'test', state: 'failure' })
    assert.equal((await inbox.get('vite-hub/vitehub', 42))?.statuses.test?.state, 'failure')
    assert.equal((await inbox.get('vite-hub/vitehub', 42))?.sourcePushHead, undefined, 'candidate association is not a verified publication')
    assert.equal(await inbox.release(claim), true)
    assert.equal((await inbox.get('vite-hub/vitehub', 42))?.prospectivePush, undefined)
  } finally { await inbox.close(); await rm(root, { recursive: true, force: true }) }
})

for (const change of ['lease expired', 'external head', 'claim replaced'] as const) {
  test(`prospective publication association is fenced after ${change}`, async () => {
    let now = Date.now()
    const inbox = await fixture(() => now)
    const head = 'b'.repeat(40)
    try {
      const claim = (await inbox.claim(1))[0]!
      assert.equal(await inbox.registerProspectivePush(claim, head), true)
      if (change === 'lease expired') now = claim.snapshot.leaseUntil + 1
      else if (change === 'external head') await inbox.ingest('external-synchronize', 'pull_request', {
        repository: { full_name: 'vite-hub/vitehub' }, action: 'synchronize',
        pull_request: { ...claim.snapshot.pr!, head: { ...claim.snapshot.pr!.head!, sha: 'c'.repeat(40) } },
      })
      else { await inbox.release(claim); await inbox.claim(1) }
      await inbox.ingest('obsolete-candidate-ci', 'status', { repository: { full_name: 'vite-hub/vitehub' }, sha: head, context: 'obsolete', state: 'failure' })
      assert.equal((await inbox.get('vite-hub/vitehub', 42))?.statuses.obsolete, undefined)
      assert.equal(await inbox.registerProspectivePush(claim, 'd'.repeat(40)), false)
    } finally { await inbox.close() }
  })
}

for (const evidence of ['check', 'status'] as const) {
  test(`late ${evidence} for an abandoned candidate cannot mutate a newer synchronized claim`, async () => {
    const inbox = await fixture()
    const abandoned = 'a'.repeat(40), published = 'b'.repeat(40), pending = 'c'.repeat(40)
    try {
      const claim = (await inbox.claim(1))[0]!
      for (const head of [abandoned, published, pending]) {
        const current = (await inbox.get('vite-hub/vitehub', 42))!
        assert.equal(await inbox.registerProspectivePush({ ...claim, generation: current.generation, snapshot: current }, head), true)
      }
      await inbox.ingest('newer-candidate-synchronized', 'pull_request', {
        repository: { full_name: 'vite-hub/vitehub' }, action: 'synchronize',
        pull_request: { ...claim.snapshot.pr!, head: { ...claim.snapshot.pr!.head!, sha: published } },
      })
      const before = (await inbox.get('vite-hub/vitehub', 42))!
      await inbox.ingest('abandoned-candidate-ci', evidence === 'check' ? 'check_run' : 'status', {
        repository: { full_name: 'vite-hub/vitehub' },
        ...(evidence === 'check' ? { check_run: { id: 99, name: 'abandoned', head_sha: abandoned, status: 'completed', conclusion: 'failure', pull_requests: [{ number: 42 }] } }
          : { sha: abandoned, context: 'abandoned', state: 'failure' }),
      })
      const after = (await inbox.get('vite-hub/vitehub', 42))!
      assert.equal(after.checks['check_run:99'], undefined)
      assert.equal(after.statuses.abandoned, undefined)
      assert.equal(after.generation, before.generation)
      assert.equal(after.revision, before.revision)
      await inbox.ingest('still-pending-candidate-ci', 'status', {
        repository: { full_name: 'vite-hub/vitehub' }, sha: pending, context: 'future', state: 'failure',
      })
      assert.equal((await inbox.get('vite-hub/vitehub', 42))?.statuses.future?.state, 'failure', 'a candidate registered after the synchronized head is still pending')
    } finally { await inbox.close() }
  })
}

test('source push overflow fences only the current claim without fabricating a head', async () => {
  const inbox = await fixture()
  const heads = Array.from({ length: 65 }, (_, index) => (index + 1).toString(16).padStart(40, '0'))
  try {
    const claim = (await inbox.claim(1))[0]!
    for (const head of heads) await inbox.ingest(`source-push-${head}`, 'push', {
      repository: { full_name: 'vite-hub/vitehub' }, ref: 'refs/heads/feature', after: head,
    })
    const overflow = (await inbox.get('vite-hub/vitehub', 42))!
    assert.deepEqual(overflow.sourcePushHeads, heads.slice(0, 64), 'retained publication evidence contains only observed heads')
    const head = heads.at(-1)!
    assert.equal(await inbox.finish(claim, { text: 'Repair pushed.',
      wait: { kind: 'checks', headSha: head, reason: 'Waiting for CI.', evidenceKey: 'push-receipt' },
      progress: { kind: 'verified', evidence: `push:${head}` }, verifiedPushHeads: heads,
    }), false, 'overflowed publication custody requires a fresh claim')
    const next = (await inbox.claim(1))[0]!
    assert.ok(next)
    assert.deepEqual(next.snapshot.sourcePushHeads, [])
    assert.equal(await inbox.registerProspectivePush(next, 'f'.repeat(40)), true, 'a new claim can publish normally')
  } finally { await inbox.close() }
})

test('claims reviewed heads, then green heads, before PRs that need a model pass', async () => {
  const repository = 'vite-hub/vitehub'
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository] })
  try {
    const seed = (number: number, head: string, extra: Record<string, unknown> = {}) => inbox.seed(repository, { number, state: 'open', user: { login: 'dev' },
      head: { sha: head, ref: `fix-${number}` }, base: { ref: 'main' }, updated_at: '2026-10-01T00:00:00Z', ...extra })
    await seed(1, 'h1')
    await seed(2, 'h2')
    await seed(3, 'h3')
    await inbox.ingest('green', 'check_run', { repository: { full_name: repository }, action: 'completed',
      check_run: { id: 20, name: 'ci', head_sha: 'h2', status: 'completed', conclusion: 'success', app: { id: 5 }, pull_requests: [{ number: 2 }] } })
    await inbox.setMeta(`review-assessment:${repository}#3`, { version: 2, head: 'h3', evidenceKey: 'key', feedback: [] })
    assert.equal((await inbox.summary()).find(item => item.number === 2)?.mergeReady, true)
    assert.equal((await inbox.summary()).find(item => item.number === 1)?.mergeReady, false)
    assert.deepEqual((await inbox.claim(3)).map(claim => claim.snapshot.number), [3, 2, 1])
  } finally { await inbox.close() }
})

test('a review stored for an older head does not move a PR forward', async () => {
  const repository = 'vite-hub/vitehub'
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository] })
  try {
    for (const number of [1, 2]) await inbox.seed(repository, { number, state: 'open', head: { sha: `h${number}`, ref: `fix-${number}` }, base: { ref: 'main' } })
    await inbox.setMeta(`review-assessment:${repository}#2`, { version: 2, head: 'old', evidenceKey: 'key', feedback: [] })
    assert.deepEqual((await inbox.claim(2)).map(claim => claim.snapshot.number), [1, 2])
  } finally { await inbox.close() }
})

test('a claim keeps its head across unrelated events, but not across a source push or a lost lease', async () => {
  let now = 1_000
  const inbox = await fixture(() => now)
  try {
    const claim = (await inbox.claim(1))[0]!
    await inbox.ingest('comment-during-pass', 'issue_comment', { repository: { full_name: 'vite-hub/vitehub' }, issue: { number: 42, pull_request: {} }, action: 'created', comment: { id: 1, body: 'Looks fine', user: { login: 'review-bot[bot]', type: 'Bot' } } })
    assert.equal(await inbox.isClaimCurrent(claim), false)
    assert.equal(await inbox.holdsClaimedHead(claim), true)
    await inbox.ingest('same-head-push', 'push', { repository: { full_name: 'vite-hub/vitehub' }, ref: 'refs/heads/feature', after: 'new' })
    assert.equal(await inbox.holdsClaimedHead(claim), true)
    now += 24 * 60 * 60_000
    assert.equal(await inbox.holdsClaimedHead(claim), false)
  } finally { await inbox.close() }
  const pushed = await fixture()
  try {
    const claim = (await pushed.claim(1))[0]!
    await pushed.ingest('external-push', 'push', { repository: { full_name: 'vite-hub/vitehub' }, ref: 'refs/heads/feature', after: 'external' })
    assert.equal((await pushed.get('vite-hub/vitehub', 42))?.pr?.head?.sha, 'new')
    assert.equal(await pushed.holdsClaimedHead(claim), false)
  } finally { await pushed.close() }
})

test('claims main repairs, then priority-labelled PRs, before reviewed heads', async () => {
  const repository = 'vite-hub/vitehub'
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], priorityLabels: ['Agent:Priority'], mainRepairBranchPrefix: 'repair-main-' })
  try {
    const seed = (number: number, ref: string, labels: unknown[] = []) => inbox.seed(repository, { number, state: 'open', user: { login: 'dev' },
      head: { sha: `h${number}`, ref }, base: { ref: 'main' }, labels, updated_at: '2026-10-01T00:00:00Z' })
    await seed(1, 'fix-1')
    await seed(2, 'fix-2', [{ name: 'agent:priority' }])
    await seed(3, 'repair-main-0123abcd')
    await seed(4, 'fix-4', [{ name: 'docs' }])
    await inbox.setMeta(`review-assessment:${repository}#1`, { version: 2, head: 'h1', evidenceKey: 'key', feedback: [] })
    assert.deepEqual((await inbox.claim(4)).map(claim => claim.snapshot.number), [3, 2, 1, 4])
  } finally { await inbox.close() }
})

test('a main repair never exhausts its no-progress budget', async () => {
  const repository = 'vite-hub/vitehub'
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], budgets: { noProgress: 1 }, mainRepairBranchPrefix: 'repair-main-' })
  try {
    await inbox.seed(repository, { number: 1, state: 'open', head: { sha: 'h1', ref: 'repair-main-0123abcd' }, base: { ref: 'main' } })
    await inbox.seed(repository, { number: 2, state: 'open', head: { sha: 'h2', ref: 'fix-2' }, base: { ref: 'main' } })
    for (const claim of await inbox.claim(2)) assert.ok(await inbox.finish(claim, { text: 'no change', retry: true, progress: { kind: 'no-progress' } }))
    assert.equal((await inbox.get(repository, 1))?.progressBudget?.exhausted, false)
    assert.equal((await inbox.get(repository, 2))?.progressBudget?.exhausted, true)
  } finally { await inbox.close() }
})

test('a fold into a parent branch and the parent merge never hold their fences at the same time', async () => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: ['vite-hub/vitehub'], claimStackChildren: true })
  const pr = (number: number, head: string, base: string) => ({ number, state: 'open', user: { login: 'onmax' }, head: { sha: `${head}-sha`, ref: head, repo: { full_name: 'vite-hub/vitehub' } },
    base: { sha: 'base', ref: base }, title: 'Test', html_url: `https://github.com/vite-hub/vitehub/pull/${number}`, updated_at: '2026-09-13T00:00:00Z' })
  try {
    await inbox.seed('vite-hub/vitehub', pr(1, 'parent', 'main'))
    await inbox.seed('vite-hub/vitehub', pr(2, 'child', 'parent'))
    const claims = await inbox.claim(2)
    const parent = claims.find(claim => claim.snapshot.number === 1)!
    const child = claims.find(claim => claim.snapshot.number === 2)!
    assert.equal(await inbox.beginDirectMerge(child, 'child-sha', true, 1), true)
    assert.equal(await inbox.foldingChild('vite-hub/vitehub', 1), 2)
    assert.equal(await inbox.beginDirectMerge(parent, 'parent-sha', true), false)
    assert.equal(await inbox.clearDirectMerge('vite-hub/vitehub', 2, child.token), true)
    assert.equal(await inbox.foldingChild('vite-hub/vitehub', 1), undefined)
    assert.equal(await inbox.beginDirectMerge(parent, 'parent-sha', true), true)
    await inbox.deleteMeta('direct-merge:vite-hub/vitehub:2')
    assert.equal(await inbox.beginDirectMerge(child, 'child-sha', true, 1), false)
  } finally { await inbox.close() }
})

test('a fold stops holding the parent once the folded child closes', async () => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: ['vite-hub/vitehub'], claimStackChildren: true })
  const pr = (number: number, head: string, base: string, state = 'open') => ({ number, state, user: { login: 'onmax' }, head: { sha: `${head}-sha`, ref: head, repo: { full_name: 'vite-hub/vitehub' } },
    base: { sha: 'base', ref: base }, title: 'Test', html_url: `https://github.com/vite-hub/vitehub/pull/${number}`, updated_at: '2026-09-13T00:00:00Z' })
  try {
    await inbox.seed('vite-hub/vitehub', pr(1, 'parent', 'main'))
    await inbox.seed('vite-hub/vitehub', pr(2, 'first', 'parent'))
    await inbox.seed('vite-hub/vitehub', pr(3, 'second', 'parent'))
    const claims = await inbox.claim(3)
    const claim = (number: number) => claims.find(item => item.snapshot.number === number)!
    assert.equal(await inbox.beginDirectMerge(claim(2), 'first-sha', true, 1), true)
    assert.equal(await inbox.foldingChild('vite-hub/vitehub', 1), 2)
    await inbox.seed('vite-hub/vitehub', { ...pr(2, 'first', 'parent', 'closed'), updated_at: '2026-09-14T00:00:00Z' })
    assert.equal(await inbox.foldingChild('vite-hub/vitehub', 1), undefined)
    assert.equal(await inbox.beginDirectMerge(claim(3), 'second-sha', true, 1), true)
    await inbox.seed('vite-hub/vitehub', { ...pr(2, 'first', 'parent'), updated_at: '2026-09-15T00:00:00Z' })
    assert.equal(await inbox.directMergeAttempt('vite-hub/vitehub', 2), undefined)
    assert.equal(await inbox.foldingChild('vite-hub/vitehub', 1), 3)
  } finally { await inbox.close() }
})

test('a sibling fold never replaces an earlier fold that still holds the parent', async () => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: ['vite-hub/vitehub'], claimStackChildren: true })
  const pr = (number: number, head: string, base: string) => ({ number, state: 'open', user: { login: 'onmax' }, head: { sha: `${head}-sha`, ref: head, repo: { full_name: 'vite-hub/vitehub' } },
    base: { sha: 'base', ref: base }, title: 'Test', html_url: `https://github.com/vite-hub/vitehub/pull/${number}`, updated_at: '2026-09-13T00:00:00Z' })
  try {
    await inbox.seed('vite-hub/vitehub', pr(1, 'parent', 'main'))
    await inbox.seed('vite-hub/vitehub', pr(2, 'first', 'parent'))
    await inbox.seed('vite-hub/vitehub', pr(3, 'second', 'parent'))
    const claims = await inbox.claim(3)
    const claim = (number: number) => claims.find(item => item.snapshot.number === number)!
    assert.equal(await inbox.beginDirectMerge(claim(2), 'first-sha', true, 1), true)
    assert.equal(await inbox.beginDirectMerge(claim(3), 'second-sha', true, 1), false)
    assert.equal(await inbox.clearDirectMerge('vite-hub/vitehub', 3, claim(3).token), false)
    assert.equal(await inbox.foldingChild('vite-hub/vitehub', 1), 2)
    assert.equal(await inbox.beginDirectMerge(claim(1), 'parent-sha', true), false)
    assert.equal(await inbox.clearDirectMerge('vite-hub/vitehub', 2, claim(2).token), true)
    assert.equal(await inbox.beginDirectMerge(claim(3), 'second-sha', true, 1), true)
  } finally { await inbox.close() }
})

test('claimState from columns stops a pass exactly like the full snapshot', async () => {
  let now = Date.now()
  const repository = 'vite-hub/vitehub'
  const seed = (inbox: PullRequestInbox, sha: string, state = 'open') => inbox.seed(repository, { number: 42, state, user: { login: 'onmax' }, head: { sha, ref: 'feature', repo: { full_name: repository } }, base: { sha: 'base', ref: 'main' }, title: 'Test', html_url: 'https://github.com/vite-hub/vitehub/pull/42', updated_at: '2026-09-13T00:00:00Z' })
  const cases: Array<[string, string | undefined, (inbox: PullRequestInbox, claim: Claim) => Promise<unknown>, string?]> = [
    ['unchanged', undefined, async () => {}],
    ['lease released', 'Pull request lease lost.', (inbox, claim) => inbox.release(claim)],
    ['lease expired', 'Pull request lease lost.', async (_inbox, claim) => { now = claim.snapshot.leaseUntil }],
    ['closed', 'Pull request is no longer open.', inbox => seed(inbox, 'new', 'closed')],
    ['uppercase CLOSED', 'Pull request is no longer open.', inbox => seed(inbox, 'new', 'CLOSED')],
    ['head changed', 'Pull request head changed.', inbox => seed(inbox, 'newer')],
    ['accepted self head', undefined, inbox => seed(inbox, 'repair'), 'repair'],
  ]
  for (const [name, expected, change, accepted] of cases) {
    now = Date.now()
    const inbox = await fixture(() => now)
    try {
      const claim = (await inbox.claim(1))[0]!
      await change(inbox, claim)
      const columns = await inbox.claimState(repository, 42), full = await inbox.get(repository, 42)
      assert.equal(claimStopReason(claim, columns, accepted, inbox.now()), expected, name)
      assert.equal(claimStopReason(claim, full && claimStateOf(full), accepted, inbox.now()), expected, name)
      assert.deepEqual(columns, full && claimStateOf(full), name)
    } finally { await inbox.close() }
  }
  const inbox = await fixture()
  try {
    assert.equal(await inbox.claimState(repository, 404), undefined)
    assert.equal(claimStopReason((await inbox.claim(1))[0]!, await inbox.claimState(repository, 404)), 'Pull request lease lost.')
  } finally { await inbox.close() }
})

test('claim prefilters recoveryOnly, onlyBlocked, and skipCandidate from columns without reading excluded snapshots', async () => {
  let now = 1_000
  const repository = 'vite-hub/vitehub'
  const root = await mkdtemp(join(tmpdir(), 'inbox-claim-prefilter-'))
  const path = join(root, 'inbox.sqlite')
  const base = createNodeSqliteInboxStorage(path)
  const statements: Array<[string, unknown[]]> = []
  const track = <T extends { execute: (sql: string, args?: unknown[]) => Promise<unknown> }>(executor: T): T => ({
    ...executor,
    execute: async (sql: string, args: unknown[] = []) => {
      statements.push([sql, args])
      return await executor.execute(sql, args)
    },
  })
  const storage = { ...track(base), transaction: <T>(run: Parameters<typeof base.transaction<T>>[0]) => base.transaction(tx => run(track(tx))) }
  const inbox = new PullRequestInbox({ storage, repositories: [repository], clock: () => now, priorityLabels: ['Agent:Priority'], budgets: { noProgress: 1 } })
  try {
    const seedPr = (number: number, labels: unknown[] = []) => inbox.seed(repository, {
      number, state: 'open', user: { login: 'onmax' }, labels,
      head: { sha: `head-${number}`, ref: `fix-${number}`, repo: { full_name: repository } },
      base: { sha: 'base', ref: 'main', repo: { full_name: repository } },
      updated_at: '2026-10-01T00:00:00Z',
    })
    await seedPr(1)
    await seedPr(2)
    await seedPr(3)
    await seedPr(4, [{ name: 'agent:priority' }])
    await seedPr(5)

    const [blockedClaim] = await inbox.claim(1, { only: s => s.number === 2 })
    assert.equal(await inbox.finish(blockedClaim!, { text: 'no progress', retry: true, progress: { kind: 'no-progress' } }), true)
    await inbox.ingest('blocked-retry', 'check_run', { repository: { full_name: repository }, action: 'completed',
      check_run: { id: 20, name: 'ci', head_sha: 'head-2', status: 'completed', conclusion: 'failure', pull_requests: [{ number: 2 }] } })

    const [recoveryClaim] = await inbox.claim(1, { only: s => s.number === 3 })
    assert.equal(await inbox.finish(recoveryClaim!, { text: 'waiting', progress: { kind: 'no-progress' }, wait: { kind: 'checks', reason: 'checks', evidenceKey: 'k3' } }), true)
    assert.equal(await inbox.wake((await inbox.get(repository, 3))!, 'ci-recovery:head-3', { recovery: true }), true)

    const pr1 = (await inbox.get(repository, 1))!
    const snapshotReads = () => statements.filter(([sql]) => sql.startsWith('SELECT value, summary FROM ')).map(([, args]) => Number(args[2]))

    statements.length = 0
    const recovery = await inbox.claim(5, { recoveryOnly: true, includeBlocked: true })
    assert.deepEqual(recovery.map(claim => claim.snapshot.number), [3])
    assert.deepEqual(snapshotReads(), [3])

    statements.length = 0
    assert.deepEqual(await inbox.claim(5, { recoveryOnly: true, includeBlocked: true }), [])
    assert.deepEqual(snapshotReads(), [])

    statements.length = 0
    const blocked = await inbox.claim(5, { onlyBlocked: true })
    assert.deepEqual(blocked.map(claim => claim.snapshot.number), [2])
    assert.deepEqual(snapshotReads(), [2])

    statements.length = 0
    const stamped = `${pr1.generation}:${pr1.revision ?? 0}`
    const normal = await inbox.claim(5, { skipCandidate: candidate => candidate.number === 1 && `${candidate.generation}:${candidate.revision}` === stamped })
    assert.deepEqual(normal.map(claim => claim.snapshot.number), [4, 5])
    assert.deepEqual(snapshotReads(), [4, 5])
    const candidateQuery = statements.find(([sql]) => sql.includes('AS base_repository'))!
    assert.equal(candidateQuery[0].includes('p.value'), false)
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${candidateQuery[0]}`).all(...(candidateQuery[1] as Array<string | number | null>)).map(row => String(row.detail)).join('\n')
      assert.match(plan, /SEARCH c USING COVERING INDEX vitehub_babysitter_pull_requests_base/)
    } finally { db.close() }

    await inbox.ingest('pr1-pending', 'status', { repository: { full_name: repository }, sha: 'head-1', context: 'ci', state: 'pending' })
    const resumed = await inbox.claim(5, { skipCandidate: candidate => candidate.number === 1 && `${candidate.generation}:${candidate.revision}` === stamped })
    assert.deepEqual(resumed.map(claim => claim.snapshot.number), [1])
  } finally {
    await inbox.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('isClaimCurrent checks lease, generation, revision, and expiry from columns without reading snapshot JSON', async () => {
  let now = 1_000
  const repository = 'vite-hub/vitehub'
  const base = createNodeSqliteInboxStorage(':memory:')
  const statements: string[] = []
  const track = <T extends { execute: (sql: string, args?: unknown[]) => Promise<unknown> }>(executor: T): T => ({
    ...executor,
    execute: async (sql: string, args?: unknown[]) => {
      statements.push(sql)
      return await executor.execute(sql, args)
    },
  })
  const storage = { ...track(base), transaction: <T>(run: Parameters<typeof base.transaction<T>>[0]) => base.transaction(tx => run(track(tx))) }
  const inbox = new PullRequestInbox({ storage, repositories: [repository], clock: () => now })
  try {
    await inbox.seed(repository, { number: 42, state: 'open', user: { login: 'onmax' }, head: { sha: 'head-42', ref: 'fix-42' }, base: { sha: 'base', ref: 'main' }, updated_at: '2026-10-01T00:00:00Z' })
    const [claim] = await inbox.claim(1)
    assert.ok(claim)

    statements.length = 0
    assert.equal(await inbox.isClaimCurrent(claim), true)
    assert.equal(statements.some(sql => sql.includes('SELECT value')), false)

    now = claim.snapshot.leaseUntil
    assert.equal(await inbox.isClaimCurrent(claim), false)
    now = 1_000
    assert.equal(await inbox.isClaimCurrent(claim), true)

    await inbox.ingest('pending-revision', 'status', { repository: { full_name: repository }, sha: 'head-42', context: 'deploy', state: 'pending' })
    statements.length = 0
    assert.equal(await inbox.isClaimCurrent(claim), false)
    assert.equal(statements.some(sql => sql.includes('SELECT value')), false)
  } finally { await inbox.close() }
})

test('schema v2 databases migrate to v3 and preserve priority, recovery, revision, and stack-parent behavior', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inbox-v2-migrate-'))
  const path = join(root, 'inbox.sqlite')
  const repository = 'vite-hub/vitehub'
  const snapshot = (number: number, patch: Record<string, unknown> = {}) => ({
    repository, number, generation: 2, handled: 1, dirtyAt: 100 + number, nextAt: 0, status: 'ready',
    lease: null, leaseUntil: 0, attempts: 0, hydrated: false, refresh: false, feedbackRefresh: false,
    comments: {}, reviews: {}, reviewComments: {}, checks: {}, statuses: {}, threads: [], reasons: ['bootstrap'],
    pr: { number, state: 'open', user: { login: 'onmax' }, head: { sha: `head-${number}`, ref: `fix-${number}`, repo: { full_name: repository } }, base: { sha: 'base', ref: 'main', repo: { full_name: repository } }, updated_at: '2026-10-01T00:00:00Z' },
    ...patch,
  })
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      CREATE TABLE vitehub_babysitter_schema_version (version INTEGER PRIMARY KEY);
      CREATE TABLE vitehub_babysitter_pull_requests (
        scope TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, status TEXT NOT NULL,
        generation INTEGER NOT NULL, handled INTEGER NOT NULL, dirty_at INTEGER NOT NULL, next_at INTEGER NOT NULL, lease TEXT,
        lease_until INTEGER NOT NULL, waiting INTEGER NOT NULL, progress_blocked INTEGER NOT NULL, state TEXT, head_sha TEXT,
        head_ref TEXT, base_ref TEXT, wait_head TEXT, lease_heads TEXT, summary TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY(scope, repository, number)
      );
      CREATE INDEX vitehub_babysitter_pull_requests_head ON vitehub_babysitter_pull_requests(scope, repository, state, head_sha);
      CREATE INDEX vitehub_babysitter_pull_requests_refs ON vitehub_babysitter_pull_requests(scope, repository, state, head_ref, base_ref);
      CREATE INDEX vitehub_babysitter_pull_requests_queue ON vitehub_babysitter_pull_requests(scope, status, dirty_at);
      CREATE TABLE vitehub_babysitter_deliveries (scope TEXT NOT NULL, id TEXT NOT NULL, event TEXT, received INTEGER NOT NULL, payload TEXT, result TEXT, PRIMARY KEY(scope, id));
      CREATE INDEX vitehub_babysitter_deliveries_received ON vitehub_babysitter_deliveries(scope, received);
      CREATE TABLE vitehub_babysitter_meta (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY(scope, key));
      INSERT INTO vitehub_babysitter_schema_version (version) VALUES (2);
    `)
    const insert = db.prepare(`INSERT INTO vitehub_babysitter_pull_requests
      (scope, repository, number, status, generation, handled, dirty_at, next_at, lease, lease_until, waiting, progress_blocked, state, head_sha, head_ref, base_ref, wait_head, lease_heads, summary, value)
      VALUES ('', ?, ?, ?, ?, ?, ?, 0, NULL, 0, 0, 0, ?, ?, ?, ?, NULL, NULL, ?, ?)`)
    const add = (row: ReturnType<typeof snapshot>, rawValue?: string) => {
      const pr = row.pr as { state: string; head: { sha: string; ref: string }; base: { ref: string } }
      const summary = JSON.stringify({ repository, number: row.number, head: pr.head.sha, mergeReady: false, generation: row.generation, handled: row.handled, status: row.status, reasons: row.reasons, dirty: row.generation > row.handled, attempts: 0, nextAt: 0 })
      insert.run(repository, row.number, row.status, row.generation, row.handled, row.dirtyAt, pr.state, pr.head.sha, pr.head.ref, pr.base.ref, summary, rawValue ?? JSON.stringify(row))
    }
    add(snapshot(1, { revision: 4, pr: { number: 1, state: 'open', user: { login: 'onmax' }, head: { sha: 'head-1', ref: 'parent', repo: { full_name: repository } }, base: { sha: 'base', ref: 'main', repo: { full_name: repository } } } }))
    add(snapshot(2, { pr: { number: 2, state: 'open', user: { login: 'onmax' }, head: { sha: 'head-2', ref: 'child', repo: { full_name: repository } }, base: { sha: 'base', ref: 'parent', repo: { full_name: repository } } } }))
    add(snapshot(3, { revision: 7, pr: { number: 3, state: 'open', user: { login: 'onmax' }, labels: [{ name: 'Agent:Priority' }, 'Bug'], head: { sha: 'head-3', ref: 'fix-3', repo: { full_name: 'fork/vitehub' } }, base: { sha: 'base', ref: 'main', repo: { full_name: repository } } } }))
    add(snapshot(4, { pr: { number: 4, state: 'open', user: { login: 'onmax' }, head: { sha: 'head-4', ref: 'fork-child', repo: { full_name: repository } }, base: { sha: 'base', ref: 'fix-3', repo: { full_name: repository } } } }))
    add(snapshot(5, { recoveryHead: 'head-5' }))
    add(snapshot(6, { status: 'terminal', generation: 1, handled: 1 }), '{not valid json')
  } finally { db.close() }

  const inbox = new PullRequestInbox({ path, repositories: [repository], priorityLabels: ['agent:priority'] })
  try {
    const summary = await inbox.summary()
    assert.equal(summary.find(item => item.number === 2)?.stackBlocked, true)
    assert.equal(summary.find(item => item.number === 4)?.stackBlocked, undefined)

    const [recovery] = await inbox.claim(1, { recoveryOnly: true, includeBlocked: true })
    assert.equal(recovery?.snapshot.number, 5)

    const [priority] = await inbox.claim(1)
    assert.equal(priority?.snapshot.number, 3)
    assert.equal(priority?.snapshot.revision, 7)
    assert.equal(await inbox.isClaimCurrent(priority!), true)

    const remaining = await inbox.claim(5, { skipCandidate: candidate => candidate.number === 1 && candidate.revision === 4 })
    assert.deepEqual(remaining.map(claim => claim.snapshot.number), [4])

    const [parent] = await inbox.claim(1)
    assert.equal(parent?.snapshot.number, 1)
    assert.equal(await inbox.isClaimCurrent(parent!), true)
  } finally {
    await inbox.close()
    await rm(root, { recursive: true, force: true })
  }
})
