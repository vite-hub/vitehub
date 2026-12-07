import type { RenameRow } from "./types.ts"

export const databaseRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "database", name: "useScheduleStorage", fix: "Import `useScheduleStorage` from `vite-hub/database/schedule-storage`." },
  { kind: "removed-export", module: "database", name: "UseScheduleStorageOptions", fix: "Import `UseScheduleStorageOptions` from `vite-hub/database/schedule-storage`." },
  { kind: "removed-export", module: "database", name: "ScheduleStorage", fix: "Import `ScheduleStorage` from `vite-hub/database/schedule-storage`." },
  { kind: "removed-export", module: "database", name: "useDatabaseBinding", fix: "Import `useDatabaseBinding` from `vite-hub/database/cloudflare`, or use `useDatabase()`." },
  { kind: "removed-export", module: "database", name: "DatabaseD1Binding", fix: "Import `DatabaseD1Binding` from `vite-hub/database/cloudflare`." },
  { kind: "removed-export", module: "database", name: "DatabaseD1Result", fix: "Import `DatabaseD1Result` from `vite-hub/database/cloudflare`." },
  { kind: "removed-export", module: "database", name: "DatabaseD1Statement", fix: "Import `DatabaseD1Statement` from `vite-hub/database/cloudflare`." },
  { kind: "removed-export", module: "database", name: "getPostgresConnectionUrl", fix: "Import `getPostgresConnectionUrl` from `vite-hub/database/postgres`." },
  { kind: "number-duration", module: "database", call: "withIdempotency", argument: 2, option: "ttl", unit: "s" },
  { kind: "number-duration", module: "database", call: "withIdempotency", argument: 2, option: "timeout", unit: "s" },
  { kind: "number-duration", module: "database", call: "leases.acquire", argument: 1, option: "ttl", unit: "s" },
  { kind: "number-duration", module: "database", call: "lease.renew", argument: 0, option: "ttl", unit: "s" },
]
