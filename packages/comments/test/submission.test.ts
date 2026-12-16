import { afterEach, expect, it, vi } from "vitest"

import { commentRequestId, createCommentSubmission } from "../src/client.ts"

afterEach(() => {
  vi.useRealTimers()
})

it("reuses a retry key for the same draft, including the session, target and files", () => {
  const factory = new Function(`return (${createCommentSubmission.toString()})(${commentRequestId.toString()})`)() as ReturnType<typeof createCommentSubmission>
  const file = new Blob(["shot"])
  const user = {}
  const key = factory.requestId(user, 1, "A", file)
  expect(factory.requestId(user, 1, "A", file)).toBe(key)
  expect(factory.requestId(user, 1, "A", new Blob(["shot"]))).not.toBe(key)
  const next = factory.requestId(user, 1, "B")
  expect(factory.requestId(user, 2, "B")).not.toBe(next)
  const same = factory.requestId(user, 2, "B")
  const session = {}
  const other = factory.requestId(session, 2, "B")
  expect(other).not.toBe(same)
  factory.reset()
  expect(factory.requestId(session, 2, "B")).not.toBe(other)
})

it("checks for a lost receipt and retries only after a confirmed miss", async () => {
  vi.useFakeTimers()
  const draft = createCommentSubmission(commentRequestId)
  const post = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response(null, { status: 503 }))
  const receipt = Response.json({ n: 1 })
  const lookup = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(null).mockResolvedValueOnce(receipt)
  const pending = draft.send({ signal: new AbortController().signal, post, lookup, waiting: vi.fn(), current: () => true })
  await vi.runAllTimersAsync()
  expect(await pending).toBe(receipt)
  expect(post).toHaveBeenCalledTimes(2)
  expect(lookup).toHaveBeenCalledTimes(3)
})

it.each(["abort", "session"])("stops a retry when the frame changes (%s)", async (change) => {
  vi.useFakeTimers()
  const controller = new AbortController()
  let current = true
  const post = vi.fn(async () => new Response(null, { status: 502 }))
  const lookup = vi.fn(async () => null)
  const pending = createCommentSubmission(commentRequestId).send({ signal: controller.signal, post, lookup, waiting: vi.fn(), current: () => current })
  await vi.advanceTimersByTimeAsync(1)
  if (change === "abort") controller.abort()
  else current = false
  await vi.runAllTimersAsync()
  expect(await pending).toBeUndefined()
  expect(lookup).not.toHaveBeenCalled()
  expect(post).toHaveBeenCalledTimes(1)
})

it("does not resend when the receipt check outlasts the retry window", async () => {
  vi.useFakeTimers()
  const post = vi.fn(async () => new Response(null, { status: 504 }))
  const lookup = vi.fn(async () => {
    vi.setSystemTime(Date.now() + 120_000)
    return null
  })
  const pending = createCommentSubmission(commentRequestId).send({ signal: new AbortController().signal, post, lookup, waiting: vi.fn(), current: () => true })
  await vi.runAllTimersAsync()
  expect(await pending).toBeUndefined()
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledTimes(1)
})
