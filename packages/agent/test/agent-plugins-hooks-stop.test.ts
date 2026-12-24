import { afterAll, afterEach, beforeAll, expect, it } from "vitest"

import { runAgent } from "../src/index.ts"
import { emulateModels } from "../src/test/emulate-models.ts"
import { fail, hookedAgent, hookedPlugin } from "./support/plugin-hooks.ts"

import type { EmulatedModels } from "../src/test/emulate-models.ts"
import type { HookedPlugin } from "./support/plugin-hooks.ts"

let ai: EmulatedModels
let plugin: HookedPlugin | undefined

beforeAll(async () => {
  ai = await emulateModels({
    rules: [
      { id: "continued", match: { textContains: "Check the units." }, reply: [{ type: "text", text: "It is 20 C." }] },
      { id: "answer", match: {}, reply: [{ type: "text", text: "Done." }] },
    ],
  })
})

afterAll(async () => {
  await ai.close()
})

afterEach(async () => {
  await plugin?.close()
  await ai.reset()
})

it("runs Stop after a normal completion with continuation_active false", async () => {
  plugin = await hookedPlugin({ Stop: "" })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(await plugin.inputs("Stop")).toEqual([{ continuation_active: false, cwd: "/workspace", hook_event_name: "Stop", session_id: expect.any(String) }])
})

it("continues once with the reason, then runs Stop again with continuation_active true", async () => {
  plugin = await hookedPlugin({ Stop: `if (!input.continuation_active) print({ decision: "continue", reason: "Check the units." })` })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("It is 20 C.")
  expect((await plugin.inputs("Stop")).map(input => input.continuation_active)).toEqual([false, true])
  expect((await ai.calls()).map(call => call.matched?.id)).toEqual(["answer", "continued"])
})

it("does not continue when Stop fails", async () => {
  plugin = await hookedPlugin({ Stop: fail })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(await ai.calls()).toHaveLength(1)
})

it.each([false, true])("limits consecutive continuations and preserves usage with final channel selection %s", async (finalChannel) => {
  plugin = await hookedPlugin({ Stop: `print({ decision: "continue", reason: "Check the units." })` })
  const { agent, finished } = hookedAgent(plugin.root, {}, undefined, finalChannel)
  const [error, result] = await runAgent(agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("It is 20 C.")
  expect(await ai.calls()).toHaveLength(5)
  expect(result?.usageRecord?.calls).toHaveLength(5)
  expect(finished.mock.calls[0]?.[0]?.calls).toHaveLength(5)
  expect(await plugin.inputs("Stop")).toHaveLength(5)
})

it("keeps the original and reminder continuations through channel selection", async () => {
  plugin = await hookedPlugin({ Stop: `if (!input.continuation_active) print({ decision: "continue", reason: "Check the units." })` })
  const { agent, finished } = hookedAgent(plugin.root, {}, undefined, true, true)
  const [error, result] = await runAgent(agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(await ai.calls()).toHaveLength(4)
  expect(result?.usageRecord?.calls).toHaveLength(4)
  expect(finished.mock.calls[0]?.[0]?.calls).toHaveLength(4)
})
