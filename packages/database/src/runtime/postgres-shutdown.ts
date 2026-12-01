import { onShutdownRelease } from "@vite-hub/runtime/internal/shutdown"

import { closePostgresClients } from "./postgres-database.ts"

/**
 * The Nitro plugin that a Node server build with a Postgres Database loads. When the server stops, it ends the
 * Postgres clients after the drains and the Nitro `close` hooks, so Queue and other users of the Database finish
 * first. Without it, an idle connection keeps the process alive after SIGTERM.
 */
export default function viteHubDatabasePostgresShutdown(): void {
  onShutdownRelease("database.postgres", closePostgresClients)
}
