import { onTestFinished, test } from 'vitest'
import { maintainerApproval } from '../src/babysitter/approval.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PullRequestInbox, normalizePullRequest } from '../src/babysitter/inbox/store.ts'
import { resolveBabysitterLifecycleFilter } from '../src/babysitter.ts'
const repository = 'vite-hub/vitehub'
const repo = { full_name: repository }
const pr = (patch = {}) => ({ number: 7, state: 'open', user: { login: 'onmax' }, head: { sha: 'a', ref: 'fix' }, base: { sha: 'base', ref: 'main' }, updated_at: '2026-09-13T10:00:00Z', ...patch })
const comment = (id = 1, body = 'Please repair this') => ({ id, body, user: { login: 'human', type: 'User' } })
function memory(t: { onTestFinished: (fn: () => void) => void }) { const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], activityAuthors: ['vitehub-bot[bot]']}); t.onTestFinished(() => inbox.close()); return inbox }
async function post(inbox: PullRequestInbox, id: string, event: string, payload: object) { return await inbox.ingest(id, event, { repository: repo, ...payload }) }

test('summary marks dirty stacked children as blocked by their open parent', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr({ number: 1, head: { sha: 'parent-sha', ref: 'parent', repo } }))
  await inbox.seed(repository, pr({ number: 2, head: { sha: 'child-sha', ref: 'child' }, base: { sha: 'base', ref: 'parent' } }))
  const child = (await inbox.summary()).find(item => item.number === 2)!
  assert.equal(child.stackBlocked, true)
  assert.deepEqual(child.stackParent, { number: 1, state: 'open' })
  assert.ok(!(await inbox.claim(2)).some(claim => claim.snapshot.number === 2))
})
test('delivery dedupe and three comments coalesce into one claim', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  for (let n = 1; n <= 3; n++) await post(inbox, String(n), 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: comment(n) })
  const before = (await inbox.get(repository, 7))!
  const duplicate = await post(inbox, '1', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: comment(1) })
  assert.equal('duplicate' in duplicate && duplicate.duplicate, true)
  assert.equal((await inbox.get(repository, 7))!.generation, before.generation)
  assert.equal(Object.keys(before.comments).length, 3)
  assert.equal((await inbox.claim(6)).length, 1); assert.equal((await inbox.claim(6)).length, 0)
})
test('unknown PR comments survive until its PR metadata arrives', async t => {
  const inbox = memory(t)
  await post(inbox, 'comment', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: comment() })
  const [claim] = await inbox.claim(1); assert.ok(claim); assert.equal(claim.snapshot.pr, null)
  assert.ok(await inbox.hydrate(claim, { pr: pr(), refresh: false }))
  assert.equal((await inbox.get(repository, 7))?.comments['1']?.body, 'Please repair this')
})
test('status and check events match local head even without pull_requests', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  assert.deepEqual((await post(inbox, 'status', 'status', { sha: 'a', context: 'CI', state: 'failure' })).queued, [7])
  assert.deepEqual((await post(inbox, 'check', 'check_run', { action: 'completed', check_run: { id: 1, head_sha: 'a', conclusion: 'success' } })).queued, [7])
  assert.equal((await inbox.get(repository, 7))?.statuses.CI?.state, 'failure')
})
test('a status delivery with GitHub\'s REST commit object is stored and read back', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  const commit = { sha: 'a', node_id: 'C_a', commit: { message: 'fix: repair', author: { name: 'onmax' } }, html_url: 'https://github.com/vite-hub/vitehub/commit/a' }
  const result = await post(inbox, 'rest-status', 'status', { id: 42, sha: 'a', context: 'Cloudflare Pages', state: 'failure', commit, branches: [] })
  assert.deepEqual(result.queued, [7])
  assert.equal((await inbox.get(repository, 7))?.statuses['Cloudflare Pages']?.state, 'failure')
  const [claim] = await inbox.claim(1)
  assert.equal(claim?.snapshot.statuses['Cloudflare Pages']?.state, 'failure')
})
test('new event during claim is preserved when old pass finishes', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); const [claim] = await inbox.claim(1); assert.ok(claim)
  await post(inbox, 'new', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: comment() })
  assert.equal(await inbox.hydrate(claim, { comments: {} }), false)
  await inbox.finish(claim, { text: 'done' }); assert.equal((await inbox.claim(1)).length, 1)
})
test('a verified resolution retains concurrent feedback without renewing the old claim', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); const [claim] = await inbox.claim(1); assert.ok(claim)
  assert.ok(await inbox.hydrate(claim, { threads: [{ id: 'thread', isResolved: false, comments: [] }], threadsHydrated: true }))
  const observed = structuredClone(claim.snapshot)
  await post(inbox, 'new-feedback', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: comment() })
  assert.equal(await inbox.recordThreadResolution(claim, 'thread', observed), true)
  assert.equal(await inbox.isClaimCurrent(claim), false)
  assert.equal(await inbox.finish(claim, { text: 'Old feedback reviewed', wait: { reason: 'checks', evidenceKey: 'old-feedback' } }), false)
  const [next] = await inbox.claim(1); assert.ok(next)
  assert.equal(next.snapshot.threads[0]?.isResolved, true)
  assert.equal(next.snapshot.comments['1']?.body, 'Please repair this')
})
for (const change of ['head', 'closure', 'release', 'reopen', 'source push']) test(`a verified resolution cannot override ${change} received during the mutation`, async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); const [claim] = await inbox.claim(1); assert.ok(claim)
  assert.ok(await inbox.hydrate(claim, { threads: [{ id: 'thread', isResolved: false, comments: [] }], threadsHydrated: true }))
  const observed = structuredClone(claim.snapshot)
  if (change === 'head') await post(inbox, 'head-changed', 'pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: 'b', ref: 'fix' }, updated_at: '2026-09-13T11:00:00Z' }) })
  else if (change === 'closure') await post(inbox, 'closed', 'pull_request', { action: 'closed', pull_request: pr({ state: 'closed', updated_at: '2026-09-13T11:00:00Z' }) })
  else if (change === 'release') await inbox.release(claim)
  else if (change === 'source push') await post(inbox, 'source-changed', 'push', { ref: 'refs/heads/fix', after: 'b'.repeat(40) })
  else {
    await post(inbox, 'resolved', 'pull_request_review_thread', { action: 'resolved', pull_request: pr(), thread: { node_id: 'thread', comments: [] } })
    await post(inbox, 'reopened', 'pull_request_review_thread', { action: 'unresolved', pull_request: pr(), thread: { node_id: 'thread', comments: [] } })
  }
  assert.equal(await inbox.recordThreadResolution(claim, 'thread', observed), false)
  assert.notEqual((await inbox.get(repository, 7))?.threads[0]?.isResolved, true)
})
test('a verified resolution cannot use an expired lease', async t => {
  let now = Date.now()
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], clock: () => now })
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr()); const [claim] = await inbox.claim(1); assert.ok(claim)
  assert.ok(await inbox.hydrate(claim, { threads: [{ id: 'thread', isResolved: false, comments: [] }], threadsHydrated: true }))
  now = claim.snapshot.leaseUntil + 1
  assert.equal(await inbox.recordThreadResolution(claim, 'thread', claim.snapshot), false)
  assert.equal((await inbox.get(repository, 7))?.threads[0]?.isResolved, false)
})
test('close then reopen during active claim is not lost by stale terminal result', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); const [claim] = await inbox.claim(1); assert.ok(claim)
  await post(inbox, 'close', 'pull_request', { action: 'closed', pull_request: pr({ state: 'closed', updated_at: '2026-09-13T11:00:00Z' }) })
  await post(inbox, 'reopen', 'pull_request', { action: 'reopened', pull_request: pr({ updated_at: '2026-09-13T12:00:00Z' }) })
  await inbox.finish(claim, { text: 'stale close', terminal: true }); assert.equal((await inbox.claim(1)).length, 1)
})
test('comment deletion updates projection even if GitHub sends identical body', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  await post(inbox, 'add', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: comment() })
  await post(inbox, 'del', 'issue_comment', { action: 'deleted', issue: { number: 7, pull_request: {} }, comment: comment() })
  assert.equal((await inbox.get(repository, 7))?.comments['1']?.deleted, true)
})
test('stale bootstrap cannot reopen terminal PR', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr({ state: 'closed', updated_at: '2026-09-13T12:00:00Z' }))
  await inbox.seed(repository, pr()); assert.equal((await inbox.claim(1)).length, 0)
})
test('own activity and issue comments do not wake PR agents; AI review does', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); const [claim] = await inbox.claim(1); assert.ok(claim); await inbox.finish(claim, { text: 'wait' })
  await post(inbox, 'own', 'issue_comment', { issue: { number: 7, pull_request: {} }, comment: { ...comment(), body: '<!-- vitehub-agent-activity: --> Working', user: { login: 'vitehub-bot[bot]', type: 'Bot' } } })
  await post(inbox, 'issue', 'issue_comment', { issue: { number: 7 }, comment: comment() })
  assert.equal((await inbox.claim(1)).length, 0)
  await post(inbox, 'ai', 'pull_request_review', { pull_request: pr(), review: { ...comment(), user: { login: 'pullfrog[bot]', type: 'Bot' } } })
  assert.equal((await inbox.claim(1)).length, 1)
})
test('trusted repair comments remain feedback without revoking the claim or waking completed work', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); const [claim] = await inbox.claim(1); assert.ok(claim)
  const repair = { ...comment(), body: '<!-- vitehub-babysitter-repair:7 --> Repaired the failure', user: { login: 'vitehub-bot[bot]', type: 'Bot' } }
  assert.deepEqual((await post(inbox, 'repair', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: repair })).queued, [])
  assert.equal((await inbox.get(repository, 7))?.comments['1']?.body, repair.body)
  assert.equal((await inbox.get(repository, 7))?.generation, claim.generation)
  assert.ok(await inbox.renew(claim, Date.now() + 60_000))
  await inbox.finish(claim, { text: 'wait' })
  await post(inbox, 'late-repair', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: { ...repair, id: 2 } })
  assert.equal((await inbox.claim(1)).length, 0)
  await post(inbox, 'untrusted-repair', 'issue_comment', { action: 'created', issue: { number: 7, pull_request: {} }, comment: { ...repair, id: 3, user: { login: 'other', type: 'User' } } })
  assert.equal((await inbox.claim(1)).length, 1)
})
test('thread resolution webhook persists explicit state and links feedback comments', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  const result = await post(inbox, 'resolved', 'pull_request_review_thread', { action: 'resolved', pull_request: pr(), thread: { node_id: 'PRRT_1', comments: [comment()] } })
  assert.deepEqual(result.queued, [7])
  assert.equal((await inbox.get(repository, 7))?.threads[0]?.id, 'PRRT_1')
  assert.equal((await inbox.get(repository, 7))?.threads[0]?.isResolved, true)
  assert.equal((await inbox.get(repository, 7))?.threads[0]?.resolutionSource, 'webhook')
  assert.equal((await inbox.get(repository, 7))?.reviewComments['1']?.body, 'Please repair this')
  await post(inbox, 'unresolved', 'pull_request_review_thread', { action: 'unresolved', pull_request: pr(), thread: { node_id: 'PRRT_1', comments: [comment()] } })
  assert.equal((await inbox.get(repository, 7))?.threads.length, 1)
  assert.equal((await inbox.get(repository, 7))?.threads[0]?.isResolved, false)
})
test('unknown historical comments remain unknown when another thread is resolved', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  await post(inbox, 'unknown-comment', 'pull_request_review_comment', { action: 'created', pull_request: pr(), comment: comment(2) })
  await post(inbox, 'resolved', 'pull_request_review_thread', { action: 'resolved', pull_request: pr(), thread: { node_id: 'PRRT_1', comments: [comment(1)] } })
  const snapshot = (await inbox.get(repository, 7))!
  assert.equal(snapshot.reviewComments['2']?.id, 2)
  assert.equal(snapshot.reviewComments['2']?.isResolved, undefined)
  assert.equal(snapshot.threads.some(thread => Array.isArray(thread.comments) && thread.comments.some(item => item.id === 2)), false)
})
test('equivalent thread delivery does not wake waiting agent again', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  const payload = { action: 'resolved', pull_request: pr(), thread: { node_id: 'PRRT_1', comments: [comment()] } }
  await post(inbox, 'resolved-1', 'pull_request_review_thread', payload)
  const [claim] = await inbox.claim(1); assert.ok(claim); await inbox.finish(claim, { text: 'wait' })
  const generation = (await inbox.get(repository, 7))!.generation
  assert.deepEqual((await post(inbox, 'resolved-2', 'pull_request_review_thread', payload)).queued, [])
  assert.equal((await inbox.get(repository, 7))!.generation, generation); assert.equal((await inbox.claim(1)).length, 0)
})
test('thread webhook merges GraphQL baseline comments and rejects stale comment body', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  const [claim] = await inbox.claim(1); assert.ok(claim)
  await inbox.hydrate(claim, { threads: [{ id: 'PRRT_1', isResolved: false, comments: { nodes: [{ id: 'PRRC_1', body: 'new', updatedAt: '2026-09-13T12:00:00Z' }] } }] })
  await post(inbox, 'resolved', 'pull_request_review_thread', { action: 'resolved', pull_request: pr(), thread: { node_id: 'PRRT_1', comments: [{ ...comment(), node_id: 'PRRC_1', body: 'old', updated_at: '2026-09-13T11:00:00Z' }] } })
  const thread = (await inbox.get(repository, 7))!.threads[0]!
  assert.equal(thread.isResolved, true); assert.ok(Array.isArray(thread.comments)); assert.equal(thread.comments.length, 1); assert.equal(thread.comments[0]!.body, 'new')
})

