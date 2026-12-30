import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createNodeSqliteInboxStorage, type PullRequestInboxStorage } from '../src/babysitter/inbox/storage.ts'
import type { PullRequestInbox } from '../src/babysitter/inbox/store.ts'
import { tempDir } from './support/git.ts'
import { checkRunEvent, issueCommentEvent, openInbox, openSqlite, samplePullRequest as pr } from './support/inbox.ts'

const repository = 'vite-hub/vitehub'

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
  const inbox = openInbox({ storage: probe.storage, repositories: [repository], activityAuthors: ['bot[bot]'] })
  await inbox.seed(repository, pr(1))
  await inbox.seed(repository, pr(2))
  probe.reset()

  const burst: Array<Promise<Awaited<ReturnType<PullRequestInbox['ingest']>>>> = []
  let seq = 0
  for (const phase of ['created', 'in_progress', 'completed'] as const) {
    for (const number of [1, 2]) {
      for (let checkId = 1; checkId <= 6; checkId++) {
        seq++
        burst.push(inbox.ingest(`check-${seq}`, 'check_run', checkRunEvent(repository, {
          id: number * 100 + checkId,
          name: `ci-${checkId}`,
          head_sha: `head-${number}`,
          status: phase === 'created' ? 'queued' : phase,
          conclusion: phase === 'completed' ? 'success' : null,
        }, phase)))
      }
    }
  }
  for (let dup = 1; dup <= 6; dup++) {
    burst.push(inbox.ingest(`check-${dup}`, 'check_run', checkRunEvent(repository, {
      id: 100 + dup, name: `ci-${dup}`, head_sha: 'head-1', status: 'queued', conclusion: null,
    }, 'created')))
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
})

