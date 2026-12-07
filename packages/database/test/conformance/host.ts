import { defineRelations } from "drizzle-orm"
import { integer as pgInteger, pgTable, text as pgText } from "drizzle-orm/pg-core"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

import type { DatabaseCapabilities } from "../../src/runtime/capabilities.ts"
import type { RuntimeDrizzleDatabase, RuntimePostgresDatabase } from "../../src/types.ts"

export const sqliteSchema = { notes: sqliteTable("vitehub_conformance_notes", { id: integer("id").primaryKey(), title: text("title").notNull() }) }
export const postgresSchema = { notes: pgTable("vitehub_conformance_notes", { id: pgInteger("id").primaryKey(), title: pgText("title").notNull() }) }
export const sqliteRelations = defineRelations(sqliteSchema)
export const postgresRelations = defineRelations(postgresSchema)

export type SqliteConformanceDatabase = RuntimeDrizzleDatabase<typeof sqliteSchema, typeof sqliteRelations>
export type PostgresConformanceDatabase = RuntimePostgresDatabase<typeof postgresSchema, typeof postgresRelations>

interface BaseHost {
  name: string
  capabilities: DatabaseCapabilities
  setup: () => Promise<void>
  teardown: () => Promise<void>
}

export type DatabaseConformanceHost =
  | BaseHost & { dialect: "sqlite", db: SqliteConformanceDatabase }
  | BaseHost & { dialect: "postgresql", db: PostgresConformanceDatabase }