test('queued and running CI persist without waking, failure and final green wake', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  await inbox.finish((await inbox.claim(1))[0]!, { text: 'Waiting for CI' })
  const generation = (await inbox.get(repository, 7))!.generation
  for (const status of ['queued', 'in_progress']) {
    assert.deepEqual((await post(inbox, status, 'check_run', { action: status === 'queued' ? 'created' : 'in_progress', check_run: { id: 1, head_sha: 'a', status, conclusion: null } })).queued, [])
    assert.equal((await inbox.get(repository, 7))?.checks['check_run:1']?.status, status)
    assert.equal((await inbox.get(repository, 7))!.generation, generation); assert.equal((await inbox.claim(1)).length, 0)
  }
  assert.deepEqual((await post(inbox, 'failure', 'check_run', { action: 'completed', check_run: { id: 1, head_sha: 'a', status: 'completed', conclusion: 'failure' } })).queued, [7])
  await inbox.finish((await inbox.claim(1))[0]!, { text: 'Repair pushed' })
  assert.deepEqual((await post(inbox, 'green', 'check_run', { action: 'completed', check_run: { id: 1, head_sha: 'a', status: 'completed', conclusion: 'success' } })).queued, [7])
  assert.equal((await inbox.claim(1)).length, 1)
})
test('a stored check keeps the fields the Babysitter reads and drops the App, repository and commit GitHub repeats', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr())
  const app = { id: 15368, slug: 'github-actions', name: 'GitHub Actions', owner: { login: 'github' }, permissions: { checks: 'write' }, events: ['check_run'] }
  await post(inbox, 'check', 'check_run', { action: 'completed', check_run: { id: 1, name: 'test', head_sha: 'a', status: 'completed', conclusion: 'failure',
    details_url: 'https://github.com/vite-hub/vitehub/actions/runs/9/job/1', app,
    check_suite: { id: 3, head_branch: 'fix', head_sha: 'a', app, repository: { full_name: repository, owner: { login: 'vite-hub' } }, head_commit: { id: 'a', tree_id: 'tree' } } } })
  assert.deepEqual((await inbox.get(repository, 7))?.checks['check_run:1'], { id: 1, name: 'test', head_sha: 'a', status: 'completed', conclusion: 'failure',
    details_url: 'https://github.com/vite-hub/vitehub/actions/runs/9/job/1', app: { id: 15368, slug: 'github-actions', name: 'GitHub Actions' },
    check_suite: { id: 3, head_branch: 'fix', head_sha: 'a' } })
})
test('pending status does not wake but invalidates in-flight stale hydration', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); const claim = (await inbox.claim(1))[0]!
  await post(inbox, 'pending-status', 'status', { sha: 'a', context: 'deploy', state: 'pending' })
  assert.equal((await inbox.get(repository, 7))!.generation, claim.generation)
  assert.equal(await inbox.hydrate(claim, { statuses: {} }), false)
  assert.equal((await inbox.get(repository, 7))?.statuses.deploy?.state, 'pending')
  await inbox.finish(claim, { text: 'wait' }); assert.equal((await inbox.claim(1)).length, 0)
})
test('thread reconcile preserves concurrent webhook and only wakes on changed evidence', async t => {
  const inbox = memory(t); await inbox.seed(repository, pr()); await inbox.finish((await inbox.claim(1))[0]!, { text: 'wait' })
  const thread = { id: 'PRRT_1', isResolved: true, comments: [] }
  assert.equal(await inbox.refreshThreads((await inbox.get(repository, 7))!, [thread]), true)
  await inbox.finish((await inbox.claim(1))[0]!, { text: 'read' })
  assert.equal(await inbox.refreshThreads((await inbox.get(repository, 7))!, [thread]), true); assert.equal((await inbox.claim(1)).length, 0)
  const observed = (await inbox.get(repository, 7))!
  await post(inbox, 'unresolved-thread', 'pull_request_review_thread', { action: 'unresolved', pull_request: pr(), thread: { node_id: 'PRRT_1', comments: [] } })
  assert.equal(await inbox.refreshThreads(observed, [thread]), false)
  assert.equal((await inbox.get(repository, 7))?.threads[0]?.isResolved, false)
})

