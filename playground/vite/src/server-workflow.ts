import { H3, readValidatedBody } from "h3"
import * as v from "valibot"

import { useWorkflow } from "@vite-hub/workflow"
import { probeAgentRetryWorkflow, readAgentRetryRequest } from "../server/api/tests/agent-retry-workflow"

const app = new H3()
const workflowName = "welcome"
const workflowBody = v.optional(v.object({
  email: v.optional(v.string()),
  marker: v.optional(v.string()),
}), {})

async function readPayload(event: Parameters<typeof readValidatedBody>[0]) {
  const body = await readValidatedBody(event, workflowBody)
  const marker = typeof body?.marker === "string" ? body.marker : event.req.headers.get("x-vitehub-e2e-marker") || undefined
  return { email: body?.email || "ava@example.com", marker }
}

app.get("/", () => ({ ok: true, workflow: workflowName }))
app.get("/api/workflows/welcome", () => ({ ok: true, workflow: workflowName }))

app.post("/api/workflows/welcome", async (event) => {
  const [error, run] = await useWorkflow(workflowName).start(await readPayload(event))
  if (error) throw error
  return { ok: true, result: run }
})

app.post("/api/workflows/welcome-defer", async (event) => {
  useWorkflow(workflowName).defer(await readPayload(event))
  return { ok: true }
})

app.get("/api/workflows/welcome/:id", async (event) => {
  const id = event.context.params?.id
  if (!id) return { status: "unknown" }
  const [error, run] = await useWorkflow(workflowName).get(id)
  if (error) throw error
  return run
})

app.post("/api/tests/agent-retry", async (event) => {
  const { driver, marker, id } = await readAgentRetryRequest(event)
  if (driver === "vercel" || driver === "netlify") throw new Error("This build has no queue.")
  return await probeAgentRetryWorkflow({ id, marker })
})

export default app
