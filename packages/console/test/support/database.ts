import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { onTestFinished } from "vitest"

import type { Client, InArgs } from "@libsql/client"
import type { Logger } from "drizzle-orm/logger"

export const consoleMigrationsFolder = resolve(import.meta.dirname, "../../server/databases/default/migrations")
export const consoleTestSecret = "c".repeat(64)
export const consoleOrigin = "https://console.test"
export const consoleExampleOrigin = "https://console.example.com"
export const consoleProjectsTableSql = "CREATE TABLE `console_projects` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `url` text NOT NULL, `label` text, `key_sealed` text NOT NULL, `public_key` text NOT NULL, `created_by` text NOT NULL, `created_at` integer NOT NULL, `archived_at` integer, `archived_by` text, UNIQUE (`team_id`, `url`))"

export type ConsoleUserSeed = readonly [id: string, name: string, email?: string, emailVerified?: 0 | 1]
export type ConsoleTeamSeed = string | readonly [id: string, name?: string, slug?: string]
export type ConsoleMemberSeed = readonly [id: string, teamId: string, userId: string, role: string]
export type ConsoleSessionSeed = readonly [id: string, userId: string, teamId: string]

export interface ConsoleSeed {
  users?: readonly ConsoleUserSeed[]
  teams?: readonly ConsoleTeamSeed[]
  members?: readonly ConsoleMemberSeed[]
  sessions?: readonly ConsoleSessionSeed[]
  now?: number
}

export interface OpenConsoleDatabaseOptions {
  closeOnFinish?: boolean
  foreignKeys?: boolean
  logger?: Logger
  migrationsFolder?: string
  seed?: ConsoleSeed
}

export async function openConsoleDatabase(options: OpenConsoleDatabaseOptions = {}) {
  const client = createClient({ url: ":memory:" })
  if (options.closeOnFinish !== false) onTestFinished(() => { client.close() })
  if (options.foreignKeys !== false) await client.execute("PRAGMA foreign_keys = ON")
  await migrate(drizzle({ client }), { migrationsFolder: options.migrationsFolder ?? consoleMigrationsFolder })
  if (options.seed) await seedConsole(client, options.seed)
  const db = drizzle({ client, ...(options.logger ? { logger: options.logger } : {}) })
  const rows = async (sql: string, args?: InArgs) => (await client.execute(args ? { sql, args } : sql)).rows
  const count = async (table: string) => Number((await client.execute(`select count(*) as n from ${table}`)).rows[0]!.n)
  return { client, db, rows, count }
}

export async function openProjectsDatabase(extraSql: readonly string[] = []) {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => { client.close() })
  await client.execute(consoleProjectsTableSql)
  for (const statement of extraSql) await client.execute(statement)
  return { client, db: drizzle({ client }) }
}

export async function seedConsole(client: Client, seed: ConsoleSeed) {
  const now = seed.now ?? Date.now()
  for (const [id, name, email, emailVerified = 0] of seed.users ?? []) {
    await client.execute({
      sql: "insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
      args: [id, name, email ?? `${name.toLowerCase()}@example.com`, emailVerified, now, now],
    })
  }
  for (const team of seed.teams ?? []) {
    const [id, name, slug] = typeof team === "string" ? [team, team, team] : [team[0], team[1] ?? team[0], team[2] ?? team[0]]
    await client.execute({
      sql: "insert into organization (id, name, slug, created_at) values (?, ?, ?, ?)",
      args: [id, name, slug, now],
    })
  }
  for (const [id, teamId, userId, role] of seed.members ?? []) {
    await client.execute({
      sql: "insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)",
      args: [id, teamId, userId, role, now],
    })
  }
  for (const [id, userId, teamId] of seed.sessions ?? []) {
    await client.execute({
      sql: "insert into session (id, expires_at, token, updated_at, user_id, active_organization_id) values (?, ?, ?, ?, ?, ?)",
      args: [id, now + 1e6, id, now, userId, teamId],
    })
  }
}

export async function limitMember(client: Client, memberId: string, apps: Readonly<Record<string, readonly string[] | null>>) {
  await client.execute({ sql: "insert into console_member_apps (member_id) values (?)", args: [memberId] })
  for (const [id, sections] of Object.entries(apps)) {
    await client.execute({ sql: "insert into console_member_projects (member_id, project_id, sections) values (?, ?, ?)", args: [memberId, id, sections && JSON.stringify(sections)] })
  }
}

export async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(resolve(tmpdir(), prefix))
  onTestFinished(async () => { await rm(dir, { force: true, recursive: true }) })
  return dir
}

export async function copyMigrationsBefore(before: string, destination?: string): Promise<string> {
  const target = destination ?? await tempDir("console-migrations-")
  const cutoff = before.slice(0, 14)
  await cp(consoleMigrationsFolder, target, {
    filter: source => (/\/(\d{14})_/.exec(source.slice(consoleMigrationsFolder.length))?.[1] ?? "") < cutoff,
    recursive: true,
  })
  return target
}
