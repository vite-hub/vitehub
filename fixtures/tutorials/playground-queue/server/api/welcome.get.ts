import { defineEventHandler, getQuery } from "nitro/h3"
import { useQueue } from "vite-hub/queue"

export default defineEventHandler(async (event) => {
  const { email = "ada@example.com" } = getQuery<{ email?: string }>(event)

  const [error, result] = await useQueue("welcome-email").send({ email })
  if (error) throw error
  return { email, status: result.status }
})
