import * as v from "valibot"

export const topics = ["bug", "idea", "question", "praise"] as const
export const statuses = ["open", "planned", "done"] as const

export const FeedbackSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1, "Enter your name."), v.maxLength(120)),
  email: v.pipe(v.string(), v.trim(), v.email("Enter a valid email.")),
  topic: v.optional(v.picklist(topics), "question"),
  message: v.pipe(v.string(), v.trim(), v.minLength(10, "Tell us a little more."), v.maxLength(5000)),
})
