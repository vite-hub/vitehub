import { useObservability } from "@vite-hub/agent/observability"
import { eq } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { invalidateTag } from "vite-hub/cache"
import { sendWebhook } from "vite-hub/webhooks"
import { defineForm } from "vite-hub/forms"
import { FeedbackSchema } from "../../shared/feedback"
import { customers, feedback } from "../databases/default"

export default defineForm({
  schema: FeedbackSchema,
  async onSubmit({ id, data, createdAt }) {
    const { db } = useDatabase()
    await db.insert(customers).values({ id: crypto.randomUUID(), email: data.email, name: data.name, createdAt }).onConflictDoNothing()
    const [customer] = await db.select({ id: customers.id }).from(customers).where(eq(customers.email, data.email))
    await db.insert(feedback)
      .values({ id, customerId: customer!.id, name: data.name, email: data.email, message: data.message, topic: data.topic, createdAt })
      .onConflictDoNothing()
    await invalidateTag("feedback")
    useObservability().event("feedback.created", { topic: data.topic })
    const [error] = await sendWebhook("feedback", { id, topic: data.topic, email: data.email, message: data.message }, { event: "feedback.created", key: id })
    if (error) console.warn(error.message)
  },
})
