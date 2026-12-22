import { z } from "zod"

export const AssistantAnswerSchema = z.object({
  prompt: z.string(),
  text: z.string(),
  at: z.number(),
})

export type AssistantAnswer = z.output<typeof AssistantAnswerSchema>
