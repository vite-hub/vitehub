import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createBabysitterStatusRecovery } from '../src/babysitter/status-recovery.ts'
import { detectChangedPullRequests } from '../src/babysitter/inbox/snapshot-sync.ts'
import { hasFailedActions } from '../src/babysitter/ci-recovery.ts'
import { babysitterQueueHealth } from '../src/babysitter/queue-health.ts'
import { budgetParks, PullRequestInbox, type Snapshot } from '../src/babysitter/inbox/store.ts'
import { tempDir } from './support/git.ts'
import { createTestBabysitterRuntime, openLibsqlState, openSqlite, sampleGraphqlPullRequest, samplePullRequest as pr } from './support/inbox.ts'

const first = 'acme/app', second = 'acme/web'
const closed = (number: number) => pr(number, { state: 'closed', updated_at: '2026-09-13T11:00:00Z' })
const wait = { reason: 'Required check is pending', evidenceKey: 'required:pending;feedback:none' }
const id = (s: Pick<Snapshot, 'repository' | 'number'>) => `${s.repository}#${s.number}`

async function recorded(clock: () => number) {
  const path = join(await tempDir('vitehub-inbox-open-reads-'), 'state.db')
  const storage = openLibsqlState(`file:${path}`).extension('babysitter')
  const statements: Array<[string, unknown[]]> = []
  const execute = storage.execute.bind(storage), transaction = storage.transaction.bind(storage)
  storage.execute = async (statement, args = []) => {
    statements.push([statement, args])
    return await execute(statement, args)
  }
  storage.transaction = run => transaction(tx => run({ execute: async (statement, args = []) => {
    statements.push([statement, args])
    return await tx.execute(statement, args)
  } }))
  return { path, storage, statements, execute, inbox: new PullRequestInbox({ storage, repositories: [first, second], clock }) }
}

async function mixed(inbox: PullRequestInbox) {
  for (const repository of [second, first]) for (let number = 1; number <= 6; number++) await inbox.seed(repository, pr(number))
  for (const repository of [first, second]) await inbox.seed(repository, closed(1))
  await inbox.seed(first, closed(2))
  await inbox.seed(first, pr(2, { updated_at: '2026-09-13T12:00:00Z' }))
  const claims = await inbox.claim(4)
  expect(claims.map(claim => id(claim.snapshot))).toEqual([`${first}#2`, `${second}#2`, `${first}#3`, `${second}#3`])
  expect(await inbox.finish(claims[0]!, { text: 'waiting', wait })).toBe(true)
  expect(await inbox.finish(claims[1]!, { text: 'waiting', wait })).toBe(true)
  await inbox.seed(second, closed(3))
}

it('checks a shared base once per claim transaction and rechecks after the parent closes', async () => {
  const { inbox, statements } = await recorded(() => 1_000_000)
  await inbox.seed(first, pr(1, { head: { sha: 'head-1', ref: 'main', repo: { full_name: first } } }))
  for (let number = 2; number <= 21; number++) await inbox.seed(first, pr(number))
  await inbox.seed(first, pr(22, { base: { ref: 'main', repo: { full_name: second } } }))
  await inbox.seed(second, pr(23))
  statements.length = 0
  expect((await inbox.claim(25)).map(c => c.snapshot.number)).toEqual([1, 22, 23])
  expect(statements.filter(([sql]) => sql.includes('head_repo = ?'))).toHaveLength(3)
  await inbox.seed(first, closed(1))
  expect(await inbox.claim(25)).toHaveLength(20)
  await inbox.close()
})

it('does not claim either PR when both match their own base and each other', async () => {
  const { inbox } = await recorded(() => 1_000_000)
  for (const number of [1, 2]) await inbox.seed(first, pr(number, { head: { sha: 'head-' + number, ref: 'main', repo: { full_name: first } } }))
  expect(await inbox.claim(2)).toEqual([])
  await inbox.close()
})

