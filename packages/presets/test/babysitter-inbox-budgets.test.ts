import { test } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { budgetParks, PullRequestInbox } from '../src/babysitter/inbox/store.ts'
import { dailyPassResumeAt, repairPushAllowance } from '../src/babysitter/inbox/budgets.ts'

const repository = 'vite-hub/vitehub'
const pr = (head = 'a') => ({ number: 7, state: 'open', head: { sha: head, ref: 'fix' }, base: { ref: 'main' } })
function create(path = ':memory:') { return new PullRequestInbox({ path, repositories: [repository], budgets: { providerRetries: 3, noProgress: 3 }, clock: () => Date.now() + 60 * 60_000 }) }
function memory(t: { onTestFinished: (fn: () => void) => void }) { const inbox = create(); t.onTestFinished(() => inbox.close()); return inbox }
async function wake(inbox: PullRequestInbox, id: number) {
  await inbox.ingest(String(id), 'issue_comment', { repository: { full_name: repository }, issue: { number: 7, pull_request: {} }, comment: { id, body: `feedback ${id}` } })
}

test('persisted progress budgets are validated by both snapshot readers', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-budgets-'))
  const path = join(directory, 'inbox.sqlite')
  const inbox = create(path)
  const db = new DatabaseSync(path)
  t.onTestFinished(async () => { db.close(); await inbox.close(); rmSync(directory, { recursive: true, force: true }) })
  await inbox.seed(repository, pr())
  const snapshot = (await inbox.get(repository, 7))!
  db.prepare('UPDATE vitehub_babysitter_pull_requests SET value=? WHERE repository=? AND number=?')
    .run(JSON.stringify({ ...snapshot, progressBudget: { head: 'a', limit: -1 } }), repository, 7)
  await assert.rejects(async () => inbox.get(repository, 7))
  assert.deepEqual(await inbox.all(), [])
})

test('one invalid row does not stop claims, wait evaluation or the summary', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-budgets-'))
  const path = join(directory, 'inbox.sqlite')
  const invalid: Array<{ repository: string; number: number }> = []
  const inbox = new PullRequestInbox({ path, repositories: [repository], budgets: { noProgress: 3 }, invalidRow: ({ repository, number }) => { invalid.push({ repository, number }) } })
  const db = new DatabaseSync(path)
  t.onTestFinished(async () => { db.close(); await inbox.close(); rmSync(directory, { recursive: true, force: true }) })
  await inbox.seed(repository, pr())
  await inbox.seed(repository, { number: 8, state: 'open', head: { sha: 'b', ref: 'other' }, base: { ref: 'main' } })
  const snapshot = (await inbox.get(repository, 7))!
  const bad = { ...snapshot, progressBudget: { head: 'a', limit: 3, count: 0, exhausted: false, creditedEvidence: [], grants: ['unknown'] } }
  db.prepare('UPDATE vitehub_babysitter_pull_requests SET value=?, summary=? WHERE repository=? AND number=?')
    .run(JSON.stringify(bad), JSON.stringify({ repository, number: 7, generation: 1, handled: 0, status: 'ready', reasons: [], dirty: true, attempts: 0, nextAt: 0, progressBudget: bad.progressBudget }), repository, 7)
  assert.deepEqual((await inbox.summary()).map(item => item.number), [8])
  assert.deepEqual((await inbox.claim(2)).map(claim => claim.snapshot.number), [8])
  assert.deepEqual(await inbox.waitsToEvaluate(true, true), [])
  await inbox.recoverLeases()
  // Each invalid row is reported once per process, not on every reconcile.
  assert.deepEqual(invalid, [{ repository, number: 7 }])
})

test('initial provider attempt plus three retries stop across restart and two store handles', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-budgets-'))
  t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'inbox.sqlite')
  let inbox = create(path)
  const peer = create(path)
  t.onTestFinished(async () => { await inbox.close(); await peer.close() })
  for (let index = 0; index < 4; index++) {
    const token = await (index % 2 ? peer : inbox).reserveProviderAttempt('account')
    assert.ok(token)
    assert.ok(await inbox.finishProviderAttempt(token, 'retryable-failure'))
    assert.equal(await peer.finishProviderAttempt(token, 'retryable-failure'), false)
  }
  await inbox.close(); inbox = create(path)
  assert.equal(await inbox.reserveProviderAttempt('account'), undefined)
  assert.equal(await peer.reserveProviderAttempt('account'), undefined)
  assert.equal((await inbox.providerBudget('account'))?.failures.length, 4)
  const pending = []
  for (let index = 0; index < 4; index++) pending.push(await inbox.reserveProviderAttempt('different-account'))
  assert.ok(pending.every(Boolean))
  await inbox.close(); inbox = create(path)
  assert.equal(await inbox.reserveProviderAttempt('different-account'), undefined)
  await inbox.resetProviderBudget('account', 'Operator confirmed quota restored')
  assert.ok(await peer.reserveProviderAttempt('account'))
})

