import { defineHandler, getQuery } from "h3"
import { useWorkflow } from "vite-hub/workflow"

export default defineHandler(async (event) => {
  const [error, run] = await useWorkflow("echo").get(String(getQuery(event).id))
  if (error) throw error
  return { result: run.result ?? null, status: run.status }
})