it('skips parent lookups in both summaries when stack children can be claimed', async () => {
  const { inbox, storage, statements } = await recorded(() => 1_000_000)
  const independent = new PullRequestInbox({ storage, repositories: [first, second], claimStackChildren: true })
  await inbox.seed(first, pr(1, { head: { sha: 'head-1', ref: 'parent', repo: { full_name: first } } }))
  await inbox.seed(first, pr(2, { base: { ref: 'parent', repo: { full_name: first } } }))
  for (const view of ['queue', 'all'] as const) {
    const [parent, child] = await inbox.summary(view)
    expect(child).toMatchObject({ number: 2, stackBlocked: true, stackParent: { number: 1, state: 'open' } })
    const expected = { ...child }
    delete expected.stackBlocked
    delete expected.stackParent
    statements.length = 0
    expect(await independent.summary(view)).toStrictEqual([parent, expected])
    expect(statements.some(([sql]) => sql.includes('parent.number'))).toBe(false)
  }
  await inbox.close()
})

it('reads open pull requests the same as a filter over every stored snapshot', async () => {
  let now = 1_000_000
  const { inbox } = await recorded(() => now)
  await mixed(inbox)
  const all = await inbox.all()
  const open = all.filter(s => s.status !== 'terminal')
  expect(all.filter(s => s.status === 'terminal').map(id)).toEqual([`${first}#1`, `${second}#1`, `${second}#3`])
  expect(all.find(s => id(s) === `${second}#3`)?.lease).toBeTruthy()

  expect([...await inbox.openStatuses()].map(([repository, statuses]) => [repository, [...statuses]])).toEqual(
    [first, second].map(repository => [repository, open.filter(s => s.repository === repository).map(s => [s.number, s.status])]))
  expect((await inbox.waitsToEvaluate(true, true)).map(id)).toEqual([`${first}#2`, `${second}#2`])
  expect(await inbox.nextProbe()).toEqual({ repository: first, number: 2, probedAt: 0 })
  expect((await inbox.claim(10)).map(claim => id(claim.snapshot))).toEqual(
    [4, 5, 6].flatMap(number => [first, second].map(repository => `${repository}#${number}`)))

  await inbox.recoverLeases()
  expect((await inbox.all()).filter(s => s.lease).map(id)).toEqual(all.filter(s => s.lease).map(id).concat([4, 5, 6].flatMap(number => [`${first}#${number}`, `${second}#${number}`])).sort())
  now += 3 * 60 * 60_000
  await inbox.recoverLeases()
  expect((await inbox.all()).filter(s => s.lease)).toEqual([])
  expect((await inbox.get(second, 3))?.status).toBe('terminal')

  await inbox.seed(first, pr(1, { updated_at: '2026-09-13T13:00:00Z' }))
  expect((await inbox.openStatuses()).get(first)?.get(1)).toBe('ready')
  expect((await inbox.claim(1)).map(claim => id(claim.snapshot))).toEqual([`${first}#3`])
}, 30_000)

it('keeps queue counters, stacks and ordered budget parks while skipping closed history', async () => {
  const now = 1_000_000
  const { inbox, execute, statements } = await recorded(() => now)
  await mixed(inbox)
  const table = 'vitehub_agent_state_babysitter_pull_requests'
  await execute(`UPDATE ${table} SET state=NULL WHERE number=6`)
  await execute(`UPDATE ${table} SET head_repo=repository WHERE number=3`)
  await execute(`UPDATE ${table} SET base_ref='fix-3' WHERE number=4`)
  await execute(`UPDATE ${table} SET summary=json_set(summary, '$.wait.reason', 'daily-pass-budget') WHERE number=2`)
  await execute(`UPDATE ${table} SET status='terminal', summary=json_set(summary, '$.status', 'terminal') WHERE number=5`)
  const all = await inbox.summary()
  const queue = await inbox.summary('queue')
  expect(all).toHaveLength(12)
  expect(queue).toEqual(all.filter(item => item.status !== 'terminal' || item.state === 'open'))
  expect(babysitterQueueHealth(queue, now)).toEqual(babysitterQueueHealth(all, now))
  expect(babysitterQueueHealth(queue, now)).toMatchObject({ suppressed: 2, stackBlocked: 1 })
  expect(budgetParks(queue).map(item => item.repository)).toEqual([first, second])
  const [query, args] = statements.find(([sql]) => sql.includes('stack_parent') && sql.includes('UNION ALL'))!
  const plan = (await execute(`EXPLAIN QUERY PLAN ${query}`, args)).map(row => row.detail)
  expect(plan).toContain(`SEARCH ${table} USING INDEX ${table}_queue (scope=? AND status=?)`)
  expect(plan).toContain(`SEARCH ${table} USING INDEX ${table}_head (scope=? AND repository=? AND state=?)`)
}, 30_000)

