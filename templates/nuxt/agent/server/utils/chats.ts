import { HTTPError } from "vite-hub/server"
import { kv } from "vite-hub/kv"
import { z } from "zod"

import type { Chat } from "../../shared/chat"

export function chatKey(user: string, id: string) {
  if (!z.uuid().safeParse(id).success) throw new HTTPError({ status: 400, message: "A chat id is a UUID." })
  return `chats:${user}:${id}`
}

export async function readChat(user: string, id: string): Promise<Chat | null> {
  const [error, chat] = await kv.get<Chat>(chatKey(user, id))
  if (error) throw error
  return chat
}