test('persistent filters apply to discovery, labels, and claims; event rules only gate admission', async t => {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], filter: {
    author: { allow: ['alice'] }, labels: { allow: ['repair'], deny: ['hold'] },
    actor: { allow: ['maintainer'] }, action: { allow: ['opened'] },
  }})
  t.onTestFinished(() => inbox.close())
  await inbox.seed(repository, pr({ user: { login: 'alice' }, labels: ['repair'] }))
  const claim = (await inbox.claim(1))[0]!
  assert.ok(claim)
  await post(inbox, 'label', 'pull_request', { action: 'labeled', sender: {login: 'someone'}, pull_request: pr({user: {login: 'alice'}, labels: ['repair', 'hold'], updated_at: '2026-09-13T11:00:00Z'}) })
  assert.equal((await inbox.get(repository, 7))?.status, 'terminal')
  await inbox.finish(claim, {text: 'stopped'})
  assert.equal((await inbox.claim(1)).length, 0)
  await post(inbox, 'remove-label', 'pull_request', { action: 'unlabeled', pull_request: pr({user: {login: 'alice'}, labels: ['repair'], updated_at: '2026-09-13T12:00:00Z'}) })
  assert.equal((await inbox.claim(1)).length, 1)
  await post(inbox, 'new', 'pull_request', {action: 'opened', sender: {login: 'someone'}, pull_request: pr({number: 8, user: {login: 'alice'}, labels: ['repair']})})
  assert.equal(await inbox.get(repository, 8), undefined)
})

