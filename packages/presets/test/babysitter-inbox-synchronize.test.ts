import assert from 'node:assert/strict'
import { test } from 'vitest'
import { checkRunEvent, openInbox, samplePullRequest } from './support/inbox.ts'

const repository = 'vite-hub/vitehub'
const pullRequest = (head: string, updatedAt: string) => samplePullRequest(7, { head: { sha: head, ref: 'fix' }, updated_at: updatedAt })

test('GitHub synchronize before/after fields advance the durable head and reject late CI', async () => {
  const inbox = openInbox({ repositories: [repository] })
  await inbox.seed(repository, pullRequest('old', '2026-10-13T08:00:00Z'))
  await inbox.ingest('old-ci', 'check_run', checkRunEvent(repository, { id: 1, head_sha: 'old', conclusion: 'failure' }))
  const result = await inbox.ingest('sync', 'pull_request', {
    repository: { full_name: repository },
    action: 'synchronize',
    number: 7,
    before: 'old',
    after: 'new',
    pull_request: pullRequest('new', '2026-10-13T08:01:00Z'),
  })
  assert.deepEqual(result.updated, [7])
  const current = await inbox.get(repository, 7)
  assert.equal(current?.pr?.head?.sha, 'new')
  assert.deepEqual(current?.checks, {})
  const late = await inbox.ingest('late-ci', 'check_run', checkRunEvent(repository, {
    id: 1, head_sha: 'old', pull_requests: [{ number: 7 }], conclusion: 'failure',
  }))
  assert.deepEqual(late.updated, [])
  assert.equal((await inbox.get(repository, 7))?.generation, current?.generation)
})

test('a synchronize delivery with after fences an active old-head claim', async () => {
  const inbox = openInbox({ repositories: [repository] })
  await inbox.seed(repository, pullRequest('old', '2026-10-13T08:00:00Z'))
  const [claim] = await inbox.claim(1)
  assert.ok(claim)
  await inbox.ingest('sync', 'pull_request', {
    repository: { full_name: repository },
    action: 'synchronize',
    before: 'old',
    after: 'new',
    pull_request: pullRequest('new', '2026-10-13T08:01:00Z'),
  })
  assert.equal(await inbox.renew(claim, Date.now() + 60_000), false)
  await inbox.finish(claim, { text: 'old claim cancelled' })
  const [next] = await inbox.claim(1)
  assert.equal(next?.snapshot.pr?.head?.sha, 'new')
})

test('base branch pushes still wake their open children with a different after SHA', async () => {
  const inbox = openInbox({ repositories: [repository] })
  await inbox.seed(repository, pullRequest('head', '2026-10-13T08:00:00Z'))
  const [claim] = await inbox.claim(1)
  assert.ok(claim)
  await inbox.finish(claim, { text: 'ready' })
  const result = await inbox.ingest('push', 'push', {
    repository: { full_name: repository },
    ref: 'refs/heads/main',
    before: 'base',
    after: 'new-base',
  })
  assert.deepEqual(result.queued, [7])
  assert.equal((await inbox.get(repository, 7))?.pr?.head?.sha, 'head')
})

test.each([false, true])('base pushes only wake pending CI for deferred work (deferred: %s)', async deferred => {
  const inbox = openInbox({ repositories: [repository] })
  await inbox.seed(repository, pullRequest('head', '2026-10-13T08:00:00Z'))
  const check = { id: 1, name: 'tests', app: { id: 1, slug: 'github-actions' }, head_sha: 'head', created_at: new Date().toISOString() }
  await inbox.ingest('pending', 'check_run', checkRunEvent(repository, { ...check, status: 'in_progress' }, 'created'))
  const [claim] = await inbox.claim(1)
  assert.ok(claim)
  await inbox.finish(claim, { text: 'Waiting', wait: { kind: 'checks', defer: deferred ? 'checks' : undefined, headSha: 'head', reason: 'CI', evidenceKey: 'ci' } })
  const before = (await inbox.get(repository, 7))!
  const push = (after: string) => inbox.ingest(after, 'push', { repository: { full_name: repository }, ref: 'refs/heads/main', after })
  await push('first')
  const refreshed = (await inbox.get(repository, 7))!
  assert.equal(refreshed.refresh, true)
  if (deferred) {
    assert.ok(refreshed.generation > before.generation)
    return
  }
  assert.equal(refreshed.generation, before.generation)
  await push('second')
  assert.deepEqual(await inbox.get(repository, 7), refreshed)
  await inbox.ingest('done', 'check_run', checkRunEvent(repository, { ...check, status: 'completed', conclusion: 'success' }))
  const done = (await inbox.get(repository, 7))!
  assert.ok(done.generation > refreshed.generation)
  assert.equal(done.refresh, true)
  await push('third')
  assert.ok((await inbox.get(repository, 7))!.generation > done.generation)
})
