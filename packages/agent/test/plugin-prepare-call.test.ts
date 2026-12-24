import { expect, it, vi } from "vitest"

import { preparePluginCalls } from "../src/internal/plugin-hooks.ts"

it("reviews the prepared prompt once and wraps only changed tools on every call", async () => {
  const submit = vi.fn(async () => {})
  const unchanged = { name: "lookup", execute: async () => "same" }
  const replacement = { name: "lookup", execute: async () => "new" }
  const guarded = { name: "lookup", execute: async () => "denied" }
  const wrap = vi.fn(() => ({ lookup: guarded }))
  const prepared = preparePluginCalls({ submit }, () => ({
    prompt: "effective",
    tools: { unchanged, lookup: replacement },
  }), { unchanged, lookup: unchanged }, wrap)
  const first = await prepared.preparePluginCall({ prompt: "original" })
  expect(submit).toHaveBeenCalledWith("effective")
  expect(prepared.reviewedInput).toEqual({ prompt: "effective" })
  expect(wrap).toHaveBeenCalledWith({ lookup: replacement })
  expect(first.tools).toEqual({ unchanged, lookup: guarded })
  const messages = [{ role: "user", content: "effective" }, { role: "assistant", content: "answer" }]
  const next = await prepared.preparePluginCall({ messages })
  expect(next.messages).toEqual(messages)
  expect(next.prompt).toBeUndefined()
  expect(submit).toHaveBeenCalledTimes(1)
  expect(wrap).toHaveBeenCalledTimes(2)
})