test('successful provider calls do not consume retries; unrelated errors do not impose a quota stop', async t => {
  const inbox = memory(t)
  for (let index = 0; index < 10; index++) {
    const token = (await inbox.reserveProviderAttempt('account'))!
    assert.ok(token)
    await inbox.finishProviderAttempt(token, index % 2 ? 'success' : 'other-failure')
  }
  assert.deepEqual((await inbox.providerBudget('account'))?.failures, [])
})

test('pending dispatches bound parallel admission and crash recovery fails closed', async t => {
  const inbox = memory(t)
  const tokens = []
  for (let index = 0; index < 4; index++) tokens.push((await inbox.reserveProviderAttempt('account'))!)
  assert.ok(tokens.every(Boolean))
  assert.equal(await inbox.reserveProviderAttempt('account'), undefined)
  await inbox.finishProviderAttempt(tokens[0]!, 'success')
  assert.ok(await inbox.reserveProviderAttempt('account'))
  await inbox.resetProviderBudget('account', 'Operator inspected interrupted dispatches')
  assert.equal(await inbox.finishProviderAttempt(tokens[1]!, 'retryable-failure'), false)
})

test('out-of-order successes and failures cannot clear newer failures or charge older failures', async t => {
  const inbox = memory(t)
  const first = (await inbox.reserveProviderAttempt('account'))!
  const second = (await inbox.reserveProviderAttempt('account'))!
  await inbox.finishProviderAttempt(second, 'retryable-failure')
  await inbox.finishProviderAttempt(first, 'success')
  assert.deepEqual((await inbox.providerBudget('account'))?.failures, [second.attempt])
  const third = (await inbox.reserveProviderAttempt('account'))!
  const fourth = (await inbox.reserveProviderAttempt('account'))!
  await inbox.finishProviderAttempt(fourth, 'success')
  await inbox.finishProviderAttempt(third, 'retryable-failure')
  assert.deepEqual((await inbox.providerBudget('account'))?.failures, [])
})

test('three explicit no-progress completions stop regardless of result text, retry flag or webhook', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  for (let index = 0; index < 3; index++) {
    await wake(inbox, index)
    const claim = (await inbox.claim(1))[0]!
    assert.ok(claim)
    await inbox.finish(claim, { text: 'I made progress!', progress: { kind: 'no-progress' } })
    assert.equal(await inbox.finish(claim, { text: 'duplicate', progress: { kind: 'no-progress' } }), false)
  }
  await wake(inbox, 4)
  assert.equal((await inbox.claim(1)).length, 0)
  assert.equal((await inbox.summary())[0]?.progressBudget?.count, 3)
  assert.equal(await inbox.resetProgressBudget(repository, 7, 'stale-head', 'Operator retry'), false)
  assert.ok(await inbox.resetProgressBudget(repository, 7, 'a', 'Operator investigated missing permission'))
  assert.equal((await inbox.claim(1)).length, 1)
  assert.equal(await inbox.resetProgressBudget(repository, 7, 'a', 'Cannot reset an active claim'), false)
})

test('exhausted same-head deliveries persist feedback and closure without queueing stale work', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  for (let index = 0; index < 3; index++) {
    await wake(inbox, index)
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'waiting', progress: { kind: 'no-progress' } })
  }
  const feedback = {
    repository: { full_name: repository }, issue: { number: 7, pull_request: {} },
    comment: { id: 9, body: 'New feedback after exhaustion' },
  }
  assert.deepEqual(await inbox.ingest('feedback', 'issue_comment', feedback), { accepted: true, updated: [7], queued: [] })
  assert.equal((await inbox.get(repository, 7))?.comments['9']?.body, feedback.comment.body)
  assert.equal((await inbox.claim(1)).length, 0)
  assert.equal((await inbox.ingest('feedback', 'issue_comment', feedback)).duplicate, true)

  const closed = { repository: { full_name: repository }, action: 'closed', pull_request: { ...pr(), state: 'closed' } }
  assert.deepEqual(await inbox.ingest('closed', 'pull_request', closed), { accepted: true, updated: [7], queued: [] })
  assert.equal((await inbox.get(repository, 7))?.pr?.state, 'closed')
  assert.equal((await inbox.get(repository, 7))?.status, 'terminal')
  assert.equal((await inbox.ingest('closed', 'pull_request', closed)).duplicate, true)
  assert.equal(await inbox.resetProgressBudget(repository, 7, 'a', 'Operator retry'), false)
  assert.equal((await inbox.claim(1)).length, 0)
})

