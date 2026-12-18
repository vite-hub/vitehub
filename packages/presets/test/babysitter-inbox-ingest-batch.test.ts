import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { createNodeSqliteInboxStorage, type PullRequestInboxStorage } from '../src/babysitter/inbox/storage.ts'
import { PullRequestInbox } from '../src/babysitter/inbox/store.ts'

const repository = 'vite-hub/vitehub'
const pr = (number: number, patch: Record<string, unknown> = {}) => ({
  number,
  state: 'open',
  user: { login: 'onmax' },
  head: { sha: `head-${number}`, ref: `fix-${number}` },
  base: { sha: 'base', ref: 'main' },
  updated_at: '2026-09-13T10:00:00Z',
  ...patch,
})

function tracked(path = ':memory:') {
  const base = createNodeSqliteInboxStorage(path)
  let transactions = 0
  const statements: Array<{ sql: string; args: unknown[] }> = []
  const wrap = <T extends { execute: (sql: string, args?: unknown[]) => Promise<Record<string, unknown>[]> }>(executor: T): T => ({
    ...executor,
    execute: async (sql: string, args: unknown[] = []) => {
      statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), args })
      return await executor.execute(sql, args)
    },
  })
  const storage: PullRequestInboxStorage = {
    ...wrap(base),
    transaction: run => {
      transactions++
      return base.transaction(tx => run(wrap(tx)))
    },
    close: () => base.close?.() ?? Promise.resolve(),
  }
  return {
    base,
    storage,
    statements,
    transactions: () => transactions,
    reset: () => { transactions = 0; statements.length = 0 },
    pullRequestWrites: () => statements.filter(entry => /INSERT OR REPLACE INTO \w*pull_requests/.test(entry.sql)).length,
  }
}

it('coalesces a concurrent check burst into one transaction and one snapshot write per PR while deduplicating replays', async () => {
  const probe = tracked()
  const inbox = new PullRequestInbox({ storage: probe.storage, repositories: [repository], activityAuthors: ['bot[bot]'] })
  await inbox.seed(repository, pr(1))
  await inbox.seed(repository, pr(2))
  probe.reset()

  const burst: Array<Promise<Awaited<ReturnType<PullRequestInbox['ingest']>>>> = []
  let seq = 0
  for (const phase of ['created', 'in_progress', 'completed'] as const) {
    for (const number of [1, 2]) {
      for (let checkId = 1; checkId <= 6; checkId++) {
        seq++
        burst.push(inbox.ingest(`check-${seq}`, 'check_run', {
          repository: { full_name: repository },
          action: phase,
          check_run: {
            id: number * 100 + checkId,
            name: `ci-${checkId}`,
            head_sha: `head-${number}`,
            status: phase === 'created' ? 'queued' : phase,
            conclusion: phase === 'completed' ? 'success' : null,
          },
        }))
      }
    }
  }
  for (let dup = 1; dup <= 6; dup++) {
    burst.push(inbox.ingest(`check-${dup}`, 'check_run', {
      repository: { full_name: repository },
      action: 'created',
      check_run: { id: 100 + dup, name: `ci-${dup}`, head_sha: 'head-1', status: 'queued', conclusion: null },
    }))
  }

  const results = await Promise.all(burst)
  expect(probe.transactions()).toBe(1)
  expect(probe.pullRequestWrites()).toBe(2)
  expect(results.slice(0, 36).every(result => !result.duplicate)).toBe(true)
  expect(results.slice(36).every(result => result.duplicate === true)).toBe(true)

  for (const number of [1, 2]) {
    const snapshot = await inbox.get(repository, number)
    expect(Object.keys(snapshot?.checks ?? {})).toHaveLength(6)
    for (let checkId = 1; checkId <= 6; checkId++) {
      expect(snapshot?.checks[`check_run:${number * 100 + checkId}`]).toMatchObject({ status: 'completed', conclusion: 'success' })
    }
  }
  const deliveryRows = await probe.base.execute(`SELECT id FROM ${probe.base.tablePrefix}deliveries`)
  expect(deliveryRows).toHaveLength(36)
  await inbox.close()
})