test('a PR passes on either author allow list, a bot login matches in both spellings, and either deny list rejects', async t => {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], filter: {
    authorAssociation: { allow: ['OWNER', 'MEMBER', 'COLLABORATOR'] }, author: { allow: ['renovate[bot]'], deny: ['Blocked'] },
  }})
  t.onTestFinished(() => inbox.close())
  const eligible = (login: string, association: string) => inbox.eligible(repository, normalizePullRequest(pr({ user: { login }, author_association: association })))
  assert.equal(eligible('alice', 'MEMBER'), true)
  assert.equal(eligible('renovate[bot]', 'NONE'), true)
  assert.equal(inbox.eligible(repository, normalizePullRequest({ number: 9, state: 'OPEN', author: { login: 'renovate', __typename: 'Bot' }, authorAssociation: 'NONE', headRefOid: 'a', headRefName: 'deps', baseRefName: 'main' })), true)
  assert.equal(eligible('mallory', 'NONE'), false)
  assert.equal(eligible('blocked', 'OWNER'), false)
  await post(inbox, 'opened-bot', 'pull_request', { action: 'opened', sender: { login: 'renovate[bot]' }, pull_request: pr({ user: { login: 'renovate[bot]', type: 'Bot' }, author_association: 'NONE' }) })
  await post(inbox, 'opened-outsider', 'pull_request', { action: 'opened', sender: { login: 'mallory' }, pull_request: pr({ number: 8, user: { login: 'mallory' }, author_association: 'NONE' }) })
  assert.deepEqual((await inbox.claim(2)).map(claim => claim.snapshot.number), [7])
})