test('a person commenting on an exhausted head resets its budget; a bot gives one more pass', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  for (let index = 0; index < 3; index++) {
    await wake(inbox, index)
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'waiting', progress: { kind: 'no-progress' } })
  }
  const comment = (id: number, login: string, type: string) => inbox.ingest(`comment-${id}`, 'issue_comment', {
    repository: { full_name: repository }, issue: { number: 7, pull_request: {} }, sender: { login, type },
    comment: { id, body: `feedback ${id}`, user: { login, type } },
  })
  assert.deepEqual((await comment(20, 'review-bot[bot]', 'Bot')).queued, [7])
  const granted = (await inbox.claim(1))[0]!
  assert.equal(granted.snapshot.progressBudget?.count, 2)
  await inbox.finish(granted, { text: 'waiting', progress: { kind: 'no-progress' } })
  assert.deepEqual((await comment(22, 'review-bot[bot]', 'Bot')).queued, [])
  assert.equal((await inbox.claim(1)).length, 0)
  assert.deepEqual((await comment(21, 'maintainer', 'User')).queued, [7])
  const budget = (await inbox.get(repository, 7))?.progressBudget
  assert.equal(budget?.exhausted, false)
  assert.equal(budget?.count, 0)
  assert.equal(budget?.resetReason, 'issue_comment:maintainer')
  assert.equal((await inbox.claim(1)).length, 1)
})

test('new heads get a fresh budget and stale completions cannot charge them', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  const old = (await inbox.claim(1))[0]!
  await inbox.seed(repository, pr('b'))
  await inbox.finish(old, { text: 'old pass', progress: { kind: 'no-progress' } })
  assert.equal((await inbox.get(repository, 7))?.progressBudget, undefined)
  const current = (await inbox.claim(1))[0]!
  assert.equal(current.snapshot.pr?.head?.sha, 'b')
  await inbox.finish(current, { text: 'pass', progress: { kind: 'no-progress' } })
  assert.equal((await inbox.get(repository, 7))?.progressBudget?.count, 1)
})

test('host-verified new evidence resets consecutive no-progress; repeated evidence does not', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  const outcomes = [{ kind: 'no-progress' }, { kind: 'verified', evidence: 'thread:123:resolved' }, { kind: 'verified', evidence: 'thread:123:resolved' }] as const
  for (let index = 0; index < outcomes.length; index++) {
    await wake(inbox, index)
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'finished', progress: outcomes[index] })
  }
  assert.equal((await inbox.get(repository, 7))?.progressBudget?.count, 1)
  await assert.rejects(async () => inbox.resetProviderBudget('account', '  '))
  assert.throws(() => new PullRequestInbox({ path: ':memory:', repositories: [], budgets: { noProgress: 0 } }))
})

test('no-progress exhaustion survives reopen and head replacement is immediately eligible', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-progress-'))
  t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'inbox.sqlite')
  let inbox = create(path)
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr())
  for (let index = 0; index < 3; index++) {
    await wake(inbox, index)
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'waiting', progress: { kind: 'no-progress' } })
  }
  await inbox.close(); inbox = create(path)
  await wake(inbox, 8)
  assert.equal((await inbox.claim(1)).length, 0)
  await inbox.seed(repository, pr('b'))
  assert.equal((await inbox.claim(1))[0]?.snapshot.pr?.head?.sha, 'b')
})

test('nonconsecutive evidence replay cannot reset a head budget across restart or manual reset', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-evidence-'))
  t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'inbox.sqlite')
  let inbox = create(path)
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr())
  for (const [index, evidence] of ['thread:123:resolved', 'thread:456:resolved'].entries()) {
    await wake(inbox, index)
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'resolved', progress: { kind: 'verified', evidence } })
  }
  await inbox.close(); inbox = create(path)
  await wake(inbox, 3)
  await inbox.finish((await inbox.claim(1))[0]!, { text: 'replay', progress: { kind: 'verified', evidence: 'thread:123:resolved' } })
  assert.equal((await inbox.get(repository, 7))?.progressBudget?.count, 1)
  await inbox.resetProgressBudget(repository, 7, 'a', 'Operator requested retry')
  await inbox.finish((await inbox.claim(1))[0]!, { text: 'replay', progress: { kind: 'verified', evidence: 'thread:456:resolved' } })
  const budget = (await inbox.get(repository, 7))?.progressBudget
  assert.equal(budget?.count, 1)
  assert.equal(budget?.resetReason, 'Operator requested retry')
  assert.equal(budget?.evidence, 'thread:456:resolved')
  assert.deepEqual(budget?.creditedEvidence, ['thread:123:resolved', 'thread:456:resolved'])
})

