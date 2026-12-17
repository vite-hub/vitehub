import { defineEventHandler, readValidatedBody } from "h3"
import * as v from "valibot"
import { kv } from "@vite-hub/kv"
import { useQueue } from "@vite-hub/queue"
import { useWorkflow } from "@vite-hub/workflow"

const schema = v.object({
  driver: v.picklist(["cloudflare", "openworkflow", "vercel", "netlify"]),
  marker: v.pipe(v.string(), v.uuid()),
  id: v.optional(v.string()),
})

export default defineEventHandler(async (event) => {
  if (process.env.VITEHUB_AGENT_RETRY_TEST !== "1") throw new Error("Agent retry tests are disabled.")
  const { driver, marker, id } = await readValidatedBody(event, schema)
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
  const workflow = useWorkflow("agent-retry")
  const [error, run] = id ? await workflow.get(id) : await workflow.start({ marker })
  if (error) throw error
  return { driver: run.driver, id: run.id, status: run.status, result: run.result }
})
