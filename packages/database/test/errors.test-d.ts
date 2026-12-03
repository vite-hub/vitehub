import { describe, expectTypeOf, it } from "vitest"

import type { ResultError } from "@vite-hub/runtime"
import type { InferDiagnosticCodes } from "nostics"

import { databaseErrorDiagnostics } from "../src/error-diagnostics.ts"
import { readMigrationPlan } from "../src/internal/migration-plan.ts"
import { createAgentDatabase, type AgentDatabaseHandle } from "../src/runtime/agent.ts"

type DatabaseCatalogCode = InferDiagnosticCodes<typeof databaseErrorDiagnostics>

describe("Database error types", () => {
  it("keeps one closed set of named codes", () => {
    expectTypeOf<DatabaseCatalogCode>().toEqualTypeOf<
      | "DATABASE_BINDING_CONFLICT"
      | "DATABASE_CHUNK_INVALID_COUNT"
      | "DATABASE_CHUNK_VALUE_TOO_LARGE"
      | "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED"
      | "DATABASE_D1_INVALID_RESPONSE"
      | "DATABASE_D1_MIGRATIONS_DIR_INVALID"
      | "DATABASE_D1_MIGRATIONS_DIR_OVERLAP"
      | "DATABASE_D1_MIGRATION_FAILED"
      | "DATABASE_D1_MIGRATION_INVALID"
      | "DATABASE_D1_REQUEST_FAILED"
      | "DATABASE_D1_STATEMENT_TOO_LONG"
      | "DATABASE_D1_TOO_MANY_PARAMETERS"
      | "DATABASE_D1_VALUE_TOO_LARGE"
      | "DATABASE_DISABLED"
      | "DATABASE_DRIVER_HOST_UNSUPPORTED"
      | "DATABASE_DRIZZLE_OPTION_REMOVED"
      | "DATABASE_DROP_FAILED"
      | "DATABASE_DROP_NOT_CONFIRMED"
      | "DATABASE_DUPLICATE_DEFINITION"
      | "DATABASE_DUPLICATE_TABLE"
      | "DATABASE_EXPORT_FAILED"
      | "DATABASE_GENERATE_AMBIGUOUS_CHANGE"
      | "DATABASE_GENERATE_SNAPSHOT_FAILED"
      | "DATABASE_IDEMPOTENCY_INVALID_OPTIONS"
      | "DATABASE_IDEMPOTENCY_IN_PROGRESS"
      | "DATABASE_INVALID_CONTRIBUTION"
      | "DATABASE_INVALID_CONTRIBUTION_TARGET"
      | "DATABASE_INVALID_D1_HTTP_URL"
      | "DATABASE_INVALID_DIALECT"
      | "DATABASE_INVALID_DRIVER"
      | "DATABASE_INVALID_MIGRATIONS_SCHEMA"
      | "DATABASE_INVALID_NAME"
      | "DATABASE_INVALID_OPTIONS"
      | "DATABASE_INVALID_POOL_SIZE"
      | "DATABASE_INVALID_RELATIONS"
      | "DATABASE_INVALID_REMOTE"
      | "DATABASE_INVALID_SCHEMA_EXPORT"
      | "DATABASE_LAYER_OPTIONS_CONFLICT"
      | "DATABASE_LAYER_TABLE_CONFLICT"
      | "DATABASE_LEGACY_CONFIG_FILE"
      | "DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED"
      | "DATABASE_MIGRATE_ON_START_UNSUPPORTED"
      | "DATABASE_MIGRATION_BACKUP_FAILED"
      | "DATABASE_MIGRATION_BACKUP_UNSUPPORTED"
      | "DATABASE_MIGRATION_CHECK_FAILED"
      | "DATABASE_MIGRATION_CONVERSION_FAILED"
      | "DATABASE_MIGRATION_DATA_LOSS"
      | "DATABASE_MIGRATION_FAILED"
      | "DATABASE_MIGRATIONS_MISSING"
      | "DATABASE_MIGRATION_LEDGER_MISPLACED"
      | "DATABASE_MIGRATION_PARTLY_APPLIED"
      | "DATABASE_MIGRATION_SCHEMA_CONFLICT"
      | "DATABASE_MIGRATION_SCHEMA_DENIED"
      | "DATABASE_MIGRATION_SCHEMA_MISSING"
      | "DATABASE_MIGRATIONS_OLD_LAYOUT"
      | "DATABASE_MISSING_CONNECTION"
      | "DATABASE_MISSING_D1_HTTP_CONFIG"
      | "DATABASE_MISSING_D1_RESOURCE"
      | "DATABASE_MISSING_HOSTED_CONNECTION"
      | "DATABASE_MIXED_DEFINITIONS"
      | "DATABASE_NAME_MISMATCH"
      | "DATABASE_NAME_REQUIRED"
      | "DATABASE_NO_D1_BINDING"
      | "DATABASE_NOT_CONNECTED"
      | "DATABASE_NOT_FOUND"
      | "DATABASE_NUXT_CONTENT_D1_MISSING"
      | "DATABASE_OPAQUE_CLOUDFLARE_CONFIG"
      | "DATABASE_PGLITE_IN_BUILD"
      | "DATABASE_PGLITE_NOT_INSTALLED"
      | "DATABASE_POSTGRES_DRIVER_MISSING"
      | "DATABASE_PROVISION_FAILED"
      | "DATABASE_REMOTE_CONFLICT"
      | "DATABASE_RESERVED_SCHEMA_KEY"
      | "DATABASE_SCHEMA_LOAD_FAILED"
      | "DATABASE_SEED_FAILED"
      | "DATABASE_SEED_NOT_FOUND"
      | "DATABASE_SEED_PENDING_MIGRATIONS"
      | "DATABASE_SQL_FAILED"
      | "DATABASE_UNKNOWN_DRIVER"
      | "DATABASE_UNKNOWN_OPTION"
      | "DATABASE_UNSUPPORTED_URL"
      | "DATABASE_URL_VARIABLE_IGNORED"
      | "DATABASE_WRANGLER_BINDING_CONFLICT"
      | "DATABASE_WRITE_INSIDE_TRANSACTION"
    >()
  })

  it("types each error with its code", () => {
    expectTypeOf(databaseErrorDiagnostics.DATABASE_NOT_FOUND).returns.toEqualTypeOf<ResultError<"DATABASE_NOT_FOUND", undefined>>()
    expectTypeOf(databaseErrorDiagnostics.DATABASE_NOT_FOUND).parameter(0).toMatchTypeOf<{ database: string }>()
  })

  it("returns only the migration check errors and the missing connection from readMigrationPlan", () => {
    expectTypeOf<Awaited<ReturnType<typeof readMigrationPlan>>[0]>().toEqualTypeOf<ResultError<"DATABASE_MIGRATION_CHECK_FAILED" | "DATABASE_MIGRATION_LEDGER_MISPLACED" | "DATABASE_MIGRATION_SCHEMA_CONFLICT" | "DATABASE_MIGRATION_SCHEMA_DENIED" | "DATABASE_MIGRATION_SCHEMA_MISSING" | "DATABASE_MISSING_CONNECTION"> | undefined>()
  })

  it("keeps the raw SQL handle of the Agent capability as a plain promise", () => {
    // The Agent capability owns the handle contract: `query()` and `exec()` resolve with rows and throw on failure.
    const agentDb = createAgentDatabase({})
    expectTypeOf(agentDb.query).returns.toEqualTypeOf<Promise<unknown>>()
    expectTypeOf(agentDb.database).returns.toEqualTypeOf<AgentDatabaseHandle>()
  })
})
