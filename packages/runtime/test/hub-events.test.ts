import { afterEach, expect, it, vi } from "vitest"

import { emitCommittedHubEvent, installHubEventEmitter } from "../src/internal/hub-events.ts"

afterEach(() => {
  installHubEventEmitter(undefined)
  vi.restoreAllMocks()
})

it("tries to save an already committed event once more with the same key", async () => {
  const emit = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined)
  installHubEventEmitter({ listens: () => true, emit, stage: async () => ({ statements: [] }) })
  const data = { form: "contact", submission: "s1" }
  await emitCommittedHubEvent("forms.submit", data, data.submission)
  expect(emit.mock.calls).toEqual(Array(2).fill(["forms.submit", data, { key: "s1" }]))
})

it("warns once without the payload or the storage error after two failed saves", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const emit = vi.fn().mockRejectedValue(new Error("private cause"))
  installHubEventEmitter({ listens: () => true, emit, stage: async () => ({ statements: [] }) })
  await emitCommittedHubEvent("comments.comment", { thread: "private thread", message: "private message" }, "private key")
  expect(emit).toHaveBeenCalledTimes(2)
  expect(warn.mock.calls).toEqual([["[vitehub] The write succeeded but ViteHub could not save the comments.comment event."]])
})
