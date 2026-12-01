import { createUIMessageStream, createUIMessageStreamResponse } from "ai"
import type { UIMessage, UIMessageChunk } from "ai"
import { defineEventHandler, getRouterParam, HTTPError, readValidatedBody } from "h3"
import { streamAgentTrigger } from "vite-hub/agent"
import { requireAuth } from "vite-hub/auth/server"
import { blob } from "vite-hub/blob"
import { kv } from "vite-hub/kv"
import { requireRateLimit } from "vite-hub/rate-limit"
import { getRuntimeContext } from "vite-hub/runtime"
import { z } from "zod"

import { models } from "../../../shared/models"
import assistant from "../../agents/assistant"
import { chatKey, readChat } from "../../utils/chats"

const bodySchema = z.object({
  model: z.enum(models.map(model => model.id)),
  message: z.object({
    id: z.string().min(1).max(100),
    role: z.literal("user"),
    parts: z.array(z.union([
      z.object({ type: z.literal("text"), text: z.string().min(1).max(8000) }),
      z.object({ type: z.literal("file"), url: z.string().startsWith("/api/attachments/"), mediaType: z.string(), filename: z.string().optional() }),
    ])).min(1).max(5),
  }),
})

export default defineEventHandler(async (event) => {
  const { user: { id: user } } = await requireAuth(event)
  await requireRateLimit(event, "chat", { key: user, limit: 20, window: "1m" })
  const id = getRouterParam(event, "id")!
  const saved = await readChat(user, id)
  const { model, message } = await readValidatedBody(event, bodySchema.parse)

  const messages: UIMessage[] = [...saved?.messages ?? [], message]
  const firstText = messages[0]!.parts.find(part => part.type === "text")?.text

  const reply = await streamAgentTrigger(assistant, getRuntimeContext(event), "chat.message", {
    context: { model },
    messages: messages.map(item => ({
      ...item,
      parts: item.parts.map((part) => {
        if (part.type !== "file") return part
        const pathname = part.url.slice("/api/attachments/".length)
        if (!pathname.startsWith(`${user}/`)) throw new HTTPError({ status: 403, message: "This attachment belongs to another user." })
        return {
          ...part,
          fetchData: async () => {
            const [error, file] = await blob.get(pathname)
            if (error) throw error
            if (!file) throw new HTTPError({ status: 404, message: `Attachment ${part.filename ?? pathname} is gone.` })
            return file
          },
        }
      }),
    })),
  }, { output: "ui-message-stream" })
  if (!(reply instanceof ReadableStream)) throw new HTTPError({ status: 500, message: "The assistant did not stream a reply." })

  const stream = createUIMessageStream({
    originalMessages: messages,
    execute: ({ writer }) => writer.merge(reply as ReadableStream<UIMessageChunk>),
    onFinish: async ({ messages }) => {
      const [error] = await kv.set(chatKey(user, id), {
        id,
        title: firstText?.slice(0, 80) || "Attachment",
        model,
        messages,
        updatedAt: new Date().toISOString(),
      })
      if (error) throw error
    },
  })
  return createUIMessageStreamResponse({ stream, headers: { "cache-control": "no-store", "x-accel-buffering": "no" } })
})