it('preserves FIFO visibility for open, synchronize, stale check, and close/reopen within one batch', async () => {
  const probe = tracked()
  const inbox = openInbox({ storage: probe.storage, repositories: [repository], activityAuthors: ['bot[bot]'] })
  await inbox.seed(repository, pr(7, { head: { sha: 'sha-old', ref: 'fix-7' } }))
  await inbox.seed(repository, pr(8))
  await inbox.seed(repository, pr(9))
  await inbox.ingest('comment-8', 'issue_comment', issueCommentEvent(repository, 8, { id: 80, body: 'Old comment', user: { login: 'human', type: 'User' } }))
  probe.reset()

  const prEvent = (action: string, pull_request: Record<string, unknown>) => ({ repository: { full_name: repository }, action, pull_request })
  const results = await Promise.all([
    inbox.ingest('open-10', 'pull_request', prEvent('opened', pr(10, { head: { sha: 'sha-10', ref: 'fix-10' } }))),
    inbox.ingest('check-10', 'check_run', checkRunEvent(repository, { id: 1001, name: 'ci', head_sha: 'sha-10', status: 'completed', conclusion: 'success' })),
    inbox.ingest('sync-7', 'pull_request', prEvent('synchronize', pr(7, { head: { sha: 'sha-new', ref: 'fix-7' }, updated_at: '2026-09-13T11:00:00Z' }))),
    inbox.ingest('stale-7', 'check_run', checkRunEvent(repository, { id: 701, name: 'ci', head_sha: 'sha-old', status: 'completed', conclusion: 'failure' })),
    inbox.ingest('fresh-7', 'check_run', checkRunEvent(repository, { id: 702, name: 'ci', head_sha: 'sha-new', status: 'completed', conclusion: 'success' })),
    inbox.ingest('close-8', 'pull_request', prEvent('closed', pr(8, { state: 'closed', updated_at: '2026-09-13T11:00:00Z' }))),
    inbox.ingest('reopen-8', 'pull_request', prEvent('reopened', pr(8, { state: 'open', updated_at: '2026-09-13T12:00:00Z' }))),
    inbox.ingest('close-9', 'pull_request', prEvent('closed', pr(9, { state: 'closed', updated_at: '2026-09-13T11:00:00Z' }))),
    inbox.ingest('late-9', 'check_run', checkRunEvent(repository, { id: 901, name: 'ci', head_sha: 'head-9', status: 'completed', conclusion: 'failure' })),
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
  const inbox = openInbox({ storage: probe.storage, repositories: [repository] })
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
  const inbox = openInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.get(repository, 1)

  const settled = await Promise.allSettled([1, 2, 3, 4, 5].map(number => inbox.ingest(`poison-${number}`, 'pull_request', {
    repository: { full_name: repository }, action: 'opened', pull_request: pr(number),
  })))
  expect(settled.map(entry => entry.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
  expect((await inbox.summary()).map(entry => entry.number).sort()).toEqual([1, 2, 4, 5])
})

it('isolates an aborted delivery from sibling deliveries in the same batch', async () => {
  const probe = tracked()
  const inbox = openInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.seed(repository, pr(1))

  const aborted = new AbortController()
  const p1 = inbox.ingest('aborted-1', 'issue_comment', issueCommentEvent(repository, 1, { id: 1, body: 'Should not land', user: { login: 'human', type: 'User' } }), aborted.signal)
  const p2 = inbox.ingest('kept-2', 'issue_comment', issueCommentEvent(repository, 1, { id: 2, body: 'Should land', user: { login: 'human', type: 'User' } }))
  aborted.abort(new Error('client disconnected'))

  await expect(p1).rejects.toThrow('client disconnected')
  expect(await p2).toMatchObject({ updated: [1], queued: [1] })
  const snapshot = await inbox.get(repository, 1)
  expect(snapshot?.comments['1']).toBeUndefined()
  expect(snapshot?.comments['2']?.body).toBe('Should land')
})

it('uses the head index for check lookups, skips head scans for comment events, and bounds batch size', async () => {
  const dir = await tempDir('babysitter-ingest-batch-')
  const dbPath = join(dir, 'inbox.sqlite')
  const probe = tracked(dbPath)
  const inbox = openInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.seed(repository, pr(1))
  probe.reset()

  await inbox.ingest('comment-only', 'issue_comment', issueCommentEvent(repository, 1, { id: 10, body: 'Direct PR comment', user: { login: 'human', type: 'User' } }))
  expect(probe.statements.some(entry => /SELECT number FROM \w*pull_requests/.test(entry.sql))).toBe(false)

  probe.reset()
  await inbox.ingest('check-indexed', 'check_run', checkRunEvent(repository, { id: 55, name: 'ci', head_sha: 'head-1', status: 'completed', conclusion: 'success' }))
  const headQuery = probe.statements.find(entry => /WHERE scope=\? AND repository=\? AND state='open' AND head_sha=\?/.test(entry.sql))
  expect(headQuery).toBeDefined()
  const db = openSqlite(dbPath)
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${headQuery!.sql}`).all(...(headQuery!.args as string[])).map(row => String(row.detail)).join('\n')
  expect(plan).toMatch(/USING INDEX \w*pull_requests_head \(scope=\? AND repository=\? AND state=\? AND head_sha=\?\)/)

  probe.reset()
  const large = await Promise.all(Array.from({ length: 100 }, (_, index) => inbox.ingest(`bulk-${index % 80}`, 'check_run', checkRunEvent(repository, {
    id: 200 + (index % 80), name: `job-${index % 80}`, head_sha: 'head-1', status: 'completed', conclusion: 'success',
  }))))
  expect(probe.transactions()).toBe(2)
  expect(large.filter(result => result.duplicate).length).toBe(20)
  expect(Object.keys((await inbox.get(repository, 1))?.checks ?? {})).toHaveLength(81)
})

it('reads unchanged bootstrap snapshots and their activity state once per bounded group', async () => {
  const probe = tracked()
  const inbox = openInbox({ storage: probe.storage, repositories: [repository], activityAuthors: ['bot[bot]'], clock: () => 1000 })
  const prs = Array.from({ length: 65 }, (_, i) => pr(i + 1))
  await inbox.seedMany(repository, prs)
  probe.reset()
  await inbox.seedMany(repository.toUpperCase(), prs)
  expect(probe.transactions()).toBe(3)
  expect(probe.statements).toHaveLength(3)
  expect(probe.pullRequestWrites()).toBe(0)
  expect(await inbox.all()).toHaveLength(65)
})

it('preserves ordered bootstrap changes, active leases and activity on reopens', async () => {
  const options = { repositories: [repository], activityAuthors: ['bot[bot]'], clock: () => 1000 }
  const inbox = openInbox(options)
  const single = openInbox(options)
  for (const target of [inbox, single]) {
    await target.seed(repository, pr(1, { state: 'closed' }))
    await target.seed(repository, pr(2))
  }
  const [claim] = await inbox.claim(1)
  await single.claim(1)
  const changes = [pr(1), pr(2, { title: 'updated' })]
  await inbox.seedMany(repository, changes)
  for (const value of changes) await single.seed(repository, value)
  expect(await inbox.get(repository, 1)).toEqual(await single.get(repository, 1))
  expect((await inbox.get(repository, 2))?.lease).toBe(claim!.token)
  const activity = async (target: PullRequestInbox) => (await target.pendingStatusDeliveries()).map(item => [item.number, item.contentKey, item.activity.status])
  expect(await activity(inbox)).toEqual(await activity(single))
  expect(await activity(inbox)).toContainEqual([1, expect.any(String), 'queued'])
  await inbox.seedMany(repository, [pr(1, { title: 'first' }), pr(1, { title: 'second' })])
  expect((await inbox.get(repository, 1))?.pr?.title).toBe('second')
})

it('retries a rolled-back bootstrap in order and stops at the first persistent error', async () => {
  const probe = tracked()
  const inbox = openInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.seed(repository, pr(1))
  const transaction = probe.storage.transaction
  let drop = true
  probe.storage.transaction = run => transaction(async tx => {
    const result = await run(tx)
    if (drop) { drop = false; throw new Error('dropped') }
    return result
  })
  probe.reset()
  await inbox.seedMany(repository, [pr(2), pr(3)])
  expect(probe.transactions()).toBe(3)
  await expect(inbox.seedMany(repository, [pr(4), {}, pr(5)])).rejects.toThrow()
  expect((await inbox.all()).map(row => row.number)).toEqual([1, 2, 3, 4])
})

it('rolls back a cancelled bootstrap group without retrying it', async () => {
  const probe = tracked()
  const inbox = openInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.seed(repository, pr(1))
  const controller = new AbortController()
  const transaction = probe.storage.transaction
  probe.storage.transaction = run => transaction(tx => run({
    async execute(sql, args) {
      const result = await tx.execute(sql, args)
      if (sql.startsWith('INSERT OR REPLACE')) controller.abort()
      return result
    },
  }))
  probe.reset()
  await expect(inbox.seedMany(repository, [pr(2), pr(3)], controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(probe.transactions()).toBe(1)
  expect((await inbox.all()).map(row => row.number)).toEqual([1])
})

it('reads each shared head in bounded groups and preserves delivery order across missing and malformed rows', async () => {
  const probe = tracked()
  const invalid: number[] = []
  const inbox = openInbox({ storage: probe.storage, repositories: [repository], activityAuthors: ['bot[bot]'], invalidRow: row => invalid.push(row.number) })
  const numbers = Array.from({ length: 66 }, (_, i) => 66 - i)
  await inbox.seedMany(repository, numbers.slice(1).map(number => pr(number, { head: { sha: 'shared' } })))
  await probe.base.execute(`UPDATE ${probe.base.tablePrefix}pull_requests SET value='{' WHERE number=42`)
  probe.reset()
  const results = await Promise.all([1, 2].map(id => inbox.ingest(`shared-${id}`, 'check_run', checkRunEvent(repository, {
    id, head_sha: 'shared', conclusion: 'success', pull_requests: numbers.map(number => ({ number })),
  }))))
  for (const result of results) expect(result.updated).toEqual(numbers.filter(n => n !== 42))
  expect(invalid).toEqual([42])
  const reads = probe.statements.filter(entry => /^SELECT .* FROM \w*pull_requests /.test(entry.sql))
  expect(reads).toHaveLength(5)
  expect(reads.slice(2).map(entry => entry.args.length - 2)).toEqual([32, 32, 2])
  expect(Object.keys((await inbox.get(repository, 66))!.checks)).toHaveLength(2)
})

it('reads oversized results individually and rolls back a disconnected base push', async () => {
  const probe = tracked()
  const inbox = openInbox({ storage: probe.storage, repositories: [repository] })
  await inbox.seedMany(repository, [pr(1), pr(2)])
  const transaction = probe.storage.transaction
  let failure = 'connection lost'
  probe.storage.transaction = run => transaction(tx => run({
    async execute(sql, args) {
      if (sql.startsWith('SELECT number, value, summary')) throw new Error(failure)
      return await tx.execute(sql, args)
    },
  }))
  const push = () => inbox.ingest('base', 'push', { repository: { full_name: repository }, ref: 'refs/heads/main', after: 'new' })
  await expect(push()).rejects.toThrow('connection lost')
  failure = 'response too large'
  expect((await push()).updated).toEqual([1, 2])
  expect((await push()).duplicate).toBe(true)
})

it('uses wait_head and lease partial indexes in lookupPending with exact edge-case parity', async () => {
  const dir = await tempDir('babysitter-lookup-pending-')
  const dbPath = join(dir, 'inbox.sqlite')
  let now = 1_000_000
  const probe = tracked(dbPath)
  const otherRepo = 'vite-hub/other'
  const inbox = openInbox({ storage: probe.storage, scope: 'main-scope', repositories: [repository, otherRepo], clock: () => now })
  const otherScope = openInbox({ storage: probe.storage, scope: 'other-scope', repositories: [repository], clock: () => now })
  const sha = 'pending-sha-1'

  await inbox.seed(repository, pr(1, { head: { sha: 'head-1', ref: 'fix-1' } }))
  const [claim1] = await inbox.claim(1)
  expect(claim1?.snapshot.number).toBe(1)
  await inbox.finish(claim1!, { text: 'waiting', wait: { kind: 'checks', reason: 'pending', evidenceKey: 'k1', headSha: sha } })

  await inbox.seed(repository, pr(2, { head: { sha: 'head-2', ref: 'fix-2' } }))
  const [claim2] = await inbox.claim(1)
  expect(claim2?.snapshot.number).toBe(2)
  await inbox.ingest('push-2', 'push', { repository: { full_name: repository }, ref: 'refs/heads/fix-2', after: sha })

  await inbox.seed(repository, pr(3, { head: { sha: 'head-3', ref: 'fix-3' } }))
  const [claim3] = await inbox.claim(1)
  expect(claim3?.snapshot.number).toBe(3)
  await inbox.finish(claim3!, { text: 'waiting', wait: { kind: 'checks', reason: 'pending', evidenceKey: 'k3', headSha: sha } })
  await probe.base.execute(
    `UPDATE ${probe.base.tablePrefix}pull_requests SET lease='dual-lease', lease_until=?, lease_heads=? WHERE scope='main-scope' AND repository=? AND number=3`,
    [now + 600_000, JSON.stringify([sha]), repository],
  )

  await inbox.seed(repository, pr(4, { head: { sha: 'head-4', ref: 'fix-4' } }))
  const [claim4] = await inbox.claim(1)
  expect(claim4?.snapshot.number).toBe(4)
  await inbox.ingest('push-4', 'push', { repository: { full_name: repository }, ref: 'refs/heads/fix-4', after: sha })

  await inbox.seed(repository, pr(5, { state: 'closed', head: { sha: 'head-5', ref: 'fix-5' } }))
  await probe.base.execute(
    `UPDATE ${probe.base.tablePrefix}pull_requests SET wait_head=?, waiting=1 WHERE scope='main-scope' AND repository=? AND number=5`,
    [sha, repository],
  )

  await inbox.seed(otherRepo, pr(6, { head: { sha: 'head-6', ref: 'fix-6' } }))
  const [claim6] = await inbox.claim(1)
  expect(claim6?.snapshot.number).toBe(6)
  await inbox.finish(claim6!, { text: 'waiting', wait: { kind: 'checks', reason: 'pending', evidenceKey: 'k6', headSha: sha } })

  await otherScope.seed(repository, pr(7, { head: { sha: 'head-7', ref: 'fix-7' } }))
  const [claim7] = await otherScope.claim(1)
  expect(claim7?.snapshot.number).toBe(7)
  await otherScope.finish(claim7!, { text: 'waiting', wait: { kind: 'checks', reason: 'pending', evidenceKey: 'k7', headSha: sha } })

  await probe.base.execute(
    `UPDATE ${probe.base.tablePrefix}pull_requests SET lease_until=?, value=json_set(value, '$.leaseUntil', ?) WHERE scope='main-scope' AND repository=? AND number=4`,
    [now - 1, now - 1, repository],
  )

  probe.reset()
  const delivered = await inbox.ingest('check-pending', 'check_run', checkRunEvent(repository, {
    id: 7001, name: 'ci', head_sha: sha, status: 'completed', conclusion: 'success',
  }))
  expect(delivered.updated.slice().sort((a, b) => a - b)).toEqual([1, 2, 3])

  const pendingQuery = probe.statements.find(entry => entry.sql.includes('_wait_head') && entry.sql.includes('UNION ALL'))
  expect(pendingQuery).toBeDefined()
  const db = openSqlite(dbPath)
  const checkPlan = () => db.prepare(`EXPLAIN QUERY PLAN ${pendingQuery!.sql}`)
    .all(...(pendingQuery!.args as (string | number | null)[]))
    .map(row => String(row.detail))
  for (const analyze of [false, true]) {
    if (analyze) db.exec('ANALYZE')
    const plan = checkPlan()
    expect(plan.some(line => line.includes('_wait_head (scope=? AND repository=? AND wait_head=?)'))).toBe(true)
    expect(plan.some(line => line.includes('_lease (scope=? AND lease_until>?)'))).toBe(true)
    expect(plan.some(line => /SCAN \w*pull_requests/.test(line))).toBe(false)
  }
})
