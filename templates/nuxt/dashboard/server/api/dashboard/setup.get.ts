import { defineEventHandler } from "h3"
import { useObservability } from "vite-hub/agent/observability"
import { describeServerEnv, inspectServerEnv } from "vite-hub/env"
import { listWebhookDeliveries } from "vite-hub/webhooks/runtime"

export default defineEventHandler(async (event) => {
  const inspection = await inspectServerEnv(event)
  const keys = describeServerEnv().entries.flatMap(entry => entry.names?.length
    ? [{
        name: entry.names.at(-1)!,
        description: entry.description,
        required: entry.required,
        secret: entry.secret,
        status: inspection.entries.find(inspected => inspected.path === entry.path)?.status ?? "missing",
      }]
    : [])
  const [error, deliveries] = await listWebhookDeliveries({ webhook: "feedback", limit: 5 })
  if (error) throw error
  const { configured, accepted, failed } = useObservability().status()
  return {
    keys,
    observability: { configured, accepted, failed },
    deliveries: deliveries.map(({ id, event, state, attempts, lastStatus, createdAt }) => ({ id, event, state, attempts, lastStatus, createdAt })),
  }
})
