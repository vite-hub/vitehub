import { expect, it, onTestFinished } from 'vitest'
import { createNodeSqliteInboxStorage } from '../src/babysitter/inbox/storage.ts'
import { openInbox } from './support/inbox.ts'

async function trackedInbox(onWrite?: (statement: number) => void) {
  const base = createNodeSqliteInboxStorage(':memory:')
  onTestFinished(() => base.close?.())
  const bindings: number[] = []
  const inbox = openInbox({
    repositories: ['a/b'],
    storage: {
      ...base,
      transaction: run => base.transaction(tx => run({
        async execute(sql, args) {
          if (sql.startsWith('INSERT INTO') && sql.includes('meta ')) {
            bindings.push(args?.length ?? 0)
            onWrite?.(bindings.length)
          }
          return await tx.execute(sql, args)
        },
      })),
    },
  })
  await inbox.init()
  return { inbox, bindings }
}

const entries = Array.from({ length: 200 }, (_, i) => [`pr:${i}`, i] as const)

it('bounds metadata statements and preserves duplicate key and CI timestamp order', async () => {
  const { inbox, bindings } = await trackedInbox()
  const key = 'ci-evidence:v1:test'
  const at = 'ci-evidence-at:v1:test'
  await inbox.setMetaMany([])
  expect(bindings).toEqual([])
  await inbox.setMetaMany([
    ...entries.slice(0, 31), [key, { fetchedAt: 1 }], [at, 2], [key, { fetchedAt: 3 }],
    ...entries.slice(31), ['pr:0', 201], ['pr:0', 202],
  ])
  expect(bindings).toHaveLength(7)
  expect(Math.max(...bindings)).toBeLessThanOrEqual(100)
  expect(await inbox.meta('pr:0')).toBe(202)
  expect(await inbox.meta(key)).toEqual({ fetchedAt: 3 })
  expect(await inbox.meta(at)).toBe(3)
  expect(await inbox.metaEntries('pr:')).toHaveLength(200)
})

it.each(['disconnect', 'abort'])('rolls back earlier metadata batches on %s and permits retry', async (failure) => {
  const controller = new AbortController()
  const { inbox, bindings } = await trackedInbox((statement) => {
    if (statement !== 2) return
    if (failure === 'disconnect') throw new Error(failure)
    controller.abort(new Error(failure))
  })
  await expect(inbox.setMetaMany(entries, controller.signal)).rejects.toThrow(failure)
  expect(bindings).toHaveLength(2)
  expect(await inbox.metaEntries('pr:')).toEqual([])
  await inbox.setMetaMany(entries)
  expect(await inbox.metaEntries('pr:')).toHaveLength(200)
})
