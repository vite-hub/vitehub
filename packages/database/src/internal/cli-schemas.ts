import { jsonRecord, openJsonObject } from "@vite-hub/internal/valibot"
import * as v from "valibot"

const drizzleKitPackageSchema = v.object({
  bin: v.optional(v.union([v.string(), v.record(v.string(), v.string())])),
  version: v.optional(v.string()),
})

const sqliteIndexOrUniqueSchema = openJsonObject({
  columns: v.optional(v.array(v.unknown())),
  entityType: v.picklist(["indexes", "uniques"]),
  isUnique: v.optional(v.boolean()),
  name: v.optional(v.string()),
  table: v.optional(v.string()),
  where: v.optional(v.unknown()),
})

const sqliteDdlEntitySchema = v.union([
  sqliteIndexOrUniqueSchema,
  v.pipe(openJsonObject({ entityType: v.string() }), v.check(({ entityType }) => entityType !== "indexes" && entityType !== "uniques")),
])

const partialSqliteSnapshotSchema = openJsonObject({
  ddl: v.optional(v.array(sqliteDdlEntitySchema)),
})

const sqliteSnapshotSchema = openJsonObject({
  ddl: v.array(sqliteDdlEntitySchema),
})

const snapshotRecordSchema = jsonRecord(v.unknown())

const hintsSchema = v.array(v.unknown())

const drizzleExplainOutputSchema = v.object({
  status: v.optional(v.string()),
  unresolved: v.optional(v.array(v.object({
    entity: v.optional(v.array(v.string())),
    kind: v.optional(v.string()),
    type: v.optional(v.string()),
  }))),
})

export function parseDrizzleKitPackage(source: string): v.InferOutput<typeof drizzleKitPackageSchema> {
  const raw: unknown = JSON.parse(source)
  return v.parse(drizzleKitPackageSchema, raw)
}

export function parsePartialSqliteSnapshot(source: string): v.InferOutput<typeof partialSqliteSnapshotSchema> {
  const raw: unknown = JSON.parse(source)
  return v.parse(partialSqliteSnapshotSchema, raw)
}

export function parseSqliteSnapshot(source: string): v.InferOutput<typeof sqliteSnapshotSchema> {
  const raw: unknown = JSON.parse(source)
  return v.parse(sqliteSnapshotSchema, raw)
}

export function tryParseSqliteSnapshot(value: unknown): v.InferOutput<typeof sqliteSnapshotSchema> | undefined {
  const parsed = v.safeParse(sqliteSnapshotSchema, value)
  return parsed.success ? parsed.output : undefined
}

export function parseSnapshotRecord(source: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(source)
  return v.parse(snapshotRecordSchema, raw)
}

export function parseHintsJson(source: string): unknown[] {
  const raw: unknown = JSON.parse(source)
  return v.parse(hintsSchema, raw)
}

export function parseDrizzleExplainOutput(source: string): v.InferOutput<typeof drizzleExplainOutputSchema> {
  const raw: unknown = JSON.parse(source)
  return v.parse(drizzleExplainOutputSchema, raw)
}
