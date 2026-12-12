import type { ConsoleEventDelivery } from "../../packages/vite-hub/src/database/console/operations.ts"
import type { ConsoleRpcResult } from "../../packages/vite-hub/src/console/runtime/rpc.ts"

const deliveries: ConsoleEventDelivery[] = [
  { id: "delivery_3", event: "evt_405", listener: "notify-team", name: "forms.submit", state: "failed", failed: true, attempts: 10, createdAt: Date.now() - 3_600_000, nextAttemptAt: Date.now() - 5_000 },
  { id: "delivery_2", event: "evt_405", listener: "send-receipt", name: "forms.submit", state: "sent", failed: false, attempts: 1, createdAt: Date.now() - 3_600_000, sentAt: Date.now() - 3_599_000, nextAttemptAt: Date.now() - 3_600_000 },
  { id: "delivery_1", event: "evt_404", listener: "@webhooks", name: "comments.comment", state: "pending", failed: true, attempts: 2, createdAt: Date.now() - 3_900_000, nextAttemptAt: Date.now() + 60_000 },
]

export function eventsFixture(operation: string, input: Record<string, unknown>): ConsoleRpcResult | undefined {
  if (operation === "events.deliveries") {
    const matches = deliveries.filter(row => (!input.event || row.event === input.event) && (!input.listener || row.listener === input.listener) && (!input.state || row.state === input.state))
    return { ok: true, value: { deliveries: matches } }
  }
  if (operation !== "events.replay" && operation !== "events.retry") return
  const row = deliveries.find(item => item.id === input.id)
  if (!row || row.state === "pending" || (operation === "events.retry" && row.state !== "failed")) {
    return { ok: false, status: 404, code: "CONSOLE_REQUEST_INVALID", message: "No matching delivery." }
  }
  const done = { attempts: 1, failed: false, sentAt: Date.now(), state: "sent" } as const
  if (operation === "events.retry") {
    Object.assign(row, done)
    return { ok: true, value: { retried: true } }
  }
  const id = `delivery_${deliveries.length + 1}`
  deliveries.unshift({ ...row, ...done, id, createdAt: Date.now() })
  return { ok: true, value: { delivery: id } }
}
