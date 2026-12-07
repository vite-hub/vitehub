import { defineEventHandler } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"
import type { AssistantAnswer } from "../../../../shared/assistant"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, answer] = await kv.get<AssistantAnswer>(`assistant:${user.id}`)
  if (error) throw error
  return answer
})
