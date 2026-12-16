import { expect, it, vi } from "vitest"

import type { CommentThread } from "../src/index.ts"
import { listCommentThreads, resolveCommentThreads } from "../src/server.ts"
import { ada, anchor, createComments, grace } from "./harness.ts"

it("checks one past a full page and keeps the filters and cursor for ties", async () => {
  const comments = await createComments()
  const [, thread] = await comments.create({ page: "/", anchor, body: "A", author: ada })
  const rows = Array.from({ length: 501 }, (_, i) => ({ ...thread!, id: String(999 - i) }))
  const list = vi.fn<typeof comments.list>().mockResolvedValueOnce([undefined, rows.slice(0, 500)]).mockResolvedValueOnce([undefined, rows.slice(500)])
  const query = { page: "/", revision: { lte: 2 } }
  const [, result] = await listCommentThreads({ list }, query, 500)
  expect(result?.more).toBe(true)
  expect(result?.threads).toHaveLength(500)
  expect(list.mock.calls[1]).toEqual([{ ...query, limit: 1, before: { id: "500", updatedAt: thread!.updatedAt } }])
  expect(await listCommentThreads(comments, { page: "/" }, 1)).toEqual([undefined, { more: false, threads: [thread] }])
})

it("resolves each number once and skips stale, conflicting and concurrently edited threads", async () => {
  const comments = await createComments()
  const rows: CommentThread[] = []
  for (const body of ["One", "Two", "Three"]) {
    const [, thread] = await comments.create({ page: "/", anchor, body, author: ada })
    rows.push(thread!)
  }
  const [first, second, third] = rows
  const get = vi.fn(async (n: number) => rows.find(row => row.n === n) ?? null)
  const result = await resolveCommentThreads([first!, first!, second!, { n: second!.n, updatedAt: 1 }, third!.n, 99], {
    get,
    async resolve(thread, ifUpdatedAt) {
      if (thread === third) await comments.reply(thread.id, { author: grace, body: "Wait" })
      const [error] = await comments.resolve(thread.id, { by: ada, ifUpdatedAt })
      return !error
    },
  })
  expect(get).toHaveBeenCalledTimes(4)
  expect(result).toEqual({ threads: [first], changed: [second!.n, third!.n] })
})
