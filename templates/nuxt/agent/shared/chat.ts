import type { UIMessage } from "ai"
import { z } from "zod"

export const ChatSchema = z.object({
  id: z.string(),
  title: z.string(),
  model: z.string(),
  messages: z.array(z.custom<UIMessage>()),
  updatedAt: z.string(),
})

export type Chat = z.output<typeof ChatSchema>

export type ChatSummary = Pick<Chat, "id" | "title" | "updatedAt">
