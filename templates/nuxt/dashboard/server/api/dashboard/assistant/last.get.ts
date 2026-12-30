import { defineEventHandler } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"
import { AssistantAnswerSchema } from "../../../../shared/assistant"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, answer] = await kv.get(`assistant:${user.id}`, { schema: AssistantAnswerSchema })
  if (error) throw error
  return answer
})
