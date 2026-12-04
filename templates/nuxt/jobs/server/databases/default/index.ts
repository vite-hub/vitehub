import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { defineDatabase } from "vite-hub/database"
import { env } from "vite-hub/env"

import { stepNames, type Check, type Digest, type RunStep, type SandboxResult } from "../../../shared/jobs"

export const repositories = sqliteTable("repositories", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  branch: text("branch").notNull().default(""),
  addedAt: text("added_at").notNull(),
}, table => [uniqueIndex("repositories_source_branch_idx").on(table.source, table.branch)])

export const batches = sqliteTable("batches", {
  id: text("id").primaryKey(),
  total: integer("total").notNull(),
})

export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  repositoryId: text("repository_id").notNull(),
  source: text("source").notNull(),
  branch: text("branch").notNull().default(""),
  trigger: text("trigger", { enum: ["schedule", "manual"] }).notNull(),
  batch: text("batch"),
  status: text("status", { enum: ["queued", "running", "passed", "failed"] }).notNull(),
  createdAt: text("created_at").notNull(),
  finishedAt: text("finished_at"),
  commit: text("commit"),
  steps: text("steps", { mode: "json" }).$type<RunStep[]>().notNull(),
  checks: text("checks", { mode: "json" }).$type<Check[]>().notNull(),
  sandbox: text("sandbox", { mode: "json" }).$type<SandboxResult>(),
  forge: text("forge", { mode: "json" }).$type<{ status: "posted" | "skipped", detail: string }>(),
  report: text("report"),
}, table => [
  uniqueIndex("runs_batch_repository_idx").on(table.batch, table.repositoryId),
  index("runs_repository_idx").on(table.repositoryId, table.createdAt),
])

export const runLogs = sqliteTable("run_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull(),
  step: text("step", { enum: stepNames }).notNull(),
  text: text("text").notNull(),
  at: text("at").notNull(),
}, table => [index("run_logs_run_idx").on(table.runId, table.id)])

export const digests = sqliteTable("digests", {
  batch: text("batch").primaryKey(),
  claimedAt: integer("claimed_at").notNull(),
  createdAt: text("created_at"),
  subject: text("subject"),
  text: text("text"),
  to: text("to"),
  delivery: text("delivery", { mode: "json" }).$type<Digest["delivery"]>(),
})

export default defineDatabase({
  cloudflare: { databaseName: "jobs" },
  connection: {
    url: env({ default: "file:.vitehub/data/database/sqlite.db", description: "A libSQL or Turso database URL. Without it, Node keeps a SQLite file in .vitehub/data, and Cloudflare uses D1.", source: env.source("TURSO_DATABASE_URL") }),
    authToken: env({ optional: true, secret: true, description: "The Turso token for TURSO_DATABASE_URL.", source: env.source("TURSO_AUTH_TOKEN") }),
  },
  schema: { repositories, batches, runs, runLogs, digests },
})
