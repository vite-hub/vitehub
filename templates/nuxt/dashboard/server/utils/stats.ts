import { count, eq } from "drizzle-orm"
import { defineCachedFunction } from "vite-hub/cache"
import { useDatabase } from "vite-hub/database"
import { statuses, topics } from "../../shared/feedback"
import { customers, feedback } from "../databases/default"

export const feedbackStats = defineCachedFunction(async () => {
  const { db } = useDatabase()
  const [byStatus, byTopic, [people]] = await Promise.all([
    db.select({ key: feedback.status, total: count() }).from(feedback).groupBy(feedback.status),
    db.select({ key: feedback.topic, total: count() }).from(feedback).where(eq(feedback.status, "open")).groupBy(feedback.topic),
    db.select({ total: count() }).from(customers),
  ])
  return {
    status: Object.fromEntries(statuses.map(status => [status, byStatus.find(row => row.key === status)?.total ?? 0])),
    openByTopic: Object.fromEntries(topics.map(topic => [topic, byTopic.find(row => row.key === topic)?.total ?? 0])),
    customers: people?.total ?? 0,
    at: Date.now(),
  }
}, { name: "feedback-stats", maxAge: 60, tags: ["feedback"] })
