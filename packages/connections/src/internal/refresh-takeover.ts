/** Handles competing lease claims and fences late writes from expired repeatable refreshes. */
import * as drizzle from "drizzle-orm"
import * as v from "valibot"

import { isEnvBridgeError } from "../errors.ts"

import type { EnvSecretStore } from "@vite-hub/env/bridge"
import type { EnvSqlRunner } from "@vite-hub/env/database"
import type { SQL, SQLWrapper } from "drizzle-orm"

const sql = drizzle.sql
const REPEATABLE = "repeatable:"
const leaseSchema = v.object({ expires_at: v.pipe(v.union([v.number(), v.bigint(), v.string()]), v.transform(Number), v.safeInteger()), owner: v.string() })

/** Answer a claim that found another lease. An expired repeatable refresh first loses its token revision, so its late answer cannot be stored. */
export async function refuseClaim(
  { db, leaseTable, scope, secrets }: { db: EnvSqlRunner, leaseTable: SQLWrapper, scope: SQL, secrets: EnvSecretStore },
  input: { expiresAt: number, name: string, now: number },
  row: unknown,
): Promise<"busy" | "expired"> {
  const lease = v.safeParse(leaseSchema, row)
  if (!lease.success || lease.output.expires_at > input.now) return "busy"
  if (!lease.output.owner.startsWith(REPEATABLE)) return "expired"
  const owner = REPEATABLE + crypto.randomUUID()
  const [taken] = await db.all(sql`UPDATE ${leaseTable} SET owner = ${owner}, expires_at = ${input.expiresAt} WHERE ${scope}name = ${input.name} AND owner = ${lease.output.owner} AND expires_at <= ${input.now} RETURNING revision`)
  if (!taken) return "busy"
  const { revision } = v.parse(v.object({ revision: v.string() }), taken)
  const key = `connection/${input.name}`
  const token = await secrets.read(key)
  if (token?.revision === revision) {
    await secrets.replace({ expectedRevision: revision, key, value: token.value }).catch((error: unknown) => {
      if (!isEnvBridgeError(error, "ENV_BRIDGE_CONFLICT")) throw error
    })
  }
  await db.run(sql`DELETE FROM ${leaseTable} WHERE ${scope}name = ${input.name} AND owner = ${owner}`)
  return "busy"
}