test('admitApproved takes an outside PR once a maintainer approves it, keeps it through host pushes and drops it on the author\'s push', async t => {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], admitApproved: true, filter: { author: { allow: ['onmax'], deny: ['blocked'] } }})
  t.onTestFinished(() => inbox.close())
  const [approved, repaired, pushed] = ['a', 'c', 'd'].map(c => c.repeat(40))
  const outside = (sha: string, updated: string, login = 'outsider') => pr({ number: 8, user: { login }, author_association: 'CONTRIBUTOR', head: { sha, ref: 'fix', repo: { full_name: 'outsider/vitehub' } }, updated_at: updated })
  await post(inbox, 'opened', 'pull_request', { action: 'opened', sender: { login: 'outsider' }, pull_request: outside(approved, '2026-11-21T10:00:00Z') })
  assert.equal((await inbox.get(repository, 8))?.status, 'terminal')
  assert.equal((await inbox.claim(1)).length, 0)
  await post(inbox, 'friend', 'pull_request_review', { action: 'submitted', sender: { login: 'friend' }, pull_request: outside(approved, '2026-11-21T10:00:00Z'),
    review: { id: 1, state: 'approved', commit_id: approved, author_association: 'CONTRIBUTOR', user: { login: 'friend', type: 'User' }, submitted_at: '2026-11-21T10:01:00Z' } })
  assert.equal((await inbox.get(repository, 8))?.status, 'terminal')
  await post(inbox, 'approve', 'pull_request_review', { action: 'submitted', sender: { login: 'onmax' }, pull_request: outside(approved, '2026-11-21T10:00:00Z'),
    review: { id: 2, state: 'approved', commit_id: approved, author_association: 'OWNER', user: { login: 'onmax', type: 'User' }, submitted_at: '2026-11-21T10:02:00Z' } })
  const [claim] = await inbox.claim(1)
  assert.equal(claim?.snapshot.number, 8)
  const current = async () => ({ ...claim!, snapshot: (await inbox.get(repository, 8))! })
  assert.equal(await inbox.registerProspectivePush(await current(), pushed, { parent: approved, hostOnly: false }), true)
  assert.equal(await inbox.registerProspectivePush(await current(), repaired, { parent: approved, hostOnly: true }), true)
  assert.deepEqual((await inbox.get(repository, 8))?.hostHeads, [{ head: repaired, parent: approved, repair: true }])
  await post(inbox, 'host-push', 'pull_request', { action: 'synchronize', sender: { login: 'vitehub-bot[bot]' }, pull_request: outside(repaired, '2026-11-21T10:05:00Z') })
  assert.notEqual((await inbox.get(repository, 8))?.status, 'terminal')
  await post(inbox, 'author-push', 'pull_request', { action: 'synchronize', sender: { login: 'outsider' }, pull_request: outside(pushed, '2026-11-21T10:06:00Z') })
  assert.equal((await inbox.get(repository, 8))?.status, 'terminal')
  const denied = normalizePullRequest(outside(approved, '2026-11-21T10:00:00Z', 'blocked'))
  assert.equal(inbox.eligible(repository, denied, (await inbox.get(repository, 8))!), false)
})

test.each([
  ['approved', 1],
  ['changes_requested', 0],
] as const)('an outside PR whose last maintainer review is %s keeps that review when it leaves the queue and comes back', async (state, claims) => {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], admitApproved: true, filter: { author: { allow: ['onmax'] }, labels: { deny: ['skip'] } }})
  onTestFinished(() => inbox.close())
  const head = 'a'.repeat(40)
  const outside = (minute: number, patch: Record<string, unknown> = {}) => pr({ number: 8, user: { login: 'outsider' }, author_association: 'CONTRIBUTOR', head: { sha: head, ref: 'fix', repo: { full_name: 'outsider/vitehub' } }, updated_at: `2026-11-21T10:0${minute}:00Z`, ...patch })
  const review = (id: number, decision: string, login: string) => post(inbox, `review-${id}`, 'pull_request_review', { action: 'submitted', sender: { login }, pull_request: outside(0),
    review: { id, state: decision, commit_id: head, author_association: 'OWNER', user: { login, type: 'User' }, submitted_at: `2026-11-21T10:00:0${id}Z` } })
  await post(inbox, 'opened', 'pull_request', { action: 'opened', sender: { login: 'outsider' }, pull_request: outside(0) })
  await review(1, 'approved', 'onmax')
  await review(2, state, 'maintainer')
  await post(inbox, 'closed', 'pull_request', { action: 'closed', sender: { login: 'vitehub-bot[bot]' }, pull_request: outside(1, { state: 'closed' }) })
  assert.equal((await inbox.get(repository, 8))?.status, 'terminal')
  await post(inbox, 'reopened', 'pull_request', { action: 'reopened', sender: { login: 'vitehub-bot[bot]' }, pull_request: outside(2) })
  await post(inbox, 'labeled', 'pull_request', { action: 'labeled', sender: { login: 'onmax' }, pull_request: outside(3, { labels: ['skip'] }) })
  assert.equal((await inbox.get(repository, 8))?.status, 'terminal')
  await post(inbox, 'unlabeled', 'pull_request', { action: 'unlabeled', sender: { login: 'onmax' }, pull_request: outside(4, { labels: [] }) })
  assert.equal((await inbox.claim(1)).length, claims)
})