it('preserves FIFO visibility for open, synchronize, stale check, and close/reopen within one batch', async () => {
  const probe = tracked()
  const inbox = new PullRequestInbox({ storage: probe.storage, repositories: [repository], activityAuthors: ['bot[bot]'] })
  await inbox.seed(repository, pr(7, { head: { sha: 'sha-old', ref: 'fix-7' } }))
  await inbox.seed(repository, pr(8))
  await inbox.seed(repository, pr(9))
  await inbox.ingest('comment-8', 'issue_comment', {
    repository: { full_name: repository },
    action: 'created',
    issue: { number: 8, pull_request: {} },
    comment: { id: 80, body: 'Old comment', user: { login: 'human', type: 'User' } },
  })
  probe.reset()

  const results = await Promise.all([
    inbox.ingest('open-10', 'pull_request', { repository: { full_name: repository }, action: 'opened', pull_request: pr(10, { head: { sha: 'sha-10', ref: 'fix-10' } }) }),
    inbox.ingest('check-10', 'check_run', { repository: { full_name: repository }, action: 'completed', check_run: { id: 1001, name: 'ci', head_sha: 'sha-10', status: 'completed', conclusion: 'success' } }),
    inbox.ingest('sync-7', 'pull_request', { repository: { full_name: repository }, action: 'synchronize', pull_request: pr(7, { head: { sha: 'sha-new', ref: 'fix-7' }, updated_at: '2026-09-13T11:00:00Z' }) }),
    inbox.ingest('stale-7', 'check_run', { repository: { full_name: repository }, action: 'completed', check_run: { id: 701, name: 'ci', head_sha: 'sha-old', status: 'completed', conclusion: 'failure' } }),
    inbox.ingest('fresh-7', 'check_run', { repository: { full_name: repository }, action: 'completed', check_run: { id: 702, name: 'ci', head_sha: 'sha-new', status: 'completed', conclusion: 'success' } }),
    inbox.ingest('close-8', 'pull_request', { repository: { full_name: repository }, action: 'closed', pull_request: pr(8, { state: 'closed', updated_at: '2026-09-13T11:00:00Z' }) }),
    inbox.ingest('reopen-8', 'pull_request', { repository: { full_name: repository }, action: 'reopened', pull_request: pr(8, { state: 'open', updated_at: '2026-09-13T12:00:00Z' }) }),
    inbox.ingest('close-9', 'pull_request', { repository: { full_name: repository }, action: 'closed', pull_request: pr(9, { state: 'closed', updated_at: '2026-09-13T11:00:00Z' }) }),
    inbox.ingest('late-9', 'check_run', { repository: { full_name: repository }, action: 'completed', check_run: { id: 901, name: 'ci', head_sha: 'head-9', status: 'completed', conclusion: 'failure' } }),
  ])

  expect(probe.transactions()).toBe(1)
  expect(results[1]).toMatchObject({ updated: [10], queued: [10] })
  expect(results[3]).toMatchObject({ ignored: true, reason: 'no matching PR head', updated: [] })
  expect(results[4]).toMatchObject({ updated: [7], queued: [7] })
  expect(results[8]).toMatchObject({ ignored: true, reason: 'no matching PR head', updated: [] })

  const pr10 = await inbox.get(repository, 10)
  expect(pr10?.checks['check_run:1001']?.conclusion).toBe('success')

  const pr7 = await inbox.get(repository, 7)
  expect(pr7?.pr?.head?.sha).toBe('sha-new')
  expect(pr7?.checks['check_run:701']).toBeUndefined()
  expect(pr7?.checks['check_run:702']?.conclusion).toBe('success')

  const pr8 = await inbox.get(repository, 8)
  expect(pr8?.status).toBe('ready')
  expect(pr8?.comments).toEqual({})
  expect(await inbox.pendingStatusDeliveries(5)).toEqual(expect.arrayContaining([expect.objectContaining({ repository, number: 8 })]))

  const pr9 = await inbox.get(repository, 9)
  expect(pr9?.status).toBe('terminal')
  expect(pr9?.checks).toEqual({})
  await inbox.close()
})

it('rolls back every delivery in a failed batch commit and commits cleanly on retry', async () => {
  const probe = tracked()
  let failCommit = false
  const baseTx = probe.storage.transaction
  probe.storage.transaction = run => baseTx(async tx => {
    const result = await run(tx)
    if (failCommit) throw new Error('disk full')
    return result
  })
  const inbox = new PullRequestInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.get(repository, 1)
  failCommit = true

  const deliveries = Array.from({ length: 8 }, (_, index) => ({
    id: `retry-${index + 1}`,
    payload: { repository: { full_name: repository }, action: 'opened', pull_request: pr(index + 1) },
  }))
  const failed = await Promise.allSettled(deliveries.map(item => inbox.ingest(item.id, 'pull_request', item.payload)))
  expect(failed.every(entry => entry.status === 'rejected')).toBe(true)
  expect(await inbox.summary()).toEqual([])

  failCommit = false
  const retried = await Promise.all(deliveries.map(item => inbox.ingest(item.id, 'pull_request', item.payload)))
  expect(retried.every(result => !result.duplicate && result.updated.length === 1)).toBe(true)
  expect(await inbox.summary()).toHaveLength(8)
  await inbox.close()
})

