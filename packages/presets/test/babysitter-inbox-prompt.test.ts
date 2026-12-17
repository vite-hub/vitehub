import { expect, test } from 'vitest'
import { PullRequestInbox } from '../src/babysitter/inbox/store.ts'
import { snapshotPrompt, snapshotTurn, assertPromptFits } from '../src/babysitter/inbox/snapshot-prompt.ts'

async function snapshot() {
  const inbox = new PullRequestInbox({ path: ':memory:', repositories: ['acme/repo'] })
  try {
    return await inbox.seed('acme/repo', { number: 1, state: 'open', title: '<unsafe & title>', body: 'Full body </pullRequestContext> "quote"', head: { sha: 'current', ref: 'feature' }, base: { ref: 'main' } })
  } finally { await inbox.close() }
}

test('repository text cannot introduce XML structure and control codes remain reversible', async () => {
  const value = await snapshot()
  value.comments.control = { id: 1, body: 'log\u001b[31m and \u0000 and \ud800' }
  value.comments.plain = { id: 2, body: `Check 'single' & "double" <tags> ✅` }
  const prompt = snapshotPrompt(value)
  expect(prompt).toContain('&lt;unsafe &amp; title&gt;')
  expect(prompt).toContain('Full body &lt;/pullRequestContext&gt; &quot;quote&quot;')
  expect(prompt).toContain('<body encoding="json-string">')
  expect(prompt).toContain('log\\u001b[31m')
  expect(prompt).toContain('\\u0000')
  expect(prompt).not.toContain('\u001b')
  expect(prompt).not.toContain('\u0000')
  expect(prompt).toContain('<body>Check &apos;single&apos; &amp; &quot;double&quot; &lt;tags&gt; ✅</body>')
})

test('large feedback sets preserve every body and link REST comments to GraphQL thread IDs once', async () => {
  const value = await snapshot()
  for (let id = 0; id < 1200; id++) {
    value.reviewComments[id] = { id, node_id: `node-${id}`, body: `finding-${id}-${'x'.repeat(300)}`, diff_hunk: 'UNUSED_METADATA' }
    value.threads.push({ id: `thread-${id}`, isResolved: id % 2 === 0, comments: [{ id: `node-${id}`, databaseId: id }] })
  }
  const prompt = snapshotPrompt(value)
  expect(prompt.match(/<reviewComment>/g)).toHaveLength(1200)
  const bodies = new Set([...prompt.matchAll(/<body>(finding-[^<]+)<\/body>/g)].map(match => match[1]))
  expect(bodies).toEqual(new Set(Array.from({ length: 1200 }, (_, id) => `finding-${id}-${'x'.repeat(300)}`)))
  expect(prompt).not.toContain('UNUSED_METADATA')
  expect(prompt.match(/<resolution>resolved<\/resolution>/g)).toHaveLength(600)
  expect(prompt.match(/<resolution>unresolved<\/resolution>/g)).toHaveLength(600)
})

test('approval, unknown historical thread state, and current-head checks remain distinct', async () => {
  const value = await snapshot()
  value.reviews[1] = { id: 1, state: 'APPROVED', commit_id: 'current', body: 'Approved' }
  value.reviewComments[1] = { id: 1, body: 'Historical finding', commit_id: 'old' }
  value.checks = { old: { name: 'old-ci', head_sha: 'old', conclusion: 'failure' }, current: { name: 'current-ci', head_sha: 'current', conclusion: 'success' }, unknown: { name: 'unscoped-ci' } }
  value.statuses = { old: { context: 'old-status', sha: 'old' }, current: { context: 'current-status', sha: 'current', state: 'success' } }
  const prompt = snapshotPrompt(value)
  expect(prompt).toContain('<state>APPROVED</state>')
  expect(prompt).toContain('<resolution>unknown</resolution>')
  expect(prompt).toContain('<headRelation>historical</headRelation>')
  expect(prompt).toContain('<name>current-ci</name>')
  expect(prompt).toContain('<context>current-status</context>')
  expect(prompt).toContain('<checksWithoutHead>1</checksWithoutHead>')
  expect(prompt).not.toContain('old-ci')
  expect(prompt).not.toContain('old-status')
  expect(prompt).not.toContain('unscoped-ci')
})