for (const limits of [{ initial: 5, next: 3 }, { initial: 3, next: 5 }]) {
  test(`head limit ${limits.initial} survives reopen with ${limits.next} until reset`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'inbox-limit-'))
    const path = join(directory, 'inbox.sqlite')
    const open = (noProgress: number) => new PullRequestInbox({ path, repositories: [repository], budgets: { noProgress } })
    let inbox = open(limits.initial)
    const peer = open(limits.next)
    t.onTestFinished(async () => { await inbox.close(); await peer.close(); rmSync(directory, { recursive: true, force: true }) })
    await inbox.seed(repository, pr())
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'waiting', progress: { kind: 'no-progress' } })
    await inbox.close(); inbox = open(limits.next)
    for (let index = 1; index < limits.initial; index++) {
      await wake(inbox, index)
      const worker = index % 2 ? peer : inbox
      const claim = (await worker.claim(1))[0]
      assert.ok(claim)
      await worker.finish(claim, { text: 'waiting', progress: { kind: 'no-progress' } })
      assert.equal((await worker.summary())[0]?.progressBudget?.limit, limits.initial)
    }
    await wake(peer, 20)
    assert.equal((await inbox.claim(1)).length, 0)
    assert.equal((await peer.claim(1)).length, 0)
    assert.ok(await inbox.resetProgressBudget(repository, 7, 'a', 'Operator adopted new limit'))
    assert.equal((await peer.summary())[0]?.progressBudget?.limit, limits.next)
    for (let index = 0; index < limits.next; index++) {
      await wake(peer, 30 + index)
      const claim = (await peer.claim(1))[0]
      assert.ok(claim)
      await peer.finish(claim, { text: 'waiting', progress: { kind: 'no-progress' } })
    }
    await wake(inbox, 40)
    assert.equal((await peer.claim(1)).length, 0)
    await inbox.seed(repository, pr('b'))
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'waiting', progress: { kind: 'no-progress' } })
    assert.equal((await peer.summary())[0]?.progressBudget?.limit, limits.next)
  })
}

test('persisted progress limits apply to workers without local budget configuration', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-mixed-'))
  const path = join(directory, 'inbox.sqlite')
  const inbox = new PullRequestInbox({ path, repositories: ['Vite-Hub/ViteHub'], budgets: { noProgress: 3 } })
  const peer = new PullRequestInbox({ path, repositories: [repository] })
  t.onTestFinished(async () => { await inbox.close(); await peer.close(); rmSync(directory, { recursive: true, force: true }) })
  await inbox.seed(repository, pr())
  await peer.finish((await peer.claim(1))[0]!, { text: 'unconfigured', progress: { kind: 'no-progress' } })
  assert.equal((await peer.summary())[0]?.progressBudget, undefined)
  await wake(inbox, 1)
  await inbox.finish((await inbox.claim(1))[0]!, { text: 'configured', progress: { kind: 'no-progress' } })
  for (let index = 2; index <= 3; index++) {
    await wake(peer, index)
    await peer.finish((await peer.claim(1))[0]!, { text: 'unconfigured', progress: { kind: 'no-progress' } })
  }
  assert.equal((await peer.summary())[0]?.progressBudget?.count, 3)
  await wake(peer, 4)
  assert.equal((await peer.claim(1)).length, 0)
  assert.equal((await inbox.claim(1)).length, 0)
  assert.ok(await inbox.resetProgressBudget('Vite-Hub/ViteHub', 7, 'a', 'Operator retry'))
  assert.equal((await peer.claim(1)).length, 1)
})

test('explicit waits and exhausted budgets must both clear before admission', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  const wait = { reason: 'Required checks pending', evidenceKey: 'checks:pending' }
  for (let index = 0; index < 3; index++) {
    const claim = (await inbox.claim(1))[0]!
    assert.ok(claim)
    assert.equal(await inbox.finish(claim, { text: 'No progress', progress: { kind: 'no-progress' }, wait }), true)
    if (index < 2) assert.equal(await inbox.wake((await inbox.get(repository, 7))!, `checks:${index}`), true)
  }
  assert.equal((await inbox.summary())[0]!.progressBudget?.exhausted, true)
  assert.equal((await inbox.summary())[0]!.wait?.evidenceKey, wait.evidenceKey)
  assert.equal(await inbox.wake((await inbox.get(repository, 7))!, 'checks:passed'), true)
  assert.equal((await inbox.claim(1)).length, 0)
  assert.equal(await inbox.resetProgressBudget(repository, 7, 'a', 'Operator verified progress'), true)
  const claim = (await inbox.claim(1))[0]!
  assert.ok(claim)
  await inbox.finish(claim, { text: 'Waiting', progress: { kind: 'no-progress' }, wait })
  assert.equal(await inbox.resetProgressBudget(repository, 7, 'a', 'Operator reset budget'), true)
  assert.equal((await inbox.claim(1)).length, 0)
  assert.equal(await inbox.wake((await inbox.get(repository, 7))!, 'checks:passed'), true)
  assert.equal((await inbox.claim(1)).length, 1)
})

