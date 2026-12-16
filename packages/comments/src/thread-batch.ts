/** Bounded server reads and conditional resolution. The caller selects the scope and checks access to each thread. */
import { commentsErrors } from "./errors.ts"
import type { Result } from "@vite-hub/runtime"
import type { Comments, CommentThread, ListCommentThreadsOptions } from "./index.ts"

/** Return at most `max` threads and report whether another thread matched, even at a page boundary. */
export async function listCommentThreads(
  comments: Pick<Comments, "list">,
  query: Omit<ListCommentThreadsOptions, "limit">,
  max: number,
): Promise<Result<{ threads: CommentThread[], more: boolean }, "COMMENTS_NOT_INSTALLED" | "COMMENTS_INVALID_INPUT">> {
  if (!Number.isSafeInteger(max) || max < 0) return [commentsErrors.COMMENTS_INVALID_INPUT({ issue: "Use a nonnegative integer for max." }), undefined]
  const threads: CommentThread[] = []
  let before = query.before
  for (;;) {
    const limit = Math.min(500, max + 1 - threads.length)
    const [error, page] = await comments.list({ ...query, before, limit })
    if (error) return [error, undefined]
    threads.push(...page)
    if (threads.length > max) return [undefined, { threads: threads.slice(0, max), more: true }]
    const last = page.at(-1)
    if (!last || page.length < limit) return [undefined, { threads, more: false }]
    before = { updatedAt: last.updatedAt, id: last.id }
  }
}

type Selection = number | Pick<CommentThread, "n" | "updatedAt">

/**
 * Resolve each number once, only if every supplied timestamp still matches. The writer must pass
 * `ifUpdatedAt` to `comments.resolve` and return false for a changed or deleted thread.
 */
export async function resolveCommentThreads<T extends CommentThread>(
  items: readonly Selection[],
  operations: {
    get: (n: number) => Promise<T | null>
    resolve: (thread: T, ifUpdatedAt: number) => Promise<boolean>
  },
) {
  const numbers = new Set(items.map(item => typeof item === "number" ? item : item.n))
  const requested = await Promise.all([...numbers].map(async n => ({ n, thread: await operations.get(n) })))
  const threads: T[] = []
  const changed: number[] = []
  for (const { n, thread } of requested) {
    if (items.some(item => typeof item !== "number" && item.n === n && item.updatedAt !== thread?.updatedAt)) {
      changed.push(n)
      continue
    }
    if (!thread || thread.status === "resolved") continue
    if (await operations.resolve(thread, thread.updatedAt)) threads.push(thread)
    else changed.push(n)
  }
  return { threads: threads.sort((a, b) => a.n - b.n), changed }
}
