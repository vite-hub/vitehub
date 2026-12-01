const ownedTablePrefix = "vitehub_"

/** An entry of the `ddl` list of a Drizzle Kit 1.0 snapshot, as far as ViteHub reads it. */
export interface SnapshotEntity {
  entityType: string
  name?: string
  schema?: string
  table?: string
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
  return previous.filter((entity) => {
    const key = ownerKey(entity)
    return key !== undefined && kept.has(key)
  })
}

/** The snapshot entities without the tables of `kept`. */
export function withoutKeptTables<T extends SnapshotEntity>(ddl: readonly T[], kept: readonly SnapshotEntity[]): T[] {
  const keys = tableKeys(kept)
  return ddl.filter((entity) => {
    const key = ownerKey(entity)
    return key === undefined || !keys.has(key)
  })
}

/** The snapshot entities with the tables of `kept` added back, unless the snapshot has them already. */
export function withKeptTables<T extends SnapshotEntity>(ddl: readonly T[], kept: readonly T[]): T[] {
  const present = tableKeys(ddl)
  return [...ddl, ...kept.filter(entity => !present.has(ownerKey(entity)!))]
}
