import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { looksMergeReady, PullRequestInbox } from '../src/babysitter/inbox/store.ts'
import { createLibsqlAgentState } from "@vite-hub/agent/state"

const repository = 'vite-hub/vitehub'
const pr = (number: number, patch: Record<string, unknown> = {}) => ({ number, state: 'open', user: { login: 'onmax' },
  head: { sha: `head-${number}`, ref: `fix-${number}` }, base: { sha: 'base', ref: 'main' }, updated_at: '2026-09-13T10:00:00Z', ...patch })
const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))) })
async function directory() {
  const path = await mkdtemp(join(tmpdir(), 'vitehub-inbox-storage-'))
  directories.push(path)
  return path
}

it('keeps the inbox in Agent State tables next to the webhook queue', async () => {
  const state = createLibsqlAgentState({ url: `file:${join(await directory(), 'state.db')}` })
  const storage = state.extension('babysitter')
  expect(storage.tablePrefix).toBe('vitehub_agent_state_babysitter_')
  const inbox = new PullRequestInbox({ storage, repositories: [repository] })
  await inbox.seed(repository, pr(7))
  const [claim] = await inbox.claim(1)
  expect(claim?.snapshot.number).toBe(7)
  expect(await inbox.finish(claim!, { text: 'done' })).toBe(true)
  const tables = (await storage.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")).map(row => row.name)
  expect(tables).toEqual(expect.arrayContaining(['vitehub_agent_state_babysitter_pull_requests', 'vitehub_agent_state_webhook_queue']))
  await state.disconnect()
})

it('rejects invalid extension names and rolls back a failed extension transaction', async () => {
  const state = createLibsqlAgentState({ url: `file:${join(await directory(), 'state.db')}` })
  expect(() => state.extension('Bad-Name')).toThrow(/extension name/)
  const storage = state.extension('sample')
  await storage.transaction(async tx => { await tx.execute(`CREATE TABLE ${storage.tablePrefix}items (id TEXT PRIMARY KEY)`) })
  await expect(storage.transaction(async (tx) => {
    await tx.execute(`INSERT INTO ${storage.tablePrefix}items (id) VALUES ('kept-out')`)
    throw new Error('rollback')
  })).rejects.toThrow('rollback')
  expect(await storage.execute(`SELECT id FROM ${storage.tablePrefix}items`)).toEqual([])
  await state.disconnect()
})

it('separates inboxes that share one storage by scope', async () => {
  const state = createLibsqlAgentState({ url: `file:${join(await directory(), 'state.db')}` })
  const storage = state.extension('babysitter')
  const first = new PullRequestInbox({ storage, scope: 'first', repositories: [repository] })
  const second = new PullRequestInbox({ storage, scope: 'second', repositories: [repository] })
  await first.seed(repository, pr(7))
  expect(await second.get(repository, 7)).toBeUndefined()
  expect(await second.claim(1)).toEqual([])
  expect((await first.claim(1)).map(claim => claim.snapshot.number)).toEqual([7])
  await state.disconnect()
})

it('keeps summaries equal to the stored snapshots after every mutation', async () => {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: [repository] })
  const consistent = async () => {
    const snapshots = await inbox.all()
    expect(await inbox.summary()).toEqual(snapshots.map(s => ({ repository: s.repository, number: s.number, head: s.pr?.head?.sha, mergeReady: looksMergeReady(s),
      generation: s.generation, handled: s.handled, status: s.status, reasons: s.reasons, wait: s.wait, dirty: s.generation > s.handled,
      attempts: s.attempts, nextAt: s.nextAt, lastResult: s.lastResult, progressBudget: s.progressBudget, state: s.pr?.state ?? '', dirtyAt: s.dirtyAt })))
  }
  await inbox.seed(repository, pr(7)); await consistent()
  const [claim] = await inbox.claim(1); await consistent()
  await inbox.ingest('comment', 'issue_comment', { repository: { full_name: repository }, action: 'created', issue: { number: 7, pull_request: {} }, comment: { id: 1, body: 'Fix', user: { login: 'human' } } })
  await consistent()
  await inbox.finish(claim!, { text: 'retry', retry: true }); await consistent()
  await inbox.ingest('close', 'pull_request', { repository: { full_name: repository }, action: 'closed', pull_request: pr(7, { state: 'closed', updated_at: '2026-09-13T11:00:00Z' }) })
  await consistent()
  await inbox.close()
})

it('claims from columns without parsing terminal snapshots and matches pushes by indexed refs', async () => {
  const path = join(await directory(), 'inbox.sqlite')
  const inbox = new PullRequestInbox({ path, repositories: [repository] })
  await inbox.seed(repository, pr(7))
  await inbox.seed(repository, pr(8, { state: 'closed' }))
  const db = new DatabaseSync(path)
  db.prepare('UPDATE vitehub_babysitter_pull_requests SET value=? WHERE number=8').run('{"broken":true}')
  db.close()
  expect((await inbox.claim(5)).map(claim => claim.snapshot.number)).toEqual([7])
  const pushed = await inbox.ingest('push', 'push', { repository: { full_name: repository }, ref: 'refs/heads/fix-7', after: 'other' })
  expect(pushed.updated).toEqual([7])
  await inbox.close()
})

