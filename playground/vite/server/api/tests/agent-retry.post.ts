import { defineEventHandler } from "h3"
import { kv } from "@vite-hub/kv"
import { useQueue } from "@vite-hub/queue"
import { probeAgentRetryWorkflow, readAgentRetryRequest } from "./agent-retry-workflow"

export default defineEventHandler(async (event) => {
  const { driver, marker, id } = await readAgentRetryRequest(event)
  if (driver === "vercel" || driver === "netlify") {
    const queue = useQueue("agent-retry")
    if (queue.driver !== driver) throw new Error("Unexpected queue driver.")
    if (!id) {
      const [error] = await queue.send({ marker })
      if (error) throw error
      return { driver, id: marker }
    }
    const deliveries = await Promise.all([1, 2].map(async (attempt) => {
      const [error, value] = await kv.get(`agent-retry:${marker}:${attempt}`)
      if (error) throw error
      return value
    }))
    return { driver, deliveries }
  }
  return await probeAgentRetryWorkflow({ id, marker })
})