test('a wait rejected by human feedback releases its claim without charging progress', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  const claim = (await inbox.claim(1))[0]!
  await inbox.ingest('500', 'issue_comment', { repository: { full_name: repository }, issue: { number: 7, pull_request: {} },
    sender: { login: 'maintainer', type: 'User' }, comment: { id: 500, body: 'feedback 500' } })
  assert.equal(await inbox.finish(claim, { text: 'Stale', progress: { kind: 'no-progress' },
    wait: { reason: 'Checks pending', evidenceKey: 'checks:pending' } }), false)
  assert.equal((await inbox.get(repository, 7))!.progressBudget, undefined)
  assert.equal((await inbox.get(repository, 7))!.wait, undefined)
  assert.equal((await inbox.claim(1)).length, 1)
})


test('CI recovery admission survives restart without admitting unrelated exhausted work', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-recovery-'))
  const path = join(directory, 'inbox.sqlite')
  let inbox = new PullRequestInbox({ path, repositories: [repository], budgets: { noProgress: 1 } })
  t.onTestFinished(async () => { await inbox.close(); rmSync(directory, { recursive: true, force: true }) })
  const wait = { reason: 'Failed CI', evidenceKey: 'checks:failed' }
  for (const number of [7, 8]) {
    await inbox.seed(repository, { ...pr(), number })
    const claim = (await inbox.claim(1))[0]!
    await inbox.finish(claim, { text: 'No progress', progress: { kind: 'no-progress' }, wait })
  }
  assert.equal(await inbox.wake((await inbox.get(repository, 7))!, 'ci-recovery:a', { recovery: true }), true)
  assert.equal(await inbox.wake((await inbox.get(repository, 8))!, 'new-feedback'), true)
  await inbox.close()
  inbox = new PullRequestInbox({ path, repositories: [repository], budgets: { noProgress: 1 } })
  assert.equal((await inbox.claim(2)).length, 0)
  const recoveryOptions = { includeBlocked: true, only: (snapshot: import('../src/babysitter/inbox/store.ts').Snapshot) => Boolean(snapshot.recoveryHead && snapshot.recoveryHead === snapshot.pr?.head?.sha) }
  let claims = await inbox.claim(1, recoveryOptions)
  assert.deepEqual(claims.map(claim => claim.snapshot.number), [7])
  assert.equal(claims[0]!.snapshot.refresh, true)
  await inbox.release(claims[0]!)
  claims = await inbox.claim(1, recoveryOptions)
  assert.equal(claims.length, 1)
  await inbox.finish(claims[0]!, { text: 'Waiting', wait })
  await inbox.wake((await inbox.get(repository, 7))!, 'new-feedback')
  assert.equal((await inbox.claim(2, recoveryOptions)).length, 0)
  assert.equal((await inbox.claim(2)).length, 0)
})

test('a pass whose wait loses to a new event on the same head still uses the no-progress budget', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  for (let index = 0; index < 3; index++) {
    const [claim] = await inbox.claim(1)
    assert.ok(claim, `pass ${index + 1} is claimed`)
    // A check finishes while the pass runs, so its wait no longer matches the stored generation.
    await inbox.ingest(`check-${index}`, 'check_run', { repository: { full_name: repository }, action: 'completed',
      check_run: { id: 100 + index, name: 'lint', head_sha: 'a', status: 'completed', conclusion: 'success', app: { id: 1 }, pull_requests: [{ number: 7 }] } })
    assert.equal(await inbox.finish(claim, { text: 'Needs a maintainer', progress: { kind: 'no-progress' }, wait: { kind: 'external', reason: 'Needs a maintainer', evidenceKey: 'maintainer' } }), false)
  }
  const { exhaustedAt, ...budget } = (await inbox.get(repository, 7))!.progressBudget!
  assert.deepEqual(budget, { head: 'a', limit: 3, count: 3, exhausted: true, creditedEvidence: [] })
  assert.equal(typeof exhaustedAt, 'number')
  assert.equal((await inbox.claim(1)).length, 0)
})