test('admitApproved keeps an approval through a base update that the host asked for, and only that one', async t => {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], admitApproved: true, activityAuthors: ['vitehub-bot[bot]'], filter: { author: { allow: ['onmax'] } }})
  t.onTestFinished(() => inbox.close())
  const [approved, updated, merged, other] = ['a', 'b', 'c', 'e'].map(c => c.repeat(40))
  const outside = (sha: string, at: string) => pr({ number: 8, user: { login: 'outsider' }, author_association: 'CONTRIBUTOR', head: { sha, ref: 'fix', repo: { full_name: repository } }, updated_at: at })
  await post(inbox, 'opened', 'pull_request', { action: 'opened', sender: { login: 'outsider' }, pull_request: outside(approved, '2026-11-21T10:00:00Z') })
  await post(inbox, 'approve', 'pull_request_review', { action: 'submitted', sender: { login: 'onmax' }, pull_request: outside(approved, '2026-11-21T10:00:00Z'),
    review: { id: 2, state: 'approved', commit_id: approved, author_association: 'OWNER', user: { login: 'onmax', type: 'User' }, submitted_at: '2026-11-21T10:02:00Z' } })
  await inbox.registerHostUpdate(repository, 8, approved)
  await post(inbox, 'probe', 'pull_request', { action: 'synchronize', pull_request: outside(approved, '2026-11-21T10:03:00Z') })
  await post(inbox, 'host-update', 'pull_request', { action: 'synchronize', before: approved, after: updated, sender: { login: 'vitehub-bot[bot]', type: 'Bot' }, pull_request: outside(updated, '2026-11-21T10:04:00Z') })
  assert.deepEqual((await inbox.get(repository, 8))?.hostHeads, [{ head: updated, parent: approved }])
  assert.notEqual((await inbox.get(repository, 8))?.status, 'terminal')
  await inbox.registerHostUpdate(repository, 8, updated, merged)
  await post(inbox, 'host-merge', 'pull_request', { action: 'synchronize', before: updated, after: merged, sender: { login: 'vitehub-bot[bot]', type: 'Bot' }, pull_request: outside(merged, '2026-11-21T10:05:00Z') })
  assert.notEqual((await inbox.get(repository, 8))?.status, 'terminal')
  await inbox.registerHostUpdate(repository, 8, merged)
  await post(inbox, 'author-update', 'pull_request', { action: 'synchronize', before: merged, after: other, sender: { login: 'outsider', type: 'User' }, pull_request: outside(other, '2026-11-21T10:06:00Z') })
  assert.equal((await inbox.get(repository, 8))?.status, 'terminal')
  assert.equal((await inbox.get(repository, 8))?.hostUpdates, undefined)
})

test('event actor rules match a bot login in either spelling', async t => {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], filter: { actor: { allow: ['renovate'] } }})
  t.onTestFinished(() => inbox.close())
  await post(inbox, 'opened', 'pull_request', { action: 'opened', sender: { login: 'renovate[bot]' }, pull_request: pr() })
  assert.equal((await inbox.claim(1)).length, 1)
})

test('a newly opened PR is admitted when its lifecycle label is present', async t => {
  const inbox = new PullRequestInbox({
    path: ':memory:',
    repositories: [repository],
    filter: resolveBabysitterLifecycleFilter({}, { labels: { require: ['repair'], deny: ['paused'] } }),
  })
  t.onTestFinished(() => inbox.close())
  await post(inbox, 'opened-with-label', 'pull_request', { action: 'opened', sender: { login: 'maintainer' }, pull_request: pr({ labels: ['repair'], author_association: 'OWNER' }) })
  assert.equal((await inbox.claim(1)).length, 1)
  await post(inbox, 'opened-paused', 'pull_request', { action: 'opened', sender: { login: 'maintainer' }, pull_request: pr({ number: 8, labels: ['repair', 'paused'], author_association: 'OWNER' }) })
  assert.equal((await inbox.claim(1)).length, 0)
})

test('another process cannot recover a live lease, and an expired owner cannot finish the replacement claim', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'github-inbox-'))
  let now = 0
  const path = join(dir, 'inbox.sqlite')
  const first = new PullRequestInbox({path, repositories: [repository], clock: () => now})
  const second = new PullRequestInbox({path, repositories: [repository], clock: () => now})
  t.onTestFinished(async () => {await first.close(); await second.close(); rmSync(dir, {recursive: true, force: true})})
  await first.seed(repository, pr())
  const original = (await first.claim(1))[0]!
  await second.recoverLeases()
  assert.equal((await second.claim(1)).length, 0)
  now = 3 * 60 * 60_000
  await second.recoverLeases()
  const replacement = (await second.claim(1))[0]!
  assert.ok(replacement)
  assert.notEqual(replacement.token, original.token)
  assert.equal(await first.finish(original, {text: 'stale'}), false)
  assert.equal(await first.hydrate(original, {comments: {}}), false)
})

test('unknown bots and former hardcoded own bot names remain feedback without the activity marker', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr({user: {login: 'other-author'}}))
  for (const [id, login] of ['new-bot[bot]', 'pkg-pr-new[bot]', 'vitehub-bot[bot]'].entries()) {
    await post(inbox, String(id), 'issue_comment', {action: 'created', issue: {number: 7, pull_request: {}}, comment: {id, user: {login, type: 'Bot'}, body: 'Please fix'}})
  }
  assert.equal(Object.keys((await inbox.get(repository, 7))!.comments).length, 3)
})


