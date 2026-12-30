import { expect, it, onTestFinished, vi } from "vitest"
import { resolveChatState } from "../src/server/chat-state.ts"
import { createRuntimeContext } from "../src/server/route-runtime.ts"

it("expires in-memory deliveries before trimming, even when later entries expire first", async () => {
  const context = createRuntimeContext(new Request("https://example.org/hook"), undefined)
  const { state } = await resolveChatState(undefined, context, { provider: "github" }, { agentName: "list-expiry" })
  await state.connect()
  const clock = vi.spyOn(Date, "now").mockReturnValue(100)
  onTestFinished(() => clock.mockRestore())
  const key = "deliveries:index"
  await state.appendToList(key, "first", { ttlMs: 40 })
  await state.appendToList(key, "second", { ttlMs: 10 })
  await state.appendToList(key, "third")
  clock.mockReturnValue(110)
  await state.appendToList(key, "fourth", { maxLength: 3 })
  expect(await state.getList(key)).toEqual(["first", "third", "fourth"])
  clock.mockReturnValue(140)
  expect(await state.getList(key)).toEqual(["third", "fourth"])
  await state.appendToList(key, "fifth", { maxLength: 2, ttlMs: 10 })
  expect(await state.getList(key)).toEqual(["fourth", "fifth"])
  await state.delete(key)
  expect(await state.getList(key)).toEqual([])
})
