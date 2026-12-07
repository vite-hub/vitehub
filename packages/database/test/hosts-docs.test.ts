import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { d1DatabaseCapabilities, d1HttpDatabaseCapabilities, libsqlDatabaseCapabilities, pgliteDatabaseCapabilities, postgresDatabaseCapabilities, sqliteDatabaseCapabilities } from "../src/runtime/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/database/hosts.md", import.meta.url), {
    "D1": d1DatabaseCapabilities,
    "D1 HTTP": d1HttpDatabaseCapabilities,
    "libSQL": libsqlDatabaseCapabilities,
    "PGlite": pgliteDatabaseCapabilities,
    "Postgres": postgresDatabaseCapabilities,
    "SQLite": sqliteDatabaseCapabilities,
  })
})
