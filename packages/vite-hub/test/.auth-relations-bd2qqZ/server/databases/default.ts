import { defineRelationsPart } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { defineDatabase } from "vite-hub/database"

const { user } = authSqliteSchema
export const order = sqliteTable("order", {
  id: integer("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
})

export default defineDatabase({
  schema: { order },
  relations: defineRelationsPart({ order, user }, r => ({
    order: { user: r.one.user({ from: r.order.userId, to: r.user.id }) },
    user: { orders: r.many.order() },
  })),
})
