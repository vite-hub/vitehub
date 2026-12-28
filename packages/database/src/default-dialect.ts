import { discoverAppDatabases } from "./config.ts"
import { collectDatabaseContributions, resolveDefaultDatabase } from "./contributions.ts"

import type { DatabaseContributionContext } from "./contributions.ts"
import type { DatabaseDialect } from "./types.ts"

/**
 * The dialect of the Database that a primitive's tables go to: `default`, else the only one. A primitive with one table
 * module for each dialect calls it in its `vitehub.databases` factory. `sqlite` when the app has no Database yet.
 */
export async function resolveDefaultDialect(context: Partial<DatabaseContributionContext> & { database?: DatabaseContributionContext["database"] }, projectRoot: string, serverDirs?: readonly string[]): Promise<DatabaseDialect> {
  const rootDir = context.rootDir ?? projectRoot
  const contributions = await collectDatabaseContributions(context.plugins, { ...context, projectRoot: context.projectRoot ?? projectRoot, root: context.root ?? projectRoot, rootDir }, { skipTableFactories: true })
  const databases = discoverAppDatabases(rootDir, { contributions, database: context.database, serverDirs: (context.serverDirs ?? serverDirs)?.slice() })
  const resolution = resolveDefaultDatabase([...databases.keys()])
  return (resolution.status === "resolved" ? databases.get(resolution.name)?.dialect : undefined) ?? "sqlite"
}