test('operation snapshots preserve author association and all durable filter fields', async t => {
  const inbox = new PullRequestInbox({path: ':memory:', repositories: [repository], filter: {
    repository: {allow: [repository]}, author: {allow: ['alice']}, authorAssociation: {allow: ['MEMBER']},
    labels: {allow: ['repair']}, draft: {allow: ['false']}, fork: {allow: ['true']},
    base: {allow: ['main']}, head: {allow: ['fix']}, title: {allow: ['Fix bug']},
  }})
  t.onTestFinished(() => inbox.close())
  const value = normalizePullRequest({number: 7, state: 'OPEN', author: {login: 'alice', __typename: 'User'}, authorAssociation: 'MEMBER', labels: ['repair'], isDraft: false, headRefOid: 'a', headRefName: 'fix', baseRefName: 'main', headRepository: {nameWithOwner: 'alice/fork'}, title: 'Fix bug'})
  assert.equal(value.author_association, 'MEMBER')
  assert.equal(inbox.eligible(repository, value), true)
  await inbox.seed(repository, value)
  assert.equal((await inbox.claim(1)).length, 1)
})


test('a read of GitHub keeps the stored wording of a review and moves review comments to a new head', async t => {
  const inbox = memory(t)
  const review = { id: 5, body: 'Please rename it.', user: comment().user, state: 'commented', commit_id: 'a' }
  const note = { ...comment(6, 'Here.'), path: 'a.ts', line: 1, commit_id: 'a' }
  await post(inbox, 'pr', 'pull_request', { action: 'opened', pull_request: pr() })
  await post(inbox, 'review', 'pull_request_review', { action: 'submitted', pull_request: pr(), review })
  await post(inbox, 'note', 'pull_request_review_comment', { action: 'created', pull_request: pr(), comment: note })
  const [claim] = await inbox.claim(1)
  assert.ok(claim)
  const reviews = { 5: { ...review, state: 'COMMENTED' } }
  assert.ok(await inbox.hydrate(claim, { reviews, reviewComments: { 6: { ...note, line: 2 } } }))
  assert.equal(claim.snapshot.reviews[5]?.state, 'commented')
  assert.equal(claim.snapshot.reviewComments[6]?.line, 1)
  assert.ok(await inbox.hydrate(claim, { pr: pr({ head: { sha: 'b', ref: 'fix' } }), reviews, reviewComments: { 6: { ...note, line: 2, commit_id: 'b' } } }))
  assert.equal(claim.snapshot.reviews[5]?.state, 'commented')
  assert.equal(claim.snapshot.reviewComments[6]?.line, 2)
  assert.ok(await inbox.hydrate(claim, { reviews: { 5: { ...review, state: 'DISMISSED' } } }))
  assert.equal(claim.snapshot.reviews[5]?.state, 'DISMISSED')
})
test('a full read moves review comments after a synchronize webhook advances the head', async t => {
  const inbox = memory(t)
  const note = { ...comment(6, 'Here.'), path: 'a.ts', line: 1, commit_id: 'a' }
  await inbox.seed(repository, pr())
  const claim = (await inbox.claim(1))[0]!
  await inbox.hydrate(claim, { hydrated: true, reviewComments: { 6: note } })
  await inbox.finish(claim, { text: 'waiting' })
  const updated = pr({ head: { sha: 'b', ref: 'fix' }, updated_at: '2026-09-13T11:00:00Z' })
  await post(inbox, 'head-changed', 'pull_request', { action: 'synchronize', pull_request: updated })
  const next = (await inbox.claim(1))[0]!
  assert.equal(next.snapshot.hydrated, false)
  const moved = { ...note, line: 2, commit_id: 'b' }
  assert.ok(await inbox.hydrate(next, { pr: updated, hydrated: true, reviewComments: { 6: moved } }))
  assert.equal(next.snapshot.reviewComments[6]?.line, 2)
  assert.equal(next.snapshot.reviewComments[6]?.commit_id, 'b')
})
test('review deliveries advance PR metadata when the synchronize delivery was missed', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  const claim = (await inbox.claim(1))[0]!
  await inbox.hydrate(claim, {hydrated: true, refresh: false, checks: {old: {id: 1, head_sha: 'a'}}})
  await inbox.finish(claim, {text: 'waiting'})
  await post(inbox, 'new-head-review', 'pull_request_review', { action: 'submitted', pull_request: pr({head: {sha: 'b', ref: 'fix'}, updated_at: '2026-09-13T11:00:00Z'}), review: {id: 4, body: 'Fix on the new head', commit_id: 'b'} })
  const next = (await inbox.claim(1))[0]!
  assert.equal(next.snapshot.pr?.head?.sha, 'b')
  assert.equal(next.snapshot.hydrated, false)
  assert.deepEqual(next.snapshot.checks, {})
  await post(inbox, 'late-old-review', 'pull_request_review', {action: 'submitted', pull_request: pr(), review: {id: 5, body: 'Historical', commit_id: 'a'}})
  assert.equal((await inbox.get(repository, 7))?.pr?.head?.sha, 'b')
})


test('timestamp-only PR evidence prevents stale hydration and late head regression without waking', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  const claim = (await inbox.claim(1))[0]!
  await post(inbox, 'fresh-time', 'pull_request', {action: 'edited', pull_request: pr({updated_at: '2026-09-13T12:00:00Z'})})
  assert.equal((await inbox.get(repository, 7))?.generation, claim.generation)
  assert.equal(await inbox.hydrate(claim, {pr: pr()}), false)
  await post(inbox, 'late-head', 'pull_request', {action: 'synchronize', pull_request: pr({head: {sha: 'old', ref: 'fix'}, updated_at: '2026-09-13T11:00:00Z'})})
  assert.equal((await inbox.get(repository, 7))?.pr?.head?.sha, 'a')
  await inbox.release(claim)
  const fresh = (await inbox.claim(1))[0]!
  assert.equal(await inbox.hydrate(fresh, {pr: pr()}), false)
})

