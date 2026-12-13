import { and, desc, eq, like, or } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { defineMcpTool } from "vite-hub/mcp"
import { z } from "zod"
import { statuses, topics } from "../../../shared/feedback"
import { feedback } from "../../databases/default"

export default defineMcpTool({
  title: "Search feedback",
  description: "Find feedback messages. All filters are optional. Returns the newest 20 matches.",
  input: z.object({
    text: z.string().optional().describe("Words in the message, the name, or the email."),
    status: z.enum(statuses).optional(),
    topic: z.enum(topics).optional(),
  }),
  annotations: { title: "Search feedback", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler({ text, status, topic }) {
    const { db } = useDatabase()
    const words = text ? `%${text}%` : undefined
    return await db.select().from(feedback).where(and(
      status ? eq(feedback.status, status) : undefined,
      topic ? eq(feedback.topic, topic) : undefined,
      words ? or(like(feedback.message, words), like(feedback.name, words), like(feedback.email, words)) : undefined,
    )).orderBy(desc(feedback.createdAt)).limit(20)
  },
})
