import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

export function selfHostedDatabase(dataDir: string) {
  return {
    connection: { url: pathToFileURL(resolve(dataDir, "database/sqlite.db")).href },
    migrateOnStart: { allowDataLoss: ["20261204100915_drop_admin_plugin_columns", "20261212180000_mcp_client_per_user", "20270102082940_project_link_tables"], backup: true },
  }
}
