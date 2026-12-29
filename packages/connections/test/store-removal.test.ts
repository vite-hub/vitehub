import { createRequire } from "node:module"

import { PgDialect } from "drizzle-orm/pg-core"
import { expect, it, onTestFinished } from "vitest"

import { createDatabaseConnectionStore } from "../src/store.ts"
import { pendingApproval, TEST_KEY } from "./support/store.ts"

interface Database {
  close(): Promise<void>
  exec(sql: string): Promise<unknown>
  query(sql: string, params: unknown[]): Promise<unknown>
}

const requireFromDatabase = createRequire(new URL("../../database/package.json", import.meta.url))
const { PGlite } = requireFromDatabase("@electric-sql/pglite") as { PGlite: new () => Database }

it("rolls back a partial removal and allows another attempt", async () => {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const dialect = new PgDialect()
  const store = createDatabaseConnectionStore({
    db: { execute(query) {
      const built = dialect.sqlToQuery(query)
      return pg.query(built.sql, built.params)
    } },
    encryptionKeys: [TEST_KEY],
    owner: "first",
  })
  const removal = store.removal!
  await removal.retain("mail", "connections-client/mail")
  await store.approvals.create(pendingApproval())
  await pg.exec("CREATE FUNCTION stop_removal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'in use'; END $$; CREATE TRIGGER hold BEFORE DELETE ON vitehub_connection_oauth_refs FOR EACH ROW EXECUTE FUNCTION stop_removal()")
  await expect(removal.forget("mail", null, false, false)).rejects.toThrow("in use")
  expect(await store.approvals.get("approval-1")).toBeDefined()
  await pg.exec("DROP TRIGGER hold ON vitehub_connection_oauth_refs")
  await removal.forget("mail", null, false, false)
  await removal.forget("mail", null, false, false)
  expect(await store.approvals.get("approval-1")).toBeUndefined()
}, 60_000)