test('an exhausted head waits three hours, then gets one more pass without a person', async t => {
  // 2026-10-19: exhausted heads waited for a person to push until someone noticed.
  let now = Date.UTC(2026, 9, 19)
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], budgets: { noProgress: 3 }, clock: () => now })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr())
  const wait = { reason: 'Required checks pending', evidenceKey: 'checks:pending' }
  for (let index = 0; index < 3; index++) {
    const claim = (await inbox.claim(1))[0]!
    assert.ok(claim)
    await inbox.finish(claim, { text: 'No progress', progress: { kind: 'no-progress' }, wait })
    if (index < 2) assert.equal(await inbox.wake((await inbox.get(repository, 7))!, `checks:${index}`), true)
  }
  const parked = (await inbox.get(repository, 7))!
  assert.equal(parked.progressBudget?.exhausted, true)
  assert.equal(parked.wait?.retryAt, now + 3 * 60 * 60_000)
  assert.equal(await inbox.wake(parked, 'early'), true)
  assert.equal((await inbox.claim(1)).length, 0, 'a wake before the cooldown keeps the budget spent')
  const claim = (await inbox.claim(1, { includeBlocked: true }))[0]!
  await inbox.finish(claim, { text: 'Budget spent', wait })
  now += 3 * 60 * 60_000
  assert.equal(await inbox.wake((await inbox.get(repository, 7))!, 'cooldown'), true)
  const [retried] = await inbox.claim(1)
  assert.ok(retried, 'the cooldown gives the head one more pass')
  assert.equal(retried.snapshot.progressBudget?.resetReason, 'cooldown')
  await inbox.finish(retried, { text: 'Still no progress', progress: { kind: 'no-progress' }, wait })
  const again = (await inbox.get(repository, 7))!
  assert.equal(again.progressBudget?.exhausted, true)
  assert.equal(again.wait?.retryAt, now + 3 * 60 * 60_000)
})

async function exhaust(inbox: PullRequestInbox) {
  for (let index = 0; index < 3; index++) {
    await wake(inbox, 900 + index)
    await inbox.finish((await inbox.claim(1))[0]!, { text: 'waiting', progress: { kind: 'no-progress' } })
  }
  assert.equal((await inbox.get(repository, 7))?.progressBudget?.exhausted, true)
}

test('a new merge conflict gives an exhausted head one more pass, once', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  await exhaust(inbox)
  await inbox.seed(repository, { ...pr(), mergeable: false, mergeable_state: 'dirty' })
  const [claim] = await inbox.claim(1)
  assert.ok(claim, 'the conflict is claimed for a pass')
  assert.deepEqual(claim.snapshot.progressBudget?.grants, ['conflict'])
  await inbox.finish(claim, { text: 'Conflict needs a person', progress: { kind: 'no-progress' } })
  assert.equal((await inbox.get(repository, 7))?.progressBudget?.exhausted, true)
  // The conflict clears and returns on the same head: the grant is spent.
  await inbox.seed(repository, { ...pr(), mergeable: true, mergeable_state: 'clean' })
  await inbox.seed(repository, { ...pr(), mergeable: false, mergeable_state: 'dirty' })
  assert.equal((await inbox.claim(1)).length, 0)
})

test('new bot feedback gives an exhausted head one more pass, once', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  await exhaust(inbox)
  const review = (id: number) => ({ repository: { full_name: repository }, action: 'submitted', pull_request: pr(),
    sender: { login: 'pullfrog[bot]', type: 'Bot' }, review: { id, body: `Finding ${id}`, user: { login: 'pullfrog[bot]', type: 'Bot' }, state: 'COMMENTED', commit_id: 'a' } })
  await inbox.ingest('bot-review-1', 'pull_request_review', review(1))
  const [claim] = await inbox.claim(1)
  assert.ok(claim, 'the bot feedback is claimed for a pass')
  await inbox.finish(claim, { text: 'Assessed', progress: { kind: 'no-progress' } })
  await inbox.ingest('bot-review-2', 'pull_request_review', review(2))
  assert.equal((await inbox.claim(1)).length, 0)
  assert.deepEqual((await inbox.get(repository, 7))?.progressBudget?.grants, ['bot-feedback'])
})

test('counts each review-driven push once and shows the count in the summary', async t => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], budgets: { noProgress: 3, reviewPushes: 2 } })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr())
  const pass = async (id: number, progress: Parameters<PullRequestInbox['finish']>[1]['progress']) => {
    await wake(inbox, id)
    const [claim] = await inbox.claim(1)
    assert.ok(claim)
    assert.ok(await inbox.finish(claim, { text: 'done', progress }))
  }
  await pass(1, { kind: 'verified', evidence: 'push:b', reviewDriven: true })
  // The same push receipt recorded again, and a conflict or CI repair push, do not count.
  await pass(2, { kind: 'verified', evidence: 'push:b', reviewDriven: true })
  await pass(3, { kind: 'verified', evidence: 'push:c' })
  assert.deepEqual((await inbox.get(repository, 7))?.reviewPushBudget, { count: 1, heads: ['b', 'c'] })
  await pass(4, { kind: 'verified', evidence: 'push:d', reviewDriven: true })
  const [summary] = await inbox.summary()
  assert.deepEqual(summary?.reviewPushBudget, { count: 2, heads: ['b', 'c', 'd'] })
  // After the budget is spent, a model pass on the head someone else pushed handles that head once.
  await pass(5, { kind: 'no-progress' })
  assert.deepEqual((await inbox.get(repository, 7))?.reviewPushBudget, { count: 2, heads: ['b', 'c', 'd', 'a'] })
})

