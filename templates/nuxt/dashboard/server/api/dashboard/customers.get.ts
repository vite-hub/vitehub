import { count, desc, eq, max } from "drizzle-orm"
import { defineEventHandler } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"
import { customers, feedback } from "../../databases/default"

export default defineEventHandler(async () => {
  const { db } = useDatabase()
  return await db.select({
    id: customers.id,
    name: customers.name,
    email: customers.email,
    company: customers.company,
    feedback: count(feedback.id),
    lastAt: max(feedback.createdAt),
  }).from(customers).leftJoin(feedback, eq(feedback.customerId, customers.id)).groupBy(customers.id).orderBy(desc(max(feedback.createdAt))).limit(200)
})
