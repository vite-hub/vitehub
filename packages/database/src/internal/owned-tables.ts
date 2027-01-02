import { isDeepStrictEqual } from "node:util"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

const ownedTablePrefix = "vitehub_"

/** An entry of the `ddl` list of a Drizzle Kit 1.0 snapshot, as far as ViteHub reads it. */
export interface SnapshotEntity {
  columns?: unknown[]
  entityType: string
  name?: string
  schema?: string
  table?: string
  type?: string
  typeSchema?: string | null
}

function tableKey(schema: string | undefined, table: string): string {
  return JSON.stringify([schema ?? "", table])
}

function ownerKey(entity: SnapshotEntity): string | undefined {
  const table = entity.entityType === "tables" ? entity.name : entity.table
  return table === undefined ? undefined : tableKey(entity.schema, table)
}

function tableKeys(ddl: readonly SnapshotEntity[], owned = false): Set<string> {
  return new Set(ddl.flatMap(entity => entity.entityType === "tables" && entity.name && (!owned || entity.name.startsWith(ownedTablePrefix)) ? [tableKey(entity.schema, entity.name)] : []))
}

/**
 * The entities of the ViteHub tables that the previous snapshot has and the current Database Definitions do not
 * declare. Their package, or the app's own SQL, created them, so `generate` must not drop them or offer them as the
 * source of a rename.
 */
export function selectKeptTables<T extends SnapshotEntity>(previous: readonly T[], current: readonly SnapshotEntity[]): T[] {
  const declared = tableKeys(current)
  const kept = new Set([...tableKeys(previous, true)].filter(key => !declared.has(key)))
  const entities = previous.filter((entity) => {
    const key = ownerKey(entity)
    return key !== undefined && kept.has(key)
  })
  const enumKeys = new Set(entities.flatMap(entity => entity.entityType === "columns" && entity.typeSchema && entity.type ? [tableKey(entity.typeSchema, entity.type)] : []))
  const declaredEnums = new Set(current.flatMap(entity => entity.entityType === "enums" && entity.name ? [tableKey(entity.schema, entity.name)] : []))
  const enums = previous.filter(entity => entity.entityType === "enums" && entity.name && enumKeys.has(tableKey(entity.schema, entity.name)) && !declaredEnums.has(tableKey(entity.schema, entity.name)))
  const schemas = new Set([...entities, ...enums].map(entity => entity.schema))
  const declaredSchemas = new Set(current.filter(entity => entity.entityType === "schemas").map(entity => entity.name))
  return [...entities, ...enums, ...previous.filter(entity => entity.entityType === "schemas" && schemas.has(entity.name) && !declaredSchemas.has(entity.name))]
}

function postgresEntityKey(entity: SnapshotEntity & { grantor?: string, grantee?: string }): string {
  const { entityType, schema, table, name, grantor, grantee, type } = entity
  let parts: (string | undefined)[]
  switch (entityType) {
    case "schemas": case "roles": parts = [name]; break
    case "tables": case "enums": case "indexes": case "sequences": case "views": case "procedures": parts = [schema, name]; break
    case "columns": case "fks": case "pks": case "uniques": case "checks": case "policies": parts = [schema, table, name]; break
    case "privileges": parts = [schema, table, grantor, grantee, type]; break
    default: throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: `Unsupported PostgreSQL snapshot entity: ${entityType}` })
  }
  return `${entityType}\0${JSON.stringify(parts)}`
}

export function postgresSnapshotDeltas(previous: readonly SnapshotEntity[], current: readonly SnapshotEntity[]) {
  const before = new Map(previous.map(entity => [postgresEntityKey(entity), entity]))
  const after = new Map(current.map(entity => [postgresEntityKey(entity), entity]))
  return [
    ...[...before].filter(([key, entity]) => !isDeepStrictEqual(entity, after.get(key))).map(([key]) => ({ op: "drop", key })),
    ...[...after].filter(([key, entity]) => !isDeepStrictEqual(entity, before.get(key))).map(([, row]) => ({ op: "create", row })),
  ]
}
