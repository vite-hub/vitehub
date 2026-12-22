import { readValidatedBody } from "h3"
import type { H3Event } from "h3"
import * as v from "valibot"
import { useWorkflow } from "@vite-hub/workflow"

const schema = v.object({
  driver: v.picklist(["cloudflare", "openworkflow", "vercel", "netlify"]),
  marker: v.pipe(v.string(), v.uuid()),
  id: v.optional(v.string()),
})

export async function readAgentRetryRequest(event: H3Event) {
  if (process.env.VITEHUB_AGENT_RETRY_TEST !== "1") throw new Error("Agent retry tests are disabled.")
  return await readValidatedBody(event, schema)
}

export async function probeAgentRetryWorkflow({ id, marker }: { id?: string, marker: string }) {
  const workflow = useWorkflow("agent-retry")
  const [error, run] = id ? await workflow.get(id) : await workflow.start({ marker })
  if (error) throw error
  return { driver: run.driver, id: run.id, status: run.status, result: run.result }
}
