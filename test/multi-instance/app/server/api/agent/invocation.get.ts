import { defineHandler, getQuery } from "h3"
import { getAgentInvocations } from "vite-hub/agent"

export default defineHandler(async (event) => {
  const record = await getAgentInvocations().get(String(getQuery(event).id))
  return record ? { agentName: record.agentName, id: record.id, status: record.status } : null
})