it('reads open pull requests through the queue and lease indexes, whatever the closed history holds', async () => {
  const { inbox, statements, execute } = await recorded(() => 1_000_000)
  await mixed(inbox)
  const table = 'vitehub_agent_state_babysitter_pull_requests'
  const plans = async () => {
    statements.length = 0
    await inbox.recoverLeases()
    await inbox.waitsToEvaluate(true, true)
    await inbox.openStatuses()
    await inbox.nextProbe()
    await inbox.claim(1, { onlyBlocked: true })
    await inbox.releaseLeases()
    const reads = statements.filter(([statement]) => /^SELECT (?:p\.)?repository\b/.test(statement) && !/WHERE scope=\? AND repository=\? AND number=\?/.test(statement))
    expect(reads).toHaveLength(6)
    const details: string[] = []
    for (const [statement, args] of reads) {
      const rows = await execute(`EXPLAIN QUERY PLAN ${statement}`, args)
      details.push(rows.map(row => String(row.detail)).find(detail => /^(?:SEARCH|SCAN) (?:p|\w+pull_requests)\b/.test(detail)) ?? '')
    }
    return details.map(detail => detail.replace(/^SEARCH \w+ USING INDEX /, '').replace(table, ''))
  }
  const indexed = ['_lease (scope=? AND lease_until<?)', ...Array.from({ length: 4 }, () => '_queue (scope=? AND status=?)'), '_lease (scope=?)']
  expect(await plans()).toEqual(indexed)

  await execute(`INSERT INTO ${table} (scope, repository, number, status, generation, handled, dirty_at, next_at, lease, lease_until, waiting, progress_blocked, state, summary, value)
    WITH RECURSIVE history(number) AS (SELECT 100 UNION ALL SELECT number + 1 FROM history WHERE number < 600)
    SELECT '', '${first}', number, 'terminal', 1, 1, number, 0, NULL, 0, 0, 0, 'closed', '{}', '{}' FROM history`)
  expect(await plans()).toEqual(indexed)
  await execute('ANALYZE')
  expect(await plans()).toEqual(indexed)
}, 30_000)