test('settles automated review after minorReviewRounds heads in a row with nothing above P2', async t => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], budgets: { noProgress: 3, reviewPushes: 3, minorReviewRounds: 2 } })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr())
  const pass = async (id: number, head: string, automatedReview: 'P1' | 'P2' | 'none') => {
    await inbox.seed(repository, pr(head))
    await wake(inbox, id)
    const [claim] = await inbox.claim(1)
    assert.ok(claim)
    claim.automatedReview = automatedReview
    assert.ok(await inbox.finish(claim, { text: 'done', progress: { kind: 'no-progress' } }))
  }
  await pass(1, 'a', 'P2')
  // A P0 or P1 starts the count again.
  await pass(2, 'b', 'P1')
  await pass(3, 'c', 'none')
  assert.deepEqual((await inbox.get(repository, 7))?.reviewPushBudget, { count: 0, heads: [], minorHeads: ['c'] })
  // The same head assessed again is not a second round.
  await pass(4, 'c', 'P2')
  assert.equal((await inbox.get(repository, 7))?.reviewPushBudget?.count, 0)
  await pass(5, 'd', 'P2')
  assert.deepEqual((await inbox.get(repository, 7))?.reviewPushBudget, { count: 3, heads: ['d'], minorHeads: ['c', 'd'] })
  // A later push keeps the record.
  await wake(inbox, 6)
  const [claim] = await inbox.claim(1)
  assert.ok(await inbox.finish(claim!, { text: 'done', progress: { kind: 'verified', evidence: 'push:e', reviewDriven: true } }))
  assert.deepEqual((await inbox.get(repository, 7))?.reviewPushBudget, { count: 4, heads: ['d', 'e'], minorHeads: ['c', 'd'] })
})

test('records no review pushes when the budget is disabled', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  const [claim] = await inbox.claim(1)
  assert.ok(await inbox.finish(claim!, { text: 'done', progress: { kind: 'verified', evidence: 'push:b', reviewDriven: true } }))
  assert.equal((await inbox.get(repository, 7))?.reviewPushBudget, undefined)
})

test('lists budget parks with their reason for the health route', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  await inbox.seed(repository, { number: 8, state: 'open', head: { sha: 'b', ref: 'other' }, base: { ref: 'main' } })
  const [first, second] = await inbox.claim(2)
  assert.ok(await inbox.finish(first!, { text: 'Review push budget spent.', wait: { reason: 'review-push-budget', evidenceKey: 'k' } }))
  assert.ok(await inbox.finish(second!, { text: 'Waiting for checks.', wait: { reason: 'checks', evidenceKey: 'k' } }))
  assert.deepEqual(budgetParks(await inbox.summary()), [{ repository, number: 7, budget: 'review-push-budget', reason: 'Review push budget spent.' }])
})

test('records model passes in a rolling 24-hour window with the exemptions they used', async t => {
  let now = Date.parse('2026-10-19T00:00:00Z')
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], budgets: { dailyPasses: 2 }, clock: () => now })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr())
  const [claim] = await inbox.claim(1)
  assert.ok(await inbox.recordModelPass(claim!))
  now += 60 * 60_000
  assert.ok(await inbox.recordModelPass(claim!, 'required-failure:a'))
  const first = Date.parse('2026-10-19T00:00:00Z')
  assert.deepEqual((await inbox.get(repository, 7))?.dailyPassBudget, { passes: [first, now], exemptions: ['required-failure:a'] })
  assert.deepEqual((await inbox.summary())[0]?.dailyPassBudget?.passes, [first, now])
  // The budget is spent until the oldest pass leaves the window.
  assert.equal(dailyPassResumeAt((await inbox.get(repository, 7))?.dailyPassBudget, 2, now), first + 24 * 60 * 60_000)
  assert.equal(dailyPassResumeAt((await inbox.get(repository, 7))?.dailyPassBudget, 3, now), undefined)
  now = first + 24 * 60 * 60_000 + 1
  assert.equal(dailyPassResumeAt((await inbox.get(repository, 7))?.dailyPassBudget, 2, now), undefined)
  // The first claim's lease expired meanwhile, so a new claim records the pass.
  assert.equal(await inbox.recordModelPass(claim!), false)
  await inbox.recoverLeases()
  const [next] = await inbox.claim(1)
  assert.ok(await inbox.recordModelPass(next!))
  assert.deepEqual((await inbox.get(repository, 7))?.dailyPassBudget?.passes, [first + 60 * 60_000, now])
  // Another claim's lease cannot record a pass.
  assert.equal(await inbox.recordModelPass({ ...next!, token: 'other' }), false)
})

