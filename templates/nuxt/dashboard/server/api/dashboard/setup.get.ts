import { useObservability } from "@vite-hub/agent/observability"
import { defineEventHandler } from "vite-hub/server"
import { inspectServerEnv } from "vite-hub/env"
import { listWebhookDeliveries } from "vite-hub/webhooks/runtime"

export default defineEventHandler(async (event) => {
  const { entries } = await inspectServerEnv(event)
  const keys = entries.flatMap(({ names, description, required, secret, status }) =>
    names?.length ? [{ name: names.at(-1)!, description, required, secret, status }] : [])
  const [error, deliveries] = await listWebhookDeliveries({ webhook: "feedback", limit: 5 })
  if (error) throw error
  const { configured, accepted, failed } = useObservability().status()
  return {
    keys,
    observability: { configured, accepted, failed },
    deliveries: deliveries.map(({ id, event, state, attempts, lastStatus, createdAt }) => ({ id, event, state, attempts, lastStatus, createdAt })),
  }
})
