import { defineEventHandler } from "h3"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"

export interface AssistantAnswer {
  prompt: string
  text: string
  at: number
}

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, answer] = await kv.get<AssistantAnswer>(`assistant:${user.id}`)
  if (error) throw error
  return answer
})