test('a review read again in upper case after its lower-case webhook is not new feedback', async t => {
  const inbox = memory(t)
  const review = { id: 5, body: 'Please rename it.', user: comment().user, state: 'commented', commit_id: 'a' }
  await post(inbox, 'review', 'pull_request_review', { action: 'submitted', pull_request: pr(), review })
  const before = await inbox.get(repository, 7)
  await post(inbox, 'read', 'pull_request_review', { action: 'submitted', pull_request: pr(), review: { ...review, state: 'COMMENTED' } })
  const after = await inbox.get(repository, 7)
  assert.ok(before)
  assert.equal(after?.generation, before.generation)
  assert.equal(after?.reviews[5]?.state, 'commented')
})

test.each(['read', 'webhook'])('a %s of a review that says the same updates who it counts for', async (source) => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository], activityAuthors: ['vitehub-bot[bot]'] })
  try {
    const review = { id: 5, body: '', user: { login: 'before', type: 'User' }, state: 'approved', commit_id: 'old', author_association: 'NONE', submitted_at: '2026-09-13T10:00:00Z' }
    const fresh = { ...review, user: { login: 'after', type: 'User' }, state: 'APPROVED', commit_id: 'a', author_association: 'COLLABORATOR', submitted_at: '2026-09-13T11:00:00Z' }
    await post(inbox, 'review', 'pull_request_review', { action: 'submitted', pull_request: pr(), review })
    if (source === 'webhook') await post(inbox, 'again', 'pull_request_review', { action: 'edited', pull_request: pr(), review: fresh })
    const [claim] = await inbox.claim(1)
    assert.ok(claim)
    if (source === 'read') assert.ok(await inbox.hydrate(claim, { reviews: { 5: fresh } }))
    const snapshot = await inbox.get(repository, 7)
    assert.ok(snapshot)
    assert.deepEqual(snapshot.reviews[5], { ...fresh, state: 'approved' })
    assert.deepEqual(maintainerApproval(snapshot, 'a'), { approved: true, changesRequested: [] })
  } finally { await inbox.close() }
})

test('a commit status that fails again on a new head is new evidence', async t => {
  const inbox = memory(t)
  const status = { context: 'test', state: 'failure' }
  await inbox.seed(repository, pr())
  await post(inbox, 'first', 'status', { ...status, sha: 'a' })
  await post(inbox, 'push', 'pull_request', { action: 'synchronize', pull_request: pr({ head: { sha: 'b', ref: 'fix' }, updated_at: '2026-09-13T11:00:00Z' }) })
  await post(inbox, 'second', 'status', { ...status, sha: 'b' })
  assert.equal((await inbox.get(repository, 7))?.statuses.test?.sha, 'b')
})

test('timestamp-only comment evidence also invalidates hydration without another repair generation', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr())
  const payload = {action: 'edited', issue: {number: 7, pull_request: {}}, comment: {...comment(), updated_at: '2026-09-13T10:00:00Z'}}
  await post(inbox, 'original-comment', 'issue_comment', payload)
  const claim = (await inbox.claim(1))[0]!
  await post(inbox, 'fresh-comment', 'issue_comment', {...payload, comment: {...payload.comment, updated_at: '2026-09-13T11:00:00Z'}})
  assert.equal((await inbox.get(repository, 7))?.generation, claim.generation)
  assert.equal(await inbox.hydrate(claim, {comments: {'1': payload.comment}}), false)
})

test('persisted status values are validated without coercion by both snapshot readers', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'inbox-status-'))
  const path = join(directory, 'inbox.sqlite')
  const inbox = new PullRequestInbox({ path, repositories: [repository] })
  const db = new DatabaseSync(path)
  t.onTestFinished(async () => { db.close(); await inbox.close(); rmSync(directory, { recursive: true, force: true }) })
  await inbox.seed(repository, pr())
  const snapshot = (await inbox.get(repository, 7))!
  const update = db.prepare('UPDATE vitehub_babysitter_pull_requests SET value=? WHERE repository=? AND number=?')
  for (const status of ['ready', 'working', 'waiting', 'terminal']) {
    update.run(JSON.stringify({ ...snapshot, status }), repository, 7)
    assert.equal((await inbox.get(repository, 7))?.status, status)
    assert.equal((await inbox.all())[0]?.status, status)
    update.run(JSON.stringify({ ...snapshot, status: [status] }), repository, 7)
    await assert.rejects(async () => inbox.get(repository, 7), { code: 'INTERNAL_INVARIANT_FAILED' })
    assert.deepEqual(await inbox.all(), [])
  }
})

test('fork branch names do not block unrelated stack children', async t => {
  const inbox = memory(t)
  await inbox.seed(repository, pr({ number: 1, head: { sha: 'parent', ref: 'feature', repo: { full_name: 'fork/vitehub' } } }))
  await inbox.seed(repository, pr({ number: 2, head: { sha: 'child', ref: 'child' }, base: { ref: 'feature', repo } }))
  assert.equal((await inbox.summary()).find(item => item.number === 2)!.stackBlocked, undefined)
  assert.ok((await inbox.claim(2)).some(claim => claim.snapshot.number === 2))
})
