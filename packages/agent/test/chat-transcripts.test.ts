import { expect, it, vi } from "vitest"
import { createTranscriptRecorder } from "../src/server/chat-transcripts.ts"

it("reports failed transcript and participant writes without stopping delivery", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  const append = vi.fn()
    .mockRejectedValueOnce(new Error("Transcript store unavailable"))
    .mockResolvedValue({ userKey: "user" })
  const appendToList = vi.fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("Participant index unavailable"))
  const recorder = createTranscriptRecorder({ getList: async () => [], appendToList } as never, "test:")
  recorder.chat = { history: { user: { append } } } as never

  try {
    await recorder.inbound({ id: "thread" } as never, { id: "current" } as never, { skipped: [{ id: "skipped" }] } as never)
    await recorder.outbound({} as never, "thread", "reply", "Reply", "user-2")

    expect(append).toHaveBeenNthCalledWith(2, { id: "thread" }, { id: "current" })
    expect(appendToList).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenNthCalledWith(1, "[vitehub] Could not record an inbound Channel transcript or its participant.")
    expect(warn).toHaveBeenNthCalledWith(2, "[vitehub] Could not record an outbound Channel transcript or its participant.")
  } finally {
    warn.mockRestore()
  }
})

it("memoizes known thread participants across a burst and retries after a failed participant write", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  const listData = new Map<string, string[]>()
  const getList = vi.fn(async (key: string) => [...(listData.get(key) ?? [])])
  const appendToList = vi.fn(async (key: string, value: string) => {
    const items = listData.get(key) ?? []
    items.push(value)
    listData.set(key, items)
  })
  const append = vi.fn(async () => ({ userKey: "user-1" }))
  const recorder = createTranscriptRecorder({ getList, appendToList } as never, "test:")
  recorder.chat = { history: { user: { append } } } as never

  try {
    for (let i = 0; i < 20; i++) {
      await recorder.inbound({ id: "thread-1" } as never, { id: `msg-${i}` } as never)
    }
    await recorder.outbound({} as never, "thread-1", "reply-1", "Hello", "user-1")

    expect(getList).toHaveBeenCalledTimes(1)
    expect(appendToList).toHaveBeenCalledTimes(1)

    appendToList.mockRejectedValueOnce(new Error("transient write failure"))
    await recorder.outbound({} as never, "thread-2", "reply-2", "Hello", "user-2")
    await recorder.outbound({} as never, "thread-2", "reply-3", "Retry", "user-2")

    expect(getList).toHaveBeenCalledTimes(3)
    expect(appendToList).toHaveBeenCalledTimes(3)
  } finally {
    warn.mockRestore()
  }
})
