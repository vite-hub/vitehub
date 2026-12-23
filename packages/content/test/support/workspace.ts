import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { onTestFinished } from "vitest"

import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { createBlobStorage } from "../../../blob/src/storage.ts"
import { createDriver } from "../../../blob/src/drivers/fs.ts"
import { defineContent } from "../../src/index.ts"
import { historyWorkspace } from "../history-workspace.ts"
import { tempDir } from "./temp.ts"

const historyMigration = await readFile(new URL("../../../workspace/test/fixtures/history.sql", import.meta.url), "utf8")
const sessionsMigration = await readFile(new URL("../fixtures/sessions.sql", import.meta.url), "utf8")

let workspaceCounter = 0

export const createContent: typeof defineContent = ((options: Parameters<typeof defineContent>[0] = {}) => {
  const content = defineContent({ logger: false, ...options })
  onTestFinished(() => content.dispose())
  return content
}) as typeof defineContent

export async function createHistoryWorkspace(options?: Parameters<typeof historyWorkspace>[1]): Promise<string> {
  const cleanup: Array<() => Promise<void> | void> = []
  onTestFinished(async () => {
    for (const dispose of cleanup.splice(0).reverse()) await dispose()
  })
  return await historyWorkspace(cleanup, options)
}

export async function createSqliteDatabase(prefix: string, options: { history?: boolean, sessions?: boolean } = {}): Promise<ReturnType<typeof drizzle>> {
  const root = await tempDir(prefix)
  const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
  onTestFinished(() => client.close())
  const database = drizzle({ client })
  const scripts = [
    ...(options.history ? [historyMigration] : []),
    ...(options.sessions ? [sessionsMigration] : []),
  ]
  for (const script of scripts) {
    for (const statement of script.split(";").filter(part => part.trim())) {
      await database.run(sql.raw(statement))
    }
  }
  return database
}

export async function createBlobDatabaseWorkspace(
  prefix: string,
  database: Parameters<typeof createBlobDatabaseWorkspaceStore>[0]["database"],
  namePrefix = "site",
): Promise<string> {
  const root = await tempDir(prefix)
  const workspace = `${namePrefix}-${process.pid}-${++workspaceCounter}`
  const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
  registerWorkspace(workspace, { store: createBlobDatabaseWorkspaceStore({ blob, database, workspace }) })
  return workspace
}

export interface GitHubWorkspaceOptions {
  branch?: string
  database?: ReturnType<typeof drizzle>
  draftBranch?: string
  namePrefix?: string
  repo?: string
  root?: string
  token?: string | undefined
}

export function registerGitHubWorkspace(options: GitHubWorkspaceOptions = {}): string {
  const workspace = `${options.namePrefix ?? "github"}-${process.pid}-${++workspaceCounter}`
  registerWorkspace(workspace, {
    store: {
      driver: "github",
      repo: options.repo ?? "onmax/repo",
      ...("token" in options ? (options.token === undefined ? {} : { token: options.token }) : { token: "token" }),
      branch: options.branch ?? "main",
      root: options.root ?? "",
      refs: { published: options.branch ?? "main", draft: options.draftBranch ?? "vitehub/content" },
      ...(options.database ? { database: options.database } : {}),
    },
    rules: { "**": { write: false } },
  })
  return workspace
}
