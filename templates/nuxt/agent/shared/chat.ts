import type { UIMessage } from "ai"

import type { ModelId } from "./models"

export interface Chat {
  id: string
  title: string
  model: ModelId
  messages: UIMessage[]
  updatedAt: string
}

export type ChatSummary = Pick<Chat, "id" | "title" | "updatedAt">
