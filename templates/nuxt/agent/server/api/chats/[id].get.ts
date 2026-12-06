import { defineEventHandler, getRouterParam, HTTPError } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"

import { readChat } from "../../utils/chats"

export default defineEventHandler(async (event) => {
  const chat = await readChat((await requireAuth(event)).user.id, getRouterParam(event, "id")!)
  if (!chat) throw new HTTPError({ status: 404, message: "Chat not found." })
  return chat
})
