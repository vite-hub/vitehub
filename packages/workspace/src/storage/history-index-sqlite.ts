import { and, desc, eq, isNotNull, lt, sql } from "drizzle-orm"

import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"
import { workspaceHistorySchema } from "./history-schema.ts"

import type { SQL } from "drizzle-orm"
import type { RuntimeDrizzleDatabase } from "@vite-hub/database"
import type { HistoryIndex } from "./history-index.ts"

const { workspaceHistoryWorkspaces: workspaces, workspaceHistoryRefs: refs, workspaceHistoryRevisions: revisions, workspaceHistoryObjects: objects, workspaceHistoryMetadata: metadata, workspaceHistoryPartitions: partitions } = workspaceHistorySchema
const revisionSummaryColumns = {
  id: revisions.id,
  ref: revisions.ref,
  parentId: revisions.parentId,
  sequence: revisions.sequence,
  createdAt: revisions.createdAt,
  message: revisions.message,
  metadata: revisions.metadata,
  files: revisions.files,
  bytes: revisions.bytes,
}

/** A SQLite, libSQL, or D1 Drizzle database with the tables of `workspaceHistorySchema`. */
export type SqliteHistoryDatabase = Pick<RuntimeDrizzleDatabase<Record<string, unknown>>, "all" | "batch" | "delete" | "insert" | "run" | "select" | "update" | "values">

function fileChanged(left: SQL, right: SQL) {
  return sql`(
    ${left} <> ${right}
    and (
      json_extract(${left}, '$.digest') is not json_extract(${right}, '$.digest')
      or json_extract(${left}, '$.size') is not json_extract(${right}, '$.size')
      or json_extract(${left}, '$.mediaType') is not json_extract(${right}, '$.mediaType')
      or json_extract(${left}, '$.metadata') is not json_extract(${right}, '$.metadata')
    )
  )`
}

function activeObject(workspace: string, digest: string | ReturnType<typeof sql>) {
  return sql`${objects.workspace} = ${workspace} and ${objects.size} >= 0
    and ${objects.digest} >= ${digest} and ${objects.digest} < ${digest} || '.'`
}

function active(workspace: string) {
  return sql`exists (select 1 from ${workspaces} where ${workspaces.workspace} = ${workspace} and ${workspaces.deleted} = 0)`
}

function schemaError(error: unknown): unknown {
  for (let value = error; value instanceof Error; value = value.cause) {
    if (/no such table/i.test(value.message)) return workspaceErrorDiagnostics.WORKSPACE_HISTORY_SCHEMA_MISSING({ cause: error })
  }
  return error
}

