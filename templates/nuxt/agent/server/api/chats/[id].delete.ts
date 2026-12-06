import { defineEventHandler, getRouterParam } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"

import { chatKey } from "../../utils/chats"

export default defineEventHandler(async (event) => {
  const [error] = await kv.delete(chatKey((await requireAuth(event)).user.id, getRouterParam(event, "id")!))
  if (error) throw error
  return new Response(null, { status: 204 })
})
