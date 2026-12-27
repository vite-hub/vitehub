import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { github } from "@vite-hub/channels/adapters"
import { defineAgent } from "../src/index.ts"
import { createChannelWebhookRouteHandler } from "../src/server/internal.ts"
import { tempLibsqlState } from "./support/libsql-state-g.ts"

afterEach(async () => {
  vi.useRealTimers()
})

async function setup(debounce: unknown) {
  const state = await tempLibsqlState("vitehub-webhook-debounce-")
  const runIds: Array<string | undefined> = []
  const run = vi.fn((context: { run?: { runId?: string } }) => {
    runIds.push(context.run?.runId)
    return "ok"
  })
  const agent = defineAgent({
    channels: {
      github: github({
        triggers: {
          webhook: {
            invoke: (_context, input) => {
              const deliveryId = (input as { github: { deliveryId: string } }).github.deliveryId
              return {
                input: { prompt: "check" },
                run: { runId: deliveryId },
                webhook: { concurrencyLimit: 1, debounce: debounce as never, deliveryId },
              }
            },
          },
        },
        webhooks: { secret: false },
      }),
    },
    driver: { run },
  })
  const handler = createChannelWebhookRouteHandler(agent as never)
  const stop = handler.resume({ agentName: "review", webhookState: state })
  onTestFinished(() => stop())
  const send = (deliveryId: string) => handler(new Request("https://example.com/api/github/webhook", {
    body: "{}",
    headers: { "content-type": "application/json", "x-github-delivery": deliveryId, "x-github-event": "pull_request" },
    method: "POST",
  }), "github", { agentName: "review", webhookState: state })
  return { run, runIds, send, state }
}

describe("webhook debounce", () => {
  it("waits delayMs before a queued delivery runs", async () => {
    vi.useFakeTimers()
    const { run, runIds, send } = await setup({ delayMs: 5_000, key: "pr-1" })

    await expect(send("delivery-1")).resolves.toMatchObject({ status: 200 })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(run).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(3_000)
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    expect(runIds).toEqual(["delivery-1"])
  })

  it("runs only the latest delivery with the same key", async () => {
    vi.useFakeTimers()
    const { run, runIds, send, state } = await setup({ delayMs: 5_000, key: "pr-1" })

    await send("delivery-1")
    await vi.advanceTimersByTimeAsync(3_000)
    await send("delivery-2")
    const scope = (await state.webhookDeliveryScopes())[0] ?? ""
    expect((await state.webhookDeliveries(scope)).map(delivery => delivery.deliveryId)).toEqual(["delivery-2"])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(run).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(3_000)
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    expect(runIds).toEqual(["delivery-2"])
    expect(await state.webhookDeliveries((await state.webhookDeliveryScopes())[0] ?? "")).toEqual([])
  })

  it.each([
    { delayMs: -1, key: "pr-1" },
    { delayMs: 1.5, key: "pr-1" },
    { delayMs: 10, key: " " },
  ])("rejects the debounce option %j", async (debounce) => {
    const { run, send } = await setup(debounce)
    await expect(send("delivery-invalid")).rejects.toThrow("debounce needs a non-empty key and a non-negative integer delayMs")
    expect(run).not.toHaveBeenCalled()
  })
})