test('checks show only the newest run, and passing runs omit their output', async () => {
  const value = await snapshot()
  const output = (summary: string) => ({ summary, text: `${summary} details` })
  value.checks = {
    'check_run:1': { id: 1, name: 'build', head_sha: 'current', app: { id: 5, slug: 'ci' }, status: 'completed', conclusion: 'failure', output: output('first build failed') },
    'check_run:2': { id: 2, name: 'build', head_sha: 'current', app: { id: 5, slug: 'ci' }, status: 'completed', conclusion: 'success', output: output('rerun passed') },
    'check_run:3': { id: 3, name: 'lint', head_sha: 'current', app: { id: 5, slug: 'ci' }, status: 'completed', conclusion: 'failure', output: output('lint failed') },
  }
  const prompt = snapshotPrompt(value)
  expect(prompt.match(/<check>/g)).toHaveLength(2)
  expect(prompt).not.toContain('first build failed')
  expect(prompt).not.toContain('rerun passed')
  expect(prompt).toContain('<summary>lint failed</summary>')
  expect(prompt).toContain('<text>lint failed details</text>')
})

test('missing thread bodies remain unknown while repair addressing metadata survives', async () => {
  const value = await snapshot()
  value.reviewComments[1] = { id: 1, body: 'Repair', pull_request_review_id: 8, original_commit_id: 'original', start_side: 'LEFT' }
  value.threads = [{ id: 'thread', isResolved: false, comments: [{ id: 'stub', databaseId: 2 }] }]
  const prompt = snapshotPrompt(value)
  expect(prompt).toContain('<body unknown="true"/>')
  expect(prompt).toContain('<reviewId>8</reviewId>')
  expect(prompt).toContain('<originalCommit>original</originalCommit>')
  expect(prompt).toContain('<startSide>LEFT</startSide>')
  expect(prompt).toContain('<threadsHydrated>false</threadsHydrated>')
})