/** Each write is one atomic batch. */
export function sqliteHistoryIndex(db: SqliteHistoryDatabase): HistoryIndex {
  const ref = async (workspace: string, name: string) => {
    const [row] = await db.select().from(refs).where(and(eq(refs.workspace, workspace), eq(refs.ref, name), active(workspace)))
    return row
  }
  return {
    async claim(current, legacy) {
      try {
        const [currentRows, legacyRows] = await db.batch([
          db.select({ workspace: workspaces.workspace }).from(workspaces).where(eq(workspaces.workspace, current)),
          db.select({ workspace: workspaces.workspace }).from(workspaces).where(eq(workspaces.workspace, legacy ?? current)),
          db.insert(workspaces).select(sql`
            select ${current}, 0
            where not exists (
              select 1 from ${workspaces} where ${workspaces.workspace} = ${legacy ?? current}
            )
          `).onConflictDoNothing(),
        ])
        return currentRows[0]?.workspace ?? legacyRows[0]?.workspace ?? current
      }
      catch (error) {
        throw schemaError(error)
      }
    },

    async claimPartition(parent, partition, workspace) {
      try {
        await db.batch([
          db.insert(workspaces).values({ workspace }).onConflictDoNothing(),
          db.insert(partitions).values({ parent, partition, workspace }).onConflictDoNothing(),
        ])
        return workspace
      }
      catch (error) {
        throw schemaError(error)
      }
    },

    async partitions(parent, options) {
      const { ref, deleted = false } = options ?? {}
      try {
        const rows = await db.select({ partition: partitions.partition }).from(partitions)
          .innerJoin(workspaces, and(eq(workspaces.workspace, partitions.workspace), deleted ? undefined : eq(workspaces.deleted, false)))
          .where(and(eq(partitions.parent, parent), ref === undefined ? undefined : sql`exists (select 1 from ${refs} where ${refs.workspace} = ${partitions.workspace} and ${refs.ref} = ${ref} and ${refs.head} is not null)`))
        return rows.map(row => row.partition)
      }
      catch (error) {
        throw schemaError(error)
      }
    },

    async deleted(workspace) {
      const [row] = await db.select({ deleted: workspaces.deleted }).from(workspaces).where(eq(workspaces.workspace, workspace))
      return row?.deleted
    },

    ref,

    async head(workspace, name) {
      const [row] = await db.select({ head: refs.head, revision: revisionSummaryColumns }).from(refs)
        .leftJoin(revisions, and(
          eq(revisions.workspace, refs.workspace),
          eq(revisions.id, refs.head),
          eq(revisions.committed, true),
        ))
        .where(and(eq(refs.workspace, workspace), eq(refs.ref, name), active(workspace)))
      return row
    },

    async heads(workspace) {
      return await db.select({ ref: sql<string>`${refs.ref}`.as("ref_name"), revision: revisionSummaryColumns }).from(refs)
        .innerJoin(revisions, and(
          eq(revisions.workspace, refs.workspace),
          eq(revisions.id, refs.head),
          eq(revisions.committed, true),
        ))
        .where(and(eq(refs.workspace, workspace), isNotNull(refs.head), active(workspace)))
    },

    async revision(workspace, id) {
      const [row] = await db.select().from(revisions).where(and(
        eq(revisions.workspace, workspace), eq(revisions.id, id), eq(revisions.committed, true), active(workspace),
      ))
      return row
    },

    async revisionSummary(workspace, id) {
      const [row] = await db.select(revisionSummaryColumns).from(revisions).where(and(
        eq(revisions.workspace, workspace), eq(revisions.id, id), eq(revisions.committed, true), active(workspace),
      ))
      return row
    },

    async list(workspace, { ref, before, path, limit }) {
      const previousEntries = sql`
        coalesce((
          select previous.entries
          from ${revisions} as previous
          where previous.workspace = ${revisions.workspace}
            and previous.id = ${revisions.parentId}
            and previous.committed = 1
        ), '{}')
      `
      const prefixSize = 8
      const matchesPath = (key: SQL) => sql`(${key} = ${path} or substr(${key}, 1, length(${path}) + 1) = ${path} || '/')`
      const pathFilter = path === undefined ? undefined : sql`(exists (
        select 1
        from (select key, value from json_each(${revisions.entries}) limit ${prefixSize}) as current_file
        join (select key, value from json_each(${previousEntries}) limit ${prefixSize}) as parent_file using (key)
        where ${matchesPath(sql`current_file.key`)}
          and ${fileChanged(sql`current_file.value`, sql`parent_file.value`)}
      ) or exists (
        select 1
        from (
          select key, value from json_each(${revisions.entries})
          union all
          select key, value from json_each(${previousEntries})
        ) as file
        where ${matchesPath(sql`file.key`)}
        group by file.key
        having count(*) = 1 or ${fileChanged(sql`min(file.value)`, sql`max(file.value)`)}
      ))`
      return await db.select(revisionSummaryColumns).from(revisions).where(and(
        eq(revisions.workspace, workspace), eq(revisions.ref, ref), eq(revisions.committed, true),
        before === undefined ? undefined : lt(revisions.sequence, before),
        pathFilter,
        active(workspace),
      )).orderBy(desc(revisions.sequence)).limit(limit)
    },

    async usage(workspace) {
      const [result] = await db.values<[number, number]>(sql`
        select coalesce(sum(size), 0) as bytes, count(*) as objects from (
          select distinct json_extract(file.value, '$.digest') as digest,
            json_extract(file.value, '$.size') as size
          from ${revisions}, json_each(${revisions.entries}) as file
          where ${revisions.workspace} = ${workspace} and ${revisions.committed} = 1
            and ${active(workspace)}
        )
      `)
      return { bytes: result?.[0] ?? 0, objects: result?.[1] ?? 0 }
    },

    async objectKey(workspace, digest) {
      const [object] = await db.select({ key: objects.digest }).from(objects).where(activeObject(workspace, digest)).limit(1)
      return object?.key
    },

    async register(workspace, registry) {
      await db.insert(objects).select(sql`
        select ${workspaces.workspace}, json_extract(object.value, '$.key'), json_extract(object.value, '$.size')
        from ${workspaces}, json_each(${JSON.stringify(registry)}) as object
        where ${workspaces.workspace} = ${workspace} and ${workspaces.deleted} = 0
          and not exists (select 1 from ${objects} where ${activeObject(workspace, sql`json_extract(object.value, '$.digest')`)})
      `).onConflictDoNothing()
    },

    async objectKeys(workspace, digests) {
      return await db.values<[digest: string, key: string]>(sql`
        select needed.value, ${objects.digest}
        from json_each(${JSON.stringify(digests)}) as needed cross join ${objects} on ${activeObject(workspace, sql`needed.value`)}
      `)
    },

    async hasObject(workspace, key) {
      const [row] = await db.select({ key: objects.digest }).from(objects).where(and(eq(objects.workspace, workspace), eq(objects.digest, key), sql`${objects.size} >= 0`)).limit(1)
      return row !== undefined
    },

    async publish(workspace, { revision: row, ifHead, ifHeads, keys, complete }) {
      const objectsReady = sql`${complete} and not exists (
        select 1 from json_each(${JSON.stringify(keys)}) as verified
        where not exists (
          select 1 from ${objects}
          where ${objects.workspace} = ${workspace} and ${objects.digest} = verified.value and ${objects.size} >= 0
        )
      )`
      const [, , changed] = await db.batch([
        db.insert(refs).select(sql`
          select ${workspaces.workspace}, ${row.ref}, null, 0
          from ${workspaces} where ${workspaces.workspace} = ${workspace} and ${workspaces.deleted} = 0 and ${objectsReady}
        `).onConflictDoNothing(),
        db.insert(revisions).select(sql`
          select ${row.workspace}, ${row.id}, ${row.ref}, ${row.parentId}, ${row.sequence}, ${row.createdAt},
            ${row.message}, ${row.metadata === null ? null : JSON.stringify(row.metadata)},
            ${row.files}, ${row.bytes}, ${JSON.stringify(row.entries)}, 0
          from ${workspaces} where ${workspaces.workspace} = ${workspace} and ${workspaces.deleted} = 0 and ${objectsReady}
        `).onConflictDoNothing(),
        db.update(refs).set({ head: row.id, sequence: sql`${refs.sequence} + 1` }).where(and(
          eq(refs.workspace, workspace),
          eq(refs.ref, row.ref),
          sql`${refs.head} is ${ifHead}`,
          ...ifHeads.map(([expectedRef, expectedHead]) => expectedHead === null
            ? sql`(not exists (select 1 from ${refs} as cross_ref where cross_ref.workspace = ${workspace} and cross_ref.ref = ${expectedRef}) or exists (select 1 from ${refs} as cross_ref where cross_ref.workspace = ${workspace} and cross_ref.ref = ${expectedRef} and cross_ref.head is null))`
            : sql`exists (select 1 from ${refs} as cross_ref where cross_ref.workspace = ${workspace} and cross_ref.ref = ${expectedRef} and cross_ref.head is ${expectedHead})`),
          objectsReady,
          active(workspace),
        )).returning({ head: refs.head }),
        db.update(revisions).set({ committed: true }).where(and(eq(revisions.workspace, workspace), eq(revisions.id, row.id), sql`exists (select 1 from ${refs} where ${refs.workspace} = ${workspace} and ${refs.ref} = ${row.ref} and ${refs.head} = ${row.id})`, active(workspace))),
      ])
      return changed.length > 0
    },

    async deleteRef(workspace, ref, head) {
      const sameHead = sql`exists (select 1 from ${refs} where ${refs.workspace} = ${workspace} and ${refs.ref} = ${ref} and ${refs.head} is ${head})`
      const [, , removed] = await db.batch([
        db.update(objects).set({ size: -1 }).where(and(
          eq(objects.workspace, workspace),
          sql`${objects.size} >= 0`,
          sameHead,
          sql`substr(${objects.digest}, 1, 64) in (
            select json_extract(file.value, '$.digest')
            from ${revisions}, json_each(${revisions.entries}) as file
            where ${revisions.workspace} = ${workspace} and ${revisions.ref} = ${ref}
          )`,
          sql`substr(${objects.digest}, 1, 64) not in (
            select json_extract(file.value, '$.digest')
            from ${revisions}, json_each(${revisions.entries}) as file
            where ${revisions.workspace} = ${workspace} and ${revisions.ref} <> ${ref} and ${revisions.committed} = 1
          )`,
        )),
        db.delete(revisions).where(and(eq(revisions.workspace, workspace), eq(revisions.ref, ref), sameHead)),
        db.delete(refs).where(and(eq(refs.workspace, workspace), eq(refs.ref, ref), sql`${refs.head} is ${head}`)).returning({ ref: refs.ref }),
      ])
      return removed.length > 0
    },

    async markedObjects(workspace) {
      const rows = await db.select({ key: objects.digest }).from(objects).where(and(eq(objects.workspace, workspace), sql`${objects.size} < 0`))
      return rows.map(row => row.key)
    },

    async dropMarkedObjects(workspace, keys) {
      if (!keys.length) return
      await db.delete(objects).where(and(eq(objects.workspace, workspace), sql`${objects.digest} in (select value from json_each(${JSON.stringify(keys)}))`, sql`${objects.size} < 0`))
    },

    async tombstone(workspace) {
      await db.batch([
        db.update(workspaces).set({ deleted: true }).where(eq(workspaces.workspace, workspace)),
        db.delete(refs).where(eq(refs.workspace, workspace)),
      ])
    },

    async objects(workspace) {
      const rows = await db.select({ key: objects.digest }).from(objects).where(eq(objects.workspace, workspace))
      return rows.map(row => row.key)
    },

    async purge(workspace) {
      await db.batch([
        db.delete(revisions).where(eq(revisions.workspace, workspace)),
        db.delete(objects).where(eq(objects.workspace, workspace)),
        db.delete(metadata).where(eq(metadata.workspace, workspace)),
      ])
    },

    async getMeta(workspace, key) {
      const [row] = await db.select().from(metadata).where(and(eq(metadata.workspace, workspace), eq(metadata.key, key), active(workspace)))
      return row?.value
    },

    async setMeta(workspace, key, value) {
      await db.insert(metadata).select(db.select({
        workspace: sql<string>`${workspace}`.as("workspace"), key: sql<string>`${key}`.as("key"), value: sql<unknown>`${JSON.stringify(value)}`.as("value"),
      }).from(workspaces).where(and(eq(workspaces.workspace, workspace), eq(workspaces.deleted, false)))).onConflictDoUpdate({ target: [metadata.workspace, metadata.key], set: { value: sql`${JSON.stringify(value)}` } })
    },

    async deleteMeta(workspace, key) {
      await db.delete(metadata).where(and(eq(metadata.workspace, workspace), eq(metadata.key, key)))
    },
  }
}
