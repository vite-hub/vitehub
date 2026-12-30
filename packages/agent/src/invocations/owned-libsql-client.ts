import { createClient } from "@libsql/client"

import { withSqliteBusyTimeout } from "../internal/sqlite-busy.ts"
import { markOwnedLibsqlClient } from "./sqlite.ts"

import type { Client, Config } from "@libsql/client"

/** Creates a libSQL client whose WAL file the store may checkpoint on a worker thread. */
export function createOwnedLibsqlClient(config: Config): Client {
  return markOwnedLibsqlClient(createClient(withSqliteBusyTimeout(config)))
}
