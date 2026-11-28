import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { defineDatabase } from "vite-hub/database"

export const customers = sqliteTable("customers", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  company: text("company").notNull().default(""),
  createdAt: integer("created_at").notNull(),
})

export const feedback = sqliteTable("feedback", {
  id: text("id").primaryKey(),
  customerId: text("customer_id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  message: text("message").notNull(),
  topic: text("topic", { enum: ["bug", "idea", "question", "praise"] }).notNull().default("question"),
  status: text("status", { enum: ["open", "planned", "done"] }).notNull().default("open"),
  assigneeId: text("assignee_id"),
  createdAt: integer("created_at").notNull(),
}, table => [index("feedback_customer_idx").on(table.customerId), index("feedback_created_idx").on(table.createdAt)])

export default defineDatabase({ cloudflare: { databaseName: "dashboard" }, schema: { customers, feedback } })
