import { DatabaseSync } from "node:sqlite"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzleNodeSqlite } from "drizzle-orm/node-sqlite"

import { defineComments } from "../src/index.ts"
import { installComments } from "../src/install.ts"
import { commentsTables } from "../src/tables.ts"
import { failureStatus } from "@vite-hub/internal/operations"

import type { Result } from "@vite-hub/internal/operations"
import type { OperationRpcTestResult } from "../../internal/test-utils/operation-rpc.ts"
import type { CommentsDatabase } from "../src/operations-core/store.ts"
import type { DefineCommentsOptions, ElementAnchor } from "../src/types.ts"

export const commentsMigration: string = commentsTables.map(statement => `${statement};`).join("\n")

export function outcome(result: Result): OperationRpcTestResult {
  return result.ok ? { ok: true, output: result.output } : { failure: { ...result.failure, status: result.failure.status ?? failureStatus(result.failure.code) }, ok: false }
}

export async function createDatabase(): Promise<CommentsDatabase> {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(commentsMigration)
  return drizzle({ client }) as unknown as CommentsDatabase
}

export function createD1LimitedDatabase(): CommentsDatabase {
  const client = new DatabaseSync(":memory:", { limits: { likePatternLength: 50 } })
  client.exec(commentsMigration)
  return drizzleNodeSqlite({ client }) as unknown as CommentsDatabase
}

export async function createComments(options: DefineCommentsOptions = {}, database?: CommentsDatabase) {
  const comments = defineComments({ authorize: () => true, ...options })
  installComments(comments, { database: database ?? await createDatabase() })
  return comments
}

export const anchor = {
  kind: "element",
  selector: "main > h1",
  label: "h1 Pricing",
  x: 500,
  y: 250,
  page: { x: 200, y: 120 },
  viewport: { width: 1280 },
} satisfies ElementAnchor

export const ada = { id: "ada", name: "Ada" }
export const grace = { id: "grace", name: "Grace" }
