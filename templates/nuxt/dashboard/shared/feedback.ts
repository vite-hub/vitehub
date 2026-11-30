import { z } from "zod"

export const topics = ["bug", "idea", "question", "praise"] as const
export const statuses = ["open", "planned", "done"] as const

export const FeedbackSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(120),
  email: z.string().trim().pipe(z.email("Enter a valid email.")),
  topic: z.enum(topics).default("question"),
  message: z.string().trim().min(10, "Tell us a little more.").max(5000),
})