it('checks only unfamiliar open numbers against closed history when seeding is disabled', async () => {
  const { inbox, storage, statements, execute } = await recorded(() => 1_000_000)
  await inbox.seed(first, closed(1))
  await inbox.seed(first, pr(2))
  await inbox.seed(second, pr(3))
  const other = new PullRequestInbox({ storage, repositories: [first], scope: 'other' })
  await other.seed(first, pr(4))
  const nodes = [1, 2, 3, 4].map(number => sampleGraphqlPullRequest(first, number))
  const graphql = async () => ({ data: { r0: { pullRequests: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } })
  statements.length = 0
  await detectChangedPullRequests(inbox, () => graphql, [first], 1_000_000, false)
  const [active, lookup] = statements.filter(([sql]) => sql.includes('FROM vitehub_agent_state_babysitter_pull_requests'))
  expect(active?.[0]).toContain('INDEXED BY vitehub_agent_state_babysitter_pull_requests_queue')
  expect(lookup?.[1]).toEqual(['', first, '[1,3,4]'])
  const plan = await execute(`EXPLAIN QUERY PLAN ${lookup![0]}`, lookup![1])
  expect(plan.some(row => String(row.detail).includes('(scope=? AND repository=? AND number=?)'))).toBe(true)
  expect([...await inbox.metaEntries('snapshot-changed:')].map(([key]) => key).sort()).toEqual([`snapshot-changed:${first}:1`, `snapshot-changed:${first}:2`])
  expect(await inbox.get(first, 3)).toBeUndefined()
  expect(await inbox.get(first, 4)).toBeUndefined()
})

it('adds the lease and wait-head indexes to a database that an earlier version created', async () => {
  const { path, storage, inbox } = await recorded(() => 1_000_000)
  await mixed(inbox)
  const db = openSqlite(path)
  db.exec(`DROP INDEX vitehub_agent_state_babysitter_pull_requests_lease; DROP INDEX vitehub_agent_state_babysitter_pull_requests_wait_head; DELETE FROM vitehub_agent_state_babysitter_schema_version WHERE version>=4`)

  const upgraded = new PullRequestInbox({ storage, repositories: [first, second], clock: () => 1_000_000 + 3 * 60 * 60_000 })
  await upgraded.recoverLeases()
  expect((await upgraded.all()).filter(s => s.lease)).toEqual([])
  expect(db.prepare(`SELECT sql FROM sqlite_master WHERE name='vitehub_agent_state_babysitter_pull_requests_lease'`).get()?.sql).toMatch(/WHERE lease IS NOT NULL/)
  expect(db.prepare(`SELECT sql FROM sqlite_master WHERE name='vitehub_agent_state_babysitter_pull_requests_wait_head'`).get()?.sql).toMatch(/WHERE state = 'open' AND wait_head IS NOT NULL/)
  expect(db.prepare('SELECT MAX(version) AS version FROM vitehub_agent_state_babysitter_schema_version').get()?.version).toBe(5)
}, 30_000)

it('adds the wait-head index when upgrading from schema v4 to v5', async () => {
  const { path, storage, inbox } = await recorded(() => 1_000_000)
  await mixed(inbox)
  const db = openSqlite(path)
  db.exec(`DROP INDEX vitehub_agent_state_babysitter_pull_requests_wait_head; DELETE FROM vitehub_agent_state_babysitter_schema_version WHERE version=5`)

  const upgraded = new PullRequestInbox({ storage, repositories: [first, second], clock: () => 1_000_000 })
  await upgraded.get(first, 1)
  expect(db.prepare(`SELECT sql FROM sqlite_master WHERE name='vitehub_agent_state_babysitter_pull_requests_wait_head'`).get()?.sql).toMatch(/WHERE state = 'open' AND wait_head IS NOT NULL/)
  expect(db.prepare('SELECT MAX(version) AS version FROM vitehub_agent_state_babysitter_schema_version').get()?.version).toBe(5)
}, 30_000)

it('loads only changed, due and independently probed waits on a scheduler tick', async () => {
  const now = 1_000_000
  const { inbox, execute } = await recorded(() => now)
  const repo = { full_name: first, owner: { login: 'acme' }, default_branch: 'main' }
  for (let number = 1; number <= 5; number++) {
    await inbox.seed(first, pr(number, { base: { ref: number === 3 ? 'parent' : 'main', repo } }))
  }
  for (const claim of await inbox.claim(5)) {
    const number = claim.snapshot.number
    expect(await inbox.finish(claim, { text: 'waiting', wait: {
      ...wait,
      ...(number === 2 ? { retryAt: now + 60_000, diagnosis: 'retry' } : {}),
      ...(number === 4 ? { wake: { kind: 'pull-request' as const, repository: first, number: 42 } } : {}),
    } })).toBe(true)
  }
  await execute(`UPDATE vitehub_agent_state_babysitter_pull_requests SET summary=json_remove(summary, '$.waitUntil') WHERE number=5`)
  const due = async (time: number) => (await inbox.dueWaits(time)).map(s => s.number)
  expect(await inbox.workerBlockerCandidates('current')).toEqual([])
  expect((await inbox.waitsToEvaluate(true, true)).map(s => s.number)).toEqual([1, 2, 3, 4, 5])
  expect(await due(now)).toEqual([3, 4, 5])
  expect(await due(now + 60_000)).toEqual([2, 3, 4, 5])
  expect(await due(now - 1)).toEqual([3, 4, 5])
  const [retry] = await inbox.dueWaits(now + 60_000)
  expect(await inbox.acknowledgeWait(retry!, undefined, undefined, { retryAt: now + 90_000 })).toBe(true)
  expect(await due(now + 60_000)).toEqual([3, 4, 5])
  expect(await due(now + 90_000)).toEqual([2, 3, 4, 5])
})

it('skips healthy idle waits during CI recovery and reads uncertain summaries in full', async () => {
  const now = 1_000_000
  const { inbox, execute } = await recorded(() => now)
  const conclusions = ['success', 'failure', 'cancelled', 'stale', 'failure', 'failure', 'failure', 'failure', 'failure']
  for (let number = 1; number <= conclusions.length; number++) await inbox.seed(first, pr(number))
  for (const claim of await inbox.claim(conclusions.length)) {
    const number = claim.snapshot.number
    expect(await inbox.hydrate(claim, { checks: { build: {
      id: number, name: 'build', head_sha: `head-${number}`, status: 'completed', conclusion: conclusions[number - 1],
      html_url: 'https://github.com/acme/app/actions/runs/1/job/11',
    } } })).toBe(true)
    expect(await inbox.finish(claim, { text: 'waiting', wait: {
      ...wait,
      ...(number === 2 ? { retryAt: now + 60_000 } : {}),
      ...(number === 9 ? { wake: { kind: 'pull-request' as const, repository: first, number: 42 } } : {}),
    } })).toBe(true)
  }
  await execute(`UPDATE vitehub_agent_state_babysitter_pull_requests SET summary=CASE number
    WHEN 5 THEN json_remove(summary, '$.failedChecks')
    WHEN 6 THEN '{'
    WHEN 7 THEN json_set(summary, '$.failedChecks', 0)
    WHEN 8 THEN json_set(summary, '$.failedChecks', 'false') END WHERE number BETWEEN 5 AND 8`)
  const all = await inbox.waitsToEvaluate(false, true)
  const candidates = await inbox.ciRecoveryCandidates()
  expect(all.map(s => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(candidates.map(s => s.number)).toEqual([2, 3, 4, 5, 6, 7, 8])
  expect(all.filter(hasFailedActions)).toEqual(candidates)
})

it('loads only possible worker blockers and rechecks the release and head when waking', async () => {
  const { inbox, execute, statements } = await recorded(() => 1_000_000)
  for (let number = 1; number <= 8; number++) await inbox.seed(first, pr(number))
  for (const claim of await inbox.claim(8)) {
    const number = claim.snapshot.number
    if (number === 1) await inbox.recordWorkerBlocker(claim.snapshot, 'current')
    if (number === 2) await inbox.recordWorkerBlocker(claim.snapshot, 'older')
    if (number === 3) await inbox.setMeta(`worker-blocker:v1:${first}#3`, { revision: 'current', head: 'old-head' })
    await inbox.finish(claim, { text: number === 4 ? 'Waiting for a maintainer' : 'MCP tool call requires approval',
      wait: { ...wait, kind: 'external', headSha: `head-${number}` } })
  }
  await execute(`UPDATE vitehub_agent_state_babysitter_pull_requests SET summary=CASE number
    WHEN 5 THEN json_remove(summary, '$.workerBlockedV1', '$.lastResult')
    WHEN 6 THEN '{'
    WHEN 7 THEN json_remove(summary, '$.wait.kind') END WHERE number BETWEEN 5 AND 7`)
  await execute(`INSERT INTO vitehub_agent_state_babysitter_meta (scope, key, value) VALUES ('', ?, '{')`, [`worker-blocker:v1:${first}#8`])
  statements.length = 0
  expect((await inbox.workerBlockerCandidates()).map(s => s.number)).toEqual([1, 2, 3, 4, 5, 6, 8])
  const candidates = await inbox.workerBlockerCandidates('current')
  expect(candidates.map(s => s.number)).toEqual([2, 3, 5, 6, 7, 8])
  const [sql, args] = statements.find(([sql]) => sql.includes('NOT EXISTS') && sql.includes('m.scope=p.scope'))!
  const plan = await execute(`EXPLAIN QUERY PLAN ${sql}`, args)
  expect(plan.some(row => String(row.detail).includes('(scope=? AND key=?)'))).toBe(true)
  await inbox.recordWorkerBlocker(candidates[0]!, 'current')
  expect(await inbox.wakeForWorkerRelease(candidates[0]!, 'current', 'retry')).toBe(false)
  const recovery = createBabysitterStatusRecovery({ inbox, revision: 'current' })
  await expect(recovery.recover(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  await recovery.recover()
  expect((await inbox.all()).filter(s => s.status === 'ready').map(s => s.number)).toEqual([3, 5, 6, 7, 8])
  statements.length = 0
  await recovery.recover()
  expect(statements).toHaveLength(1)
})

it('reads only the due wait across status recovery and wait evaluation on a normal tick', async () => {
  const { storage } = await recorded(Date.now)
  const { runtime } = await createTestBabysitterRuntime({ runtime: { inboxStorage: storage, stallMs: 30_000 } })
  const { inbox } = runtime
  const later = Date.now() + 600_000
  for (const key of ['idle-wait-sweep-next', 'snapshot-reconcile-next', 'change-detect-next']) await inbox.setMeta(key, later)
  await inbox.setMeta(`bootstrap-rest-v1:${first}`, { at: new Date().toISOString() })
  for (let number = 1; number <= 3; number++) {
    await inbox.seed(first, pr(number, { author_association: 'MEMBER' }))
    const [claim] = await inbox.claim(1)
    await inbox.finish(claim!, { text: 'waiting', wait: { ...wait, retryAt: number === 1 ? Date.now() : later } })
  }
  vi.spyOn(inbox, 'claim').mockResolvedValue([])
  const reads: number[] = []
  const execute = storage.execute.bind(storage)
  storage.execute = async (statement, args) => {
    const rows = await execute(statement, args)
    if (statement.includes('waiting=1 AND lease IS NULL')) reads.push(rows.length)
    return rows
  }
  await runtime.reconcile('test', { track: async work => await work })
  expect(reads).toEqual([0, 1])
  expect((await inbox.get(first, 1))?.status).toBe('ready')
})

it('reads snapshots only for projections and preceding heads when claiming statuses', async () => {
  const { inbox, statements } = await recorded(() => 1_000_000)
  for (const [index, extra] of [{}, { projection: true }, { precedingHead: 'older' }].entries()) {
    const number = index + 1
    await inbox.seed(first, pr(number))
    await inbox.setMeta(`status-outbox:v1:${first}#${number}`, {
      repository: first, number, version: '1', contentKey: 'saved', head: 'head', generation: 1,
      text: 'waiting', attempts: 1, nextAt: 0, ...extra,
      activity: { runId: 'saved', status: 'waiting', updatedAt: 'now', links: [], tasks: [], summary: 'waiting' },
    })
    statements.length = 0
    expect((await inbox.claimStatusDeliveries()).map(item => item.number)).toEqual([number])
    const reads = statements.filter(([sql]) => sql.includes('FROM vitehub_agent_state_babysitter_pull_requests'))
    expect(reads).toHaveLength(index === 0 ? 0 : 1)
  }
  await inbox.close()
})

it('bounds status claims and metadata updates by scope and key', async () => {
  const { inbox, statements, execute } = await recorded(() => 1_000_000)
  const keys = ['item%_', 'item%_😀', 'item%`', 'itemXX', '末\uffff:1']
  for (const key of keys) await inbox.setMeta(key, true)
  const matching = (prefix: string) => inbox.updateMetaEntries(prefix, entries => ({ result: entries.map(([key]) => key) }))
  statements.length = 0
  expect(await inbox.claimStatusDeliveries()).toEqual([])
  expect(await matching('item%_')).toEqual(keys.slice(0, 2))
  const reads = statements.filter(([sql]) => /^SELECT .* FROM \w+_meta /.test(sql))
  expect(reads).toHaveLength(2)
  for (const [sql, args] of reads) {
    const plan = await execute(`EXPLAIN QUERY PLAN ${sql}`, args)
    expect(plan[0]?.detail).toContain('(scope=? AND key>? AND key<?)')
  }
  expect(await matching('')).toEqual(keys)
  expect(await matching('末\uffff')).toEqual(keys.slice(-1))
})
