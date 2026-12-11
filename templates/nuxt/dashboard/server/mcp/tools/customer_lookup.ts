import { desc, eq } from "drizzle-orm"
import { HTTPError } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"
import { defineMcpTool } from "vite-hub/mcp"
import { z } from "zod"
import { customers, feedback } from "../../databases/default"

export default defineMcpTool({
  title: "Look up customer",
  description: "Read one customer by email, with all the feedback that they sent.",
  input: z.object({ email: z.email() }),
  annotations: { title: "Look up customer", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler({ email }) {
    const { db } = useDatabase()
    const [customer] = await db.select().from(customers).where(eq(customers.email, email))
    if (!customer) throw new HTTPError({ status: 404, message: `No customer has the email ${email}.` })
    const messages = await db.select().from(feedback).where(eq(feedback.customerId, customer.id)).orderBy(desc(feedback.createdAt))
    return { ...customer, feedback: messages }
  },
})