test('lists a daily budget park with the time it resumes', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  const [claim] = await inbox.claim(1)
  const resumeAt = Date.parse('2026-10-20T00:00:00Z')
  assert.ok(await inbox.finish(claim!, { text: 'Daily pass budget spent.', wait: { reason: 'daily-pass-budget', evidenceKey: 'k', retryAt: resumeAt } }))
  assert.deepEqual(budgetParks(await inbox.summary()), [{ repository, number: 7, budget: 'daily-pass-budget', reason: 'Daily pass budget spent.', resumeAt: '2026-10-20T00:00:00.000Z' }])
})

test('does not charge a model pass against stale budget admission', async t => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], budgets: { dailyPasses: 1 }, priorityLabels: ['urgent'] })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, { ...pr(), labels: ['urgent'] })
  const [claim] = await inbox.claim(1)
  assert.ok(claim)
  assert.equal(inbox.isPriority(claim.snapshot.pr), true)
  await inbox.ingest('unlabel', 'pull_request', { repository: { full_name: repository }, action: 'unlabeled', pull_request: { ...pr(), labels: [] } })
  assert.equal(await inbox.recordModelPass(claim, undefined, claim.snapshot), 'changed')
  const current = await inbox.get(repository, 7)
  assert.ok(current)
  assert.equal(inbox.isPriority(current.pr), false)
  assert.equal(current.dailyPassBudget, undefined)
  assert.equal(typeof await inbox.recordModelPass(claim, undefined, current), 'number')
})

test('tracks external metadata edits separately from the verified App edits', async t => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], activityAuthors: ['repair[bot]'] })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, { ...pr(), body: 'Original', title: 'Title' })
  const edit = (body: string, from: string, sender: { login: string, type: string }, title = 'Title') => inbox.ingest(body, 'pull_request', {
    repository: { full_name: repository }, action: 'edited', sender, changes: { body: { from } }, pull_request: { ...pr(), body, title },
  })
  const bot = { login: 'repair[bot]', type: 'Bot' }
  await edit('First', 'Original', bot)
  const first = await inbox.get(repository, 7)
  assert.ok(first)
  assert.equal(first.metadataEdits?.body?.generation, first.generation)
  assert.ok(first.metadataEdits?.body?.externalGeneration !== first.generation)
  await edit('Second', 'First', { login: 'maintainer', type: 'User' })
  const second = await inbox.get(repository, 7)
  assert.ok(second)
  assert.equal(second.metadataEdits?.body?.externalGeneration, second.generation)
  await edit('Third', 'Second', bot, 'External title')
  const third = await inbox.get(repository, 7)
  assert.ok(third)
  assert.equal(third.metadataEdits?.body?.externalGeneration, second.generation)
  assert.equal(third.metadataEdits?.title?.externalGeneration, third.generation)
})

test('gives back a pass and its exemption that the provider failed', async t => {
  let now = Date.parse('2026-10-20T00:00:00Z')
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], budgets: { dailyPasses: 2 }, clock: () => now })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr())
  const [claim] = await inbox.claim(1)
  const first = await inbox.recordModelPass(claim!)
  now += 60_000
  const failed = await inbox.recordModelPass(claim!, 'required-failure:a')
  assert.ok(first && failed)
  assert.ok(await inbox.releaseModelPass(claim!, failed, 'required-failure:a'))
  assert.deepEqual((await inbox.get(repository, 7))?.dailyPassBudget, { passes: [first], exemptions: [] })
  assert.equal(await inbox.releaseModelPass(claim!, failed, 'required-failure:a'), false)
})

test('lets a PR push past its daily push budget only for conflicts, priority and spaced CI repairs', () => {
  const hour = 60 * 60_000
  const now = 10 * 24 * hour
  const five = [10, 8, 6, 4, 3].map(hours => now - hours * hour)
  const state = { requiredChecks: 'passed', conflicted: false, priority: false, now }
  assert.deepEqual(repairPushAllowance(five.slice(1), 5, state), { allowed: true, count: 4 })
  assert.deepEqual(repairPushAllowance(five, 5, state), { allowed: false, count: 5, nextAt: five[0]! + 24 * hour })
  assert.deepEqual(repairPushAllowance(five, 5, { ...state, conflicted: true }), { allowed: true, count: 5 })
  assert.deepEqual(repairPushAllowance([...five, now - hour], 5, { ...state, requiredChecks: 'unknown', priority: true }), { allowed: true, count: 6 })
  // Failing required checks still get one push every two hours.
  assert.deepEqual(repairPushAllowance(five, 5, { ...state, requiredChecks: 'failed' }), { allowed: true, count: 5, spaced: true })
  assert.deepEqual(repairPushAllowance([...five, now - hour], 5, { ...state, requiredChecks: 'failed' }), { allowed: false, count: 6, nextAt: now + hour })
  // Pushes older than a day do not count.
  assert.deepEqual(repairPushAllowance([now - 25 * hour, ...five.slice(1)], 5, state), { allowed: true, count: 4 })
})
