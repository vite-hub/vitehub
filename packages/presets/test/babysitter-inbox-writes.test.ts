import { expect, it } from 'vitest'
import { PullRequestInbox } from '../src/babysitter/inbox/store.ts'
import { createNodeSqliteInboxStorage } from '../src/babysitter/inbox/storage.ts'

const repository = 'vite-hub/vitehub'
const pr = { number: 7, state: 'open', user: { login: 'onmax' }, head: { sha: 'a', ref: 'fix' }, base: { sha: 'base', ref: 'main' }, updated_at: '2026-09-13T10:00:00Z' }
const post = (inbox: PullRequestInbox, id: string, event: string, payload: object) => inbox.ingest(id, event, { repository: { full_name: repository }, ...payload })
const activity = (body: string) => ({ action: 'edited', issue: { number: 7, pull_request: {} }, comment: { id: 99, user: { login: 'bot[bot]', type: 'Bot' }, body: `<!-- vitehub-agent-activity: --> ${body}` } })
const human = (body: string) => ({ action: 'edited', issue: { number: 7, pull_request: {} }, comment: { id: 5, user: { login: 'human', type: 'User' }, body } })

function counted() {
  const base = createNodeSqliteInboxStorage(':memory:')
  const writes: string[] = []
  const track = <T extends { execute: (sql: string, args?: unknown[]) => Promise<unknown> }>(executor: T): T => ({
    ...executor,
    execute: async (sql: string, args?: unknown[]) => {
      if (/^\s*(insert|update|delete)\b/i.test(sql)) writes.push(sql.replace(/\s+/g, ' ').trim())
      return await executor.execute(sql, args)
    },
  })
  const storage = { ...track(base), transaction: <T>(run: Parameters<typeof base.transaction<T>>[0]) => base.transaction(tx => run(track(tx))) }
  return { storage, writes, pullRequestWrites: () => writes.filter(sql => /INTO \w*pull_requests/.test(sql)).length }
}

async function hydrated(inbox: PullRequestInbox) {
  await inbox.seed(repository, pr)
  const [claim] = await inbox.claim(1)
  await inbox.hydrate(claim!, { comments: { 1: { id: 1, body: 'Please repair this', user: { login: 'human', type: 'User' } } }, hydrated: true, refresh: false, feedbackRefresh: false })
  await inbox.finish(claim!, { text: 'done' })
}

it('skips the snapshot write when an own-activity event changes nothing', async () => {
  const { storage, pullRequestWrites } = counted()
  const inbox = new PullRequestInbox({ storage, repositories: [repository], activityAuthors: ['bot[bot]'] })
  await hydrated(inbox)
  await post(inbox, 'first', 'issue_comment', activity('Working 1'))
  const before = pullRequestWrites()
  await post(inbox, 'second', 'issue_comment', activity('Working 2'))
  await post(inbox, 'third', 'issue_comment', activity('Working 3'))
  expect(pullRequestWrites()).toBe(before)
  await inbox.close()
})

it('still writes every column and runs side effects when the snapshot changes', async () => {
  const { storage, pullRequestWrites } = counted()
  const inbox = new PullRequestInbox({ storage, repositories: [repository], activityAuthors: ['bot[bot]'] })
  await hydrated(inbox)
  const before = pullRequestWrites()
  await post(inbox, 'edit', 'issue_comment', human('Please repair this differently'))
  expect(pullRequestWrites()).toBe(before + 1)
  const [row] = await storage.execute(`SELECT value, summary, status, generation, head_sha, head_ref, base_ref, state FROM ${storage.tablePrefix}pull_requests`)
  expect(JSON.parse(String(row!.value)).comments['5'].body).toBe('Please repair this differently')
  expect(JSON.parse(String(row!.summary)).number).toBe(7)
  expect([row!.head_sha, row!.head_ref, row!.base_ref, row!.state]).toEqual(['a', 'fix', 'main', 'open'])
  await post(inbox, 'closed', 'pull_request', { action: 'closed', pull_request: { ...pr, state: 'closed', updated_at: '2026-09-13T11:00:00Z' } })
  const [closed] = await storage.execute(`SELECT state, status FROM ${storage.tablePrefix}pull_requests`)
  expect(closed).toMatchObject({ state: 'closed', status: 'terminal' })
  await inbox.close()
})

it('keeps results and deduplicates ignored and accepted deliveries without storing payloads', async () => {
  const { storage } = counted()
  const inbox = new PullRequestInbox({ storage, repositories: [repository] })
  const ignored = await post(inbox, 'ignored', 'ping', {})
  expect(ignored).toMatchObject({ ignored: true, reason: 'irrelevant event' })
  const [row] = await storage.execute(`SELECT payload, result FROM ${storage.tablePrefix}deliveries WHERE id='ignored'`)
  expect(row!.payload).toBeNull()
  expect(JSON.parse(String(row!.result))).toMatchObject({ ignored: true, reason: 'irrelevant event' })
  expect(await post(inbox, 'ignored', 'ping', {})).toMatchObject({ duplicate: true })
  await inbox.seed(repository, pr)
  const comment = human('Please repair this')
  await post(inbox, 'accepted', 'issue_comment', comment)
  const [accepted] = await storage.execute(`SELECT payload, result FROM ${storage.tablePrefix}deliveries WHERE id='accepted'`)
  expect(accepted!.payload).toBeNull()
  expect(JSON.parse(String(accepted!.result))).toMatchObject({ accepted: true, updated: [pr.number] })
  expect(await post(inbox, 'accepted', 'issue_comment', comment)).toMatchObject({ duplicate: true })
  await inbox.close()
})

it('writes only changed metadata and keeps the CI evidence expiry time current', async () => {
  const storage = createNodeSqliteInboxStorage(':memory:')
  const inbox = new PullRequestInbox({ storage, repositories: [repository] })
  const changes = async () => (await storage.execute('SELECT total_changes() AS count'))[0]!.count
  const key = 'ci-evidence:v1:job-log:7'
  try {
    await inbox.setMeta(key, { fetchedAt: 1, log: 'first' })
    const before = Number(await changes())
    await inbox.setMeta(key, { fetchedAt: 1, log: 'first' })
    expect(await changes()).toBe(before)
    await inbox.setMeta(key, { fetchedAt: 1, log: 'second' })
    expect(await changes()).toBe(before + 1)
    expect(await inbox.meta(key)).toEqual({ fetchedAt: 1, log: 'second' })
    await inbox.setMeta(key, { fetchedAt: 2, log: 'second' })
    expect(await inbox.meta('ci-evidence-at:v1:job-log:7')).toBe(2)
  } finally {
    await storage.close?.()
  }
})
