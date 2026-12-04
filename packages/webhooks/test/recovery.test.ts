import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { expect, it, vi } from "vitest"

import { createDrizzleWebhookStore, webhooksTables } from "../src/database.ts"
import { defineWebhook } from "../src/index.ts"
import { deliverWebhookWake, installWebhooks } from "../src/runtime.ts"

it("reschedules an early recovery wake until the interrupted claim expires", async () => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  const store = createDrizzleWebhookStore(drizzle({ client }))
  const wake = vi.fn().mockResolvedValue([undefined, undefined])
  const request = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
  vi.stubGlobal("fetch", request)
  vi.stubEnv("WEBHOOK_RECOVERY_URL", "https://example.com/webhook")
  vi.stubEnv("WEBHOOK_RECOVERY_SECRET", "recovery-secret")
  installWebhooks({
    webhooks: { recovery: defineWebhook({ url: "WEBHOOK_RECOVERY_URL", secret: "WEBHOOK_RECOVERY_SECRET" }) },
    store,
    wake,
  })
  const now = Date.now()
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 1_000)
  try {
    const recorded = await store.record({
      id: "whd_recovery", webhook: "recovery", key: null, event: "recovery", body: JSON.stringify({ recovered: true }), dueAt: now, now,
    })
    await store.claim(recorded.id, recorded.revision, now, now - 70_000)
    await deliverWebhookWake(recorded)
    expect(wake).toHaveBeenCalledExactlyOnceWith(
      { id: recorded.id, revision: recorded.revision }, { delay: "70s" },
    )
    expect(await store.get(recorded.id)).toMatchObject({ state: "sending", attempts: 1 })
    expect(request).not.toHaveBeenCalled()
    wake.mockResolvedValueOnce([new Error("queue unavailable"), undefined])
    await expect(deliverWebhookWake(recorded)).rejects.toMatchObject({ code: "WEBHOOKS_WAKE_FAILED" })
    clock.mockReturnValue(now + 71_000)
    await deliverWebhookWake(recorded)
    expect(await store.get(recorded.id)).toMatchObject({ state: "sent", attempts: 2 })
    expect(request).toHaveBeenCalledOnce()
  }
  finally {
    clock.mockRestore()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    client.close()
  }
})

it("keeps a stale claim from marking a newer revision sent", async () => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  const store = createDrizzleWebhookStore(drizzle({ client }))
  const now = Date.UTC(2026, 11, 1)
  const send = (body: string, at: number) => store.record({ id: `whd_${body}`, webhook: "digest", key: "a", event: "digest", body: JSON.stringify(body), dueAt: at, now: at })
  try {
    const first = await send("old", now)
    const stale = await store.claim(first.id, first.revision, now, 0)
    const takeOver = await store.claim(first.id, first.revision, now + 71_000, now + 1_000)
    await store.failed(takeOver!, { status: 500, error: "HTTP 500" }, now + 72_000, false)
    const second = await send("new", now + 73_000)
    const current = await store.claim(second.id, second.revision, now + 74_000, 0)
    expect(current).toMatchObject({ revision: 2, attempts: stale!.attempts })

    await store.sent(stale!, { status: 200, error: null }, now + 75_000)
    expect(await store.get(first.id)).toMatchObject({ state: "sending", revision: 2, body: "new" })
  }
  finally {
    client.close()
  }
})

it.fails("leaves a wake or a final state after the Queue gives up on a delivery whose server stopped on each run (#6272)", async () => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  const store = createDrizzleWebhookStore(drizzle({ client }))
  const wake = vi.fn().mockResolvedValue([undefined, undefined])
  const request = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal("fetch", request)
  vi.stubEnv("WEBHOOK_RECOVERY_URL", "https://example.com/webhook")
  vi.stubEnv("WEBHOOK_RECOVERY_SECRET", "recovery-secret")
  installWebhooks({
    webhooks: { recovery: defineWebhook({ url: "WEBHOOK_RECOVERY_URL", secret: "WEBHOOK_RECOVERY_SECRET" }) },
    store,
    wake,
  })
  const now = Date.UTC(2026, 11, 1)
  const clock = vi.spyOn(Date, "now").mockReturnValue(now)
  try {
    const recorded = await store.record({ id: "whd_stopped", webhook: "recovery", key: null, event: "recovery", body: "{}", dueAt: now, now })
    for (let run = 0; run < 4; run++) {
      clock.mockReturnValue(now + run * 71_000)
      void deliverWebhookWake(recorded)
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(run + 1))
    }
    expect(await store.get(recorded.id)).toMatchObject({ state: "sending", attempts: 4 })
    expect(wake).toHaveBeenCalled()
  }
  finally {
    clock.mockRestore()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    client.close()
  }
})
