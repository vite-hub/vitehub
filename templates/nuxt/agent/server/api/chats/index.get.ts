import { defineEventHandler } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"

import { ChatSchema, type ChatSummary } from "../../../shared/chat"

export default defineEventHandler(async (event): Promise<ChatSummary[]> => {
  const { user: { id: user } } = await requireAuth(event)
  const [listError, page] = await kv.list({ prefix: `chats:${user}:` })
  if (listError) throw listError
  const [error, chats] = await kv.getMany(page.items.map(item => item.key), { schema: ChatSchema })
  if (error) throw error
  return chats
    .filter(chat => chat !== null)
    .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
})