it('commits the other deliveries of a batch when one delivery cannot be stored', async () => {
  const probe = tracked()
  const baseTx = probe.storage.transaction
  probe.storage.transaction = run => baseTx(tx => run({
    ...tx,
    execute: async (sql: string, args: unknown[] = []) => {
      if (/INSERT OR REPLACE INTO \w*pull_requests/.test(sql) && args.includes(3)) throw new Error('row too large')
      return await tx.execute(sql, args)
    },
  }))
  const inbox = new PullRequestInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.get(repository, 1)

  const settled = await Promise.allSettled([1, 2, 3, 4, 5].map(number => inbox.ingest(`poison-${number}`, 'pull_request', {
    repository: { full_name: repository }, action: 'opened', pull_request: pr(number),
  })))
  expect(settled.map(entry => entry.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
  expect((await inbox.summary()).map(entry => entry.number).sort()).toEqual([1, 2, 4, 5])
  await inbox.close()
})

it('isolates an aborted delivery from sibling deliveries in the same batch', async () => {
  const probe = tracked()
  const inbox = new PullRequestInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.seed(repository, pr(1))

  const aborted = new AbortController()
  const p1 = inbox.ingest('aborted-1', 'issue_comment', {
    repository: { full_name: repository },
    action: 'created',
    issue: { number: 1, pull_request: {} },
    comment: { id: 1, body: 'Should not land', user: { login: 'human', type: 'User' } },
  }, aborted.signal)
  const p2 = inbox.ingest('kept-2', 'issue_comment', {
    repository: { full_name: repository },
    action: 'created',
    issue: { number: 1, pull_request: {} },
    comment: { id: 2, body: 'Should land', user: { login: 'human', type: 'User' } },
  })
  aborted.abort(new Error('client disconnected'))

  await expect(p1).rejects.toThrow('client disconnected')
  expect(await p2).toMatchObject({ updated: [1], queued: [1] })
  const snapshot = await inbox.get(repository, 1)
  expect(snapshot?.comments['1']).toBeUndefined()
  expect(snapshot?.comments['2']?.body).toBe('Should land')
  await inbox.close()
})

it('uses the head index for check lookups, skips head scans for comment events, and bounds batch size', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'babysitter-ingest-batch-'))
  const dbPath = join(dir, 'inbox.sqlite')
  const probe = tracked(dbPath)
  const inbox = new PullRequestInbox({ storage: probe.storage, repositories: [repository] })
  try {
    await inbox.seed(repository, pr(1))
    probe.reset()

    await inbox.ingest('comment-only', 'issue_comment', {
      repository: { full_name: repository },
      action: 'created',
      issue: { number: 1, pull_request: {} },
      comment: { id: 10, body: 'Direct PR comment', user: { login: 'human', type: 'User' } },
    })
    expect(probe.statements.some(entry => /SELECT number FROM \w*pull_requests/.test(entry.sql))).toBe(false)

    probe.reset()
    await inbox.ingest('check-indexed', 'check_run', {
      repository: { full_name: repository },
      action: 'completed',
      check_run: { id: 55, name: 'ci', head_sha: 'head-1', status: 'completed', conclusion: 'success' },
    })
    const headQuery = probe.statements.find(entry => /WHERE scope=\? AND repository=\? AND state='open' AND head_sha=\?/.test(entry.sql))
    expect(headQuery).toBeDefined()
    const db = new DatabaseSync(dbPath)
    try {
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${headQuery!.sql}`).all(...(headQuery!.args as string[])).map(row => String(row.detail)).join('\n')
      expect(plan).toMatch(/USING INDEX \w*pull_requests_head \(scope=\? AND repository=\? AND state=\? AND head_sha=\?\)/)
    } finally {
      db.close()
    }

    probe.reset()
    const large = await Promise.all(Array.from({ length: 100 }, (_, index) => inbox.ingest(`bulk-${index % 80}`, 'check_run', {
      repository: { full_name: repository },
      action: 'completed',
      check_run: { id: 200 + (index % 80), name: `job-${index % 80}`, head_sha: 'head-1', status: 'completed', conclusion: 'success' },
    })))
    expect(probe.transactions()).toBe(2)
    expect(large.filter(result => result.duplicate).length).toBe(20)
    expect(Object.keys((await inbox.get(repository, 1))?.checks ?? {})).toHaveLength(81)
  } finally {
    await inbox.close()
    await rm(dir, { recursive: true, force: true })
  }
})