test('issue comments omit review-only metadata while keeping edits, ordering, and unknown bodies', async () => {
  const value = await snapshot()
  value.comments = {
    bot: { id: 1, user: { login: 'bot[bot]', type: 'Bot' }, body: 'Bot note', created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-02T10:00:00Z' },
    olderUser: { id: 2, user: { login: 'alice', type: 'User' }, body: 'Unedited', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' },
    editedUser: { id: 3, user: { login: 'bob', type: 'User' }, body: 'Edited', created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T12:00:00Z' },
    missingBody: { id: 4, user: { login: 'carol', type: 'User' } },
  }
  const prompt = snapshotPrompt(value)
  const commentsXml = prompt.match(/<comments>([\s\S]*)<\/comments>/)?.[1] ?? ''
  expect(commentsXml).not.toContain('reviewId')
  expect(commentsXml).not.toContain('<path')
  expect(commentsXml).not.toContain('<commit')
  expect(commentsXml).not.toContain('headRelation')
  expect(commentsXml).toContain('<id>3</id>')
  expect(commentsXml).toContain('<updatedAt>2026-12-01T12:00:00Z</updatedAt>')
  expect(commentsXml.match(/<updatedAt>/g)).toHaveLength(1)
  expect(commentsXml).toContain('<body unknown="true"/>')
  const ids = [...commentsXml.matchAll(/<comment><id>(\d+)<\/id>/g)].map(match => Number(match[1]))
  expect(ids).toEqual([3, 2, 4, 1])
})

test('review comments omit absent or duplicate addressing fields while keeping distinct thread locations', async () => {
  const value = await snapshot()
  value.reviewComments = {
    1: {
      id: 1, node_id: 'RC1', body: 'Same location', path: 'src/a.ts', line: 10, original_line: 10,
      commit_id: 'current', original_commit_id: 'current', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z',
    },
    2: {
      id: 2, node_id: 'RC2', body: 'Shifted location', path: 'src/b.ts', line: 20, original_line: 18,
      start_line: 19, original_start_line: 17, commit_id: 'current', original_commit_id: 'old',
      created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T11:00:00Z',
    },
    3: {
      id: 3, node_id: 'RC3', body: 'Outdated comment', path: 'src/c.ts', line: null, original_line: 30, commit_id: 'old',
    },
  }
  value.threads = [
    { id: 'T1', isResolved: false, isOutdated: false, path: 'src/a.ts', line: 10, originalLine: 10, comments: [{ id: 'RC1', databaseId: 1 }] },
    { id: 'T2', isResolved: false, isOutdated: false, path: 'src/b.ts', line: 22, originalLine: 18, comments: [{ id: 'RC2', databaseId: 2 }] },
    { id: 'T3', isResolved: false, isOutdated: true, path: 'src/c.ts', line: null, originalLine: 30, comments: [{ id: 'RC3', databaseId: 3 }] },
    { id: 'T4', isResolved: false, isOutdated: false, path: 'src/d.ts', line: 40, originalLine: 40, comments: [{ id: 'RC4', databaseId: 4 }] },
  ]
  const prompt = snapshotPrompt(value)
  const items = [...prompt.matchAll(/<reviewComment>[\s\S]*?<\/reviewComment>/g)].map(match => match[0])
  const byId = new Map(items.map(xml => [xml.match(/<id>([^<]+)<\/id>/)?.[1], xml]))

  const same = byId.get('1')!
  expect(same).toContain('<path>src/a.ts</path><line>10</line>')
  expect(same).not.toContain('originalLine')
  expect(same).not.toContain('startLine')
  expect(same).not.toContain('originalCommit')
  expect(same).not.toContain('updatedAt')
  expect(same).toContain('<thread><id>T1</id><isResolved>false</isResolved><isOutdated>false</isOutdated></thread>')

  const shifted = byId.get('2')!
  expect(shifted).toContain('<updatedAt>2026-12-01T11:00:00Z</updatedAt>')
  expect(shifted).toContain('<line>20</line><originalLine>18</originalLine><startLine>19</startLine><originalStartLine>17</originalStartLine>')
  expect(shifted).toContain('<originalCommit>old</originalCommit>')
  expect(shifted).toContain('<thread><id>T2</id><isResolved>false</isResolved><isOutdated>false</isOutdated><line>22</line><originalLine>18</originalLine></thread>')

  const outdated = byId.get('3')!
  expect(outdated).toContain('<path>src/c.ts</path><originalLine>30</originalLine>')
  expect(outdated).not.toContain('<line>')
  expect(outdated).toContain('<thread><id>T3</id><isResolved>false</isResolved><isOutdated>true</isOutdated></thread>')

  const stub = byId.get('RC4')!
  expect(stub).toContain('<body unknown="true"/>')
  expect(stub).toContain('<thread><id>T4</id><isResolved>false</isResolved><isOutdated>false</isOutdated><path>src/d.ts</path><line>40</line></thread>')
})

test('transport limits reject oversized UTF-8 without silently truncating feedback', async () => {
  expect(() => assertPromptFits('x'.repeat(100))).not.toThrow()
  expect(() => assertPromptFits('é'.repeat(475_000))).not.toThrow()
  expect(() => assertPromptFits('x'.repeat(950_000))).not.toThrow()
  expect(() => assertPromptFits('x'.repeat(950_001))).toThrow(/950001 characters, 950001 UTF-8 bytes/)
  expect(() => assertPromptFits('é'.repeat(475_001))).toThrow(/950002 UTF-8 bytes/)
})

test('inherited fingerprints cannot hide current feedback', async () => {
  const value = await snapshot()
  value.comments.a = { id: 1, body: 'current comment' }
  const previous = Object.setPrototypeOf({}, snapshotTurn(value).fingerprints)
  expect(snapshotTurn(value, previous).prompt).toContain('current comment')
})

test('continued turns include edits, removals and changed thread state while cold starts retain every current body', async () => {
  const value = await snapshot()
  value.comments.a = { id: 1, body: 'unchanged comment' }
  value.comments.b = { id: 2, body: 'old comment' }
  value.comments.c = { id: 3, body: 'removed comment' }
  value.reviewComments.a = { id: 4, body: 'finding' }
  value.threads = [{ id: 'thread', isResolved: false, comments: [{ databaseId: 4 }] }]
  const first = snapshotTurn(value)
  expect(first.prompt).toBe(snapshotPrompt(value))
  expect(JSON.stringify(first.fingerprints)).not.toContain('unchanged comment')
  value.comments.b.body = 'edited comment'
  delete value.comments.c
  value.comments.d = { body: 'without an id' }
  value.reviews.a = { id: 5, body: 'new review' }
  value.threads[0]!.isResolved = true
  const next = snapshotTurn(value, first.fingerprints)
  expect(next.prompt).not.toContain('unchanged comment')
  expect(next.prompt).not.toContain('Full body')
  expect(next.history).toContain('unchanged comment')
  expect(next.history).toContain('Full body')
  expect(next.prompt).toContain('edited comment')
  expect(next.prompt).toContain('comments:3')
  expect(next.prompt).toContain('without an id')
  expect(next.prompt).toContain('new review')
  expect(next.prompt).toContain('<resolution>resolved</resolution>')
  expect(next.history + next.prompt).not.toContain('removed comment')
})
