import { expect, it, vi } from "vitest"

import { createTelegramChannelSyncProvider } from "../src/sync/telegram.ts"

it.each([null, {}, { url: false }])("rejects malformed Telegram webhook state: %j", async (result) => {
  const provider = createTelegramChannelSyncProvider({ botToken: "test-token", mode: "disabled" })
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ok: true, result: { url: "https://example.com/webhook" } }))
    .mockResolvedValueOnce(Response.json({ ok: true, result: true }))
    .mockResolvedValueOnce(Response.json({ ok: true, result }))
    .mockResolvedValueOnce(Response.json({ ok: true, result: { url: "" } }))

  const plan = await provider.plan({ fetch, force: false })
  expect(plan.action).toBe("delete")
  await expect(provider.apply(plan, fetch)).rejects.toMatchObject({ code: "CHANNEL_TELEGRAM_REQUEST_REJECTED" })
  await expect(provider.plan({ fetch, force: false })).resolves.toMatchObject({ action: "none", current: { url: "" } })
})
