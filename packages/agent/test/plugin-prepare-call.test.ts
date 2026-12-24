import { expect, it, vi } from "vitest"

import { pluginReminderMessages, preparePluginCalls, preparePluginReminder } from "../src/internal/plugin-hooks.ts"

import { preparedPluginTools } from "../src/internal/plugin-prepared-tools.ts"
import { isAsyncIterable } from "../src/internal/stream-result.ts"

it("reviews the prepared prompt once and wraps only changed tools on every call", async () => {
  const submit = vi.fn(async () => {})
  const unchanged = { name: "lookup", execute: async () => "same" }
  const replacement = { name: "lookup", execute: async () => "new" }
  const guarded = { name: "lookup", execute: async () => "denied" }
  const wrap = vi.fn(() => ({ lookup: guarded }))
  const context = {}
  const effective = [{ role: "user" as const, content: "effective" }]
  const prepared = preparePluginCalls({ submit }, () => ({
    prepareStep: () => ({ messages: effective }),
    tools: { unchanged, lookup: replacement },
  }), { unchanged, lookup: unchanged }, wrap, context, step => ({ messages: [...step.messages, { role: "user", content: "context" }] }))
  const first = await prepared.preparePluginCall({ prompt: "original" })
  const step = await first.prepareStep({
    messages: [{ role: "user", content: "original" }], initialMessages: [], responseMessages: [],
    steps: [], stepNumber: 0, instructions: undefined, initialInstructions: undefined,
    model: "openai/gpt-5.1", toolsContext: {}, runtimeContext: {},
  })
  expect(step?.messages).toEqual([...effective, { role: "user", content: "context" }])
  const transcript = {}
  preparePluginReminder(context, transcript, true)
  const tail = [{ role: "assistant" as const, content: "answer" }, { role: "user" as const, content: "reminder" }]
  expect(pluginReminderMessages(transcript, [{ role: "user", content: "original" }, ...tail])).toEqual([...effective, ...tail])
  expect(submit).toHaveBeenCalledWith("effective")
  expect(prepared.reviewedInput).toEqual({ messages: effective })
  expect(wrap).toHaveBeenCalledWith({ lookup: replacement })
  expect(first.tools).toEqual({ unchanged, lookup: guarded })
  const messages = [{ role: "user", content: "effective" }, { role: "assistant", content: "answer" }]
  const next = await prepared.preparePluginCall({ messages })
  expect(next.messages).toEqual(messages)
  expect(next.prompt).toBeUndefined()
  expect(submit).toHaveBeenCalledTimes(1)
  expect(wrap).toHaveBeenCalledTimes(2)
})

it.each([true, false])("streams prepared tools and posts only the completion (fails: %s)", async (fails) => {
  const afterTool = vi.fn(async () => {})
  const failure = new Error("failed")
  const tools = preparedPluginTools({
    lookup: { name: "lookup", async *execute() {
      yield "first"
      if (fails) throw failure
      yield "last"
    } },
  }, { beforeTool: async () => {}, afterTool })
  const values: unknown[] = []
  async function consume() {
    const output = tools.lookup!.execute!({})
    if (!isAsyncIterable(output)) throw new Error("Expected a streaming tool")
    for await (const value of output) {
      expect(afterTool).not.toHaveBeenCalled()
      values.push(value)
    }
  }
  if (fails) await expect(consume()).rejects.toBe(failure)
  else await consume()
  expect(values).toEqual(fails ? ["first"] : ["first", "last"])
  expect(afterTool).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(fails ? { error: failure } : { output: "last" }))
})
