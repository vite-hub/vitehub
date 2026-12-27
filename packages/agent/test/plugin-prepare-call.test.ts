import { expect, it, vi } from "vitest"

import { pluginReminderMessages, preparePluginCalls, preparePluginReminder } from "../src/internal/plugin-hooks.ts"

import { preparedPluginTools } from "../src/internal/plugin-prepared-tools.ts"
import { isAsyncIterable } from "../src/internal/stream-result.ts"

it("reviews the prepared prompt once and wraps only changed tools on every call", async () => {
  const submit = vi.fn(async () => [])
  const unchanged = { name: "lookup", execute: async () => "same" }
  const replacement = { name: "lookup", execute: async () => "new" }
  const guarded = { name: "lookup", execute: async () => "denied" }
  const wrap = vi.fn(() => ({ lookup: guarded }))
  const context = {}
  const effective: Array<{ role: "user" | "assistant", content: string }> = [{ role: "user", content: "effective" }]
  const setup = vi.fn(async () => {})
  const pendingContext: string[] = []
  const initialMessages = [...effective, { role: "assistant" as const, content: "prefill" }, { role: "user" as const, content: "original" }]
  let replacementMessages: typeof effective | undefined
  const reviewedPrompt = vi.fn()
  const prepared = preparePluginCalls({ submit, reviewedPrompt }, () => ({
    messages: replacementMessages,
    prepareStep: () => ({ messages: effective }),
    tools: { unchanged, lookup: replacement },
  }), { unchanged, lookup: unchanged }, wrap, context, step => ({ messages: [...step.messages, { role: "user", content: "context" }] }), { setup, pendingContext, initialMessages })
  const first = await prepared.preparePluginCall({ prompt: "original" })
  const options = {
    messages: [{ role: "user" as const, content: "original" }], initialMessages: [], responseMessages: [],
    steps: [], stepNumber: 0, instructions: undefined, initialInstructions: undefined,
    model: "openai/gpt-5.1", toolsContext: {}, runtimeContext: {},
  }
  submit.mockRejectedValueOnce(new Error("denied"))
  await expect(first.prepareStep(options)).rejects.toThrow("denied")
  expect(setup).not.toHaveBeenCalled()
  submit.mockClear()
  const step = await first.prepareStep(options)
  expect(step?.messages).toEqual([...effective, { role: "user", content: "context" }])
  const transcript = {}
  preparePluginReminder(context, transcript, true)
  const tail = [{ role: "assistant" as const, content: "answer" }, { role: "user" as const, content: "reminder" }]
  expect(pluginReminderMessages(transcript, [{ role: "user", content: "original" }, ...tail])).toEqual([...step!.messages!, ...tail])
  expect(submit).toHaveBeenCalledWith("effective")
  expect(reviewedPrompt).toHaveBeenCalledWith(["effective", "context"])
  expect(submit).toHaveBeenCalledBefore(setup)
  pendingContext.push("post")
  const tool = { role: "tool" as const, content: [] }
  prepared.completeStep([tool])
  preparePluginReminder(context, transcript, true)
  expect(pluginReminderMessages(transcript, tail)).toEqual([...step!.messages!, tool, { role: "user", content: "post" }, ...tail])
  expect(prepared.reviewedInput).toEqual({ messages: step?.messages })
  expect(wrap).toHaveBeenCalledWith({ lookup: replacement })
  expect(first.tools).toEqual({ unchanged, lookup: guarded })
  const messages = [{ role: "user", content: "effective" }, { role: "assistant", content: "answer" }]
  const next = await prepared.preparePluginCall({ messages })
  expect(next.messages).toEqual(messages)
  expect(next.prompt).toBeUndefined()
  await first.prepareStep({ ...options, stepNumber: 1 })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(wrap).toHaveBeenCalledTimes(2)
  replacementMessages = [{ role: "user", content: "redacted" }]
  expect((await prepared.preparePluginCall({ messages })).messages).toEqual(replacementMessages)
  effective[0] = { role: "user", content: "edited" }
  effective.push({ role: "assistant", content: "answer" })
  await first.prepareStep({ ...options, stepNumber: 1, messages: [...tail] })
  expect(reviewedPrompt).toHaveBeenLastCalledWith(["edited", "context"])
  expect(setup).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenLastCalledWith("edited")
  expect(prepared.reviewedInput.messages?.[0]?.content).toBe("edited")
})

it.each([true, false])("streams prepared tools and posts only the completion (fails: %s)", async (fails) => {
  const afterTool = vi.fn(async () => [])
  const failure = new Error("failed")
  async function* progress() {
    yield "first"
    if (fails) throw failure
    yield "last"
  }
  const tools = preparedPluginTools({
    lookup: { name: "lookup", execute: () => progress() },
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

it("returns a single final result for an ordinary prepared tool", async () => {
  const afterTool = vi.fn(async () => [])
  const tools = preparedPluginTools({ lookup: { name: "lookup", execute: async () => "done" } }, { beforeTool: async () => {}, afterTool })
  expect(await tools.lookup!.execute!({})).toBe("done")
  expect(afterTool).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ output: "done" }))
})