it('compacts terminal snapshots so historical evidence cannot grow the scheduler state', async () => {
  const path = join(await directory(), 'inbox.sqlite')
  const inbox = new PullRequestInbox({ path, repositories: [repository] })
  await inbox.seed(repository, pr(7))
  await inbox.ingest('comment', 'issue_comment', { repository: { full_name: repository }, action: 'created', issue: { number: 7, pull_request: {} }, comment: { id: 1, body: 'Fix', user: { login: 'human' } } })
  const [claim] = await inbox.claim(1)
  expect((await inbox.get(repository, 7))?.comments).toHaveProperty('1')
  await inbox.finish(claim!, { text: 'closed', terminal: true })
  const snapshot = await inbox.get(repository, 7)
  expect(snapshot?.status).toBe('terminal')
  expect(snapshot?.comments).toEqual({})
  expect(snapshot?.reviews).toEqual({})
  expect(snapshot?.checks).toEqual({})
  expect(snapshot?.threads).toEqual([])
  await inbox.close()
})

it('prunes delivery payloads and old delivery IDs', async () => {
  let now = 0
  const path = join(await directory(), 'inbox.sqlite')
  const inbox = new PullRequestInbox({ path, repositories: [repository], clock: () => now })
  await inbox.seed(repository, pr(7))
  await inbox.ingest('old', 'issue_comment', { repository: { full_name: repository }, action: 'created', issue: { number: 7, pull_request: {} }, comment: { id: 1, body: 'Old', user: { login: 'human' } } })
  now = 6 * 24 * 60 * 60_000
  await inbox.ingest('recent', 'issue_comment', { repository: { full_name: repository }, action: 'created', issue: { number: 7, pull_request: {} }, comment: { id: 2, body: 'New', user: { login: 'human' } } })
  await inbox.pruneDeliveries()
  const db = new DatabaseSync(path)
  const rows = db.prepare('SELECT id, payload IS NULL AS pruned FROM vitehub_babysitter_deliveries ORDER BY id').all()
  expect(rows.map(row => ({ ...row }))).toEqual([{ id: 'old', pruned: 1 }, { id: 'recent', pruned: 0 }])
  now = 14 * 24 * 60 * 60_000
  await inbox.pruneDeliveries()
  expect(db.prepare('SELECT id FROM vitehub_babysitter_deliveries').all().map(row => row.id)).toEqual([])
  db.close()
  await inbox.close()
})

it('prunes only the delivery payloads that crossed the window since the last prune', async () => {
  const day = 24 * 60 * 60_000
  let now = 0
  const path = join(await directory(), 'inbox.sqlite')
  const inbox = new PullRequestInbox({ path, repositories: [repository], clock: () => now })
  await inbox.seed(repository, pr(7))
  const comment = (id: number) => ({ repository: { full_name: repository }, action: 'created', issue: { number: 7, pull_request: {} }, comment: { id, body: 'Fix', user: { login: 'human' } } })
  await inbox.ingest('old', 'issue_comment', comment(1))
  now = 2 * day
  await inbox.ingest('recent', 'issue_comment', comment(2))
  await inbox.pruneDeliveries()
  const db = new DatabaseSync(path)
  db.prepare(`UPDATE vitehub_babysitter_deliveries SET payload='{}' WHERE id='old'`).run()
  now = 3.5 * day
  await inbox.pruneDeliveries()
  const rows = db.prepare('SELECT id, payload IS NULL AS pruned FROM vitehub_babysitter_deliveries ORDER BY id').all()
  expect(rows.map(row => ({ ...row }))).toEqual([{ id: 'old', pruned: 0 }, { id: 'recent', pruned: 1 }])
  db.close()
  await inbox.close()
})

it('finds stack parents in the summary through the refs index instead of every PR value', async () => {
  const state = createLibsqlAgentState({ url: `file:${join(await directory(), 'state.db')}` })
  const storage = state.extension('babysitter')
  const statements: [string, unknown[]][] = []
  const execute = storage.execute.bind(storage)
  storage.execute = async (statement, args = []) => {
    statements.push([statement, args])
    return await execute(statement, args)
  }
  const inbox = new PullRequestInbox({ storage, repositories: [repository] })
  await inbox.seed(repository, pr(1, { head: { sha: 'head-1', ref: 'fix-1', repo: { full_name: repository } } }))
  await inbox.seed(repository, pr(2, { base: { sha: 'head-1', ref: 'fix-1' } }))
  await inbox.seed(repository, pr(3))

  const summary = await inbox.summary()
  expect(summary.find(item => item.number === 2)).toMatchObject({ stackBlocked: true, stackParent: { number: 1 } })
  const [statement, args] = statements.find(([sql]) => sql.includes('AS stack_parent'))!
  const plan = (await execute(`EXPLAIN QUERY PLAN ${statement}`, args)).map(row => String(row.detail)).join('\n')
  expect(plan).toMatch(/SEARCH parent USING INDEX vitehub_agent_state_babysitter_pull_requests_refs/)
  await state.disconnect()
})
