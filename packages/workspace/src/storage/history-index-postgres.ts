import { and, desc, eq, exists, getColumns, gte, inArray, isNotNull, isNull, lt, ne, notExists, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import { sha256 } from "../core/path.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"
import { workspaceHistorySchema } from "./history-schema-postgres.ts"

import type { AnyRelations, SQL } from "drizzle-orm"
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { HistoryIndex, HistoryRevisionRow } from "./history-index.ts"
import type { HistoryFileIndex } from "./history-schema-postgres.ts"

const { workspaceHistoryWorkspaces: workspaces, workspaceHistoryRefs: refs, workspaceHistoryRevisions: revisions, workspaceHistoryObjects: objects, workspaceHistoryMetadata: metadata, workspaceHistoryPartitions: partitions } = workspaceHistorySchema
const crossRef = alias(refs, "cross_ref")
const { fileIndex: _fileIndex, ...revisionColumns } = getColumns(revisions)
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

/** A Postgres Drizzle database with the tables of `workspaceHistorySchema` from `@vite-hub/workspace/blob-database/postgres`. */
export type PostgresHistoryDatabase = PgAsyncDatabase<PgQueryResultHKT, AnyRelations>
type Transaction = Parameters<Parameters<PostgresHistoryDatabase["transaction"]>[0]>[0]

function active(workspace: string) {
  return sql`exists (select 1 from ${workspaces} where ${workspaces.workspace} = ${workspace} and not ${workspaces.deleted})`
}

const digestOf = sql`left(${objects.digest}, 64)`

function manifestDigests(where: SQL | undefined) {
  return sql`(select file.value->>'digest' from ${revisions} cross join lateral jsonb_each(${revisions.fileIndex}) as file where ${where})`
}

function textValues(values: string[]) {
  return sql`(select jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb))`
}

const maxEntryFingerprintCache = 8_192
const entryFingerprintCache = new Map<string, string>()

function cacheFingerprint(key: string, fingerprint: string): string {
  if (entryFingerprintCache.size >= maxEntryFingerprintCache) {
    const oldest = entryFingerprintCache.keys().next().value
    if (oldest !== undefined) entryFingerprintCache.delete(oldest)
  }
  entryFingerprintCache.set(key, fingerprint)
  return fingerprint
}

function canonicalManifestEntry(file: HistoryRevisionRow["entries"][string]): string {
  return JSON.stringify(file, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, Reflect.get(value, key)]))
      : value)
}

function isPlainManifestEntry(file: HistoryRevisionRow["entries"][string]): boolean {
  if (file.metadata !== undefined) return false
  for (const key of Object.keys(file)) {
    if (key !== "digest" && key !== "size" && key !== "mediaType" && key !== "metadata") return false
  }
  return true
}

async function indexFiles(entries: HistoryRevisionRow["entries"]): Promise<HistoryFileIndex> {
  const result: HistoryFileIndex = Object.create(null)
  const missing: Array<{ cacheKey: string, canonical: string, digest: string, encodedPath: string, size: number }> = []
  for (const [path, file] of Object.entries(entries)) {
    const encodedPath = JSON.stringify(path)
    const plain = isPlainManifestEntry(file)
    const cacheKey = plain ? `p:${file.digest}\0${file.size}\0${file.mediaType}` : `c:${canonicalManifestEntry(file)}`
    const cached = entryFingerprintCache.get(cacheKey)
    if (cached !== undefined) {
      result[encodedPath] = { digest: file.digest, size: file.size, fingerprint: cached }
    }
    else {
      const canonical = plain ? canonicalManifestEntry(file) : cacheKey.slice(2)
      missing.push({ cacheKey, canonical, digest: file.digest, encodedPath, size: file.size })
    }
  }
  if (missing.length) {
    await Promise.all(missing.map(async (entry) => {
      const fingerprint = cacheFingerprint(entry.cacheKey, await sha256(entry.canonical))
      result[entry.encodedPath] = { digest: entry.digest, size: entry.size, fingerprint }
    }))
  }
  return result
}

function schemaError(error: unknown): unknown {
  const cause: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "cause") : undefined
  if ([error, cause].some(value => typeof value === "object" && value !== null && Reflect.get(value, "code") === "42P01")) {
    return workspaceErrorDiagnostics.WORKSPACE_HISTORY_SCHEMA_MISSING({ cause: error })
  }
  return error
}

async function lock(tx: Transaction, workspace: string): Promise<boolean> {
  const [row] = await tx.select({ deleted: workspaces.deleted }).from(workspaces).where(eq(workspaces.workspace, workspace)).for("update")
  return row !== undefined && !row.deleted
}

/** Each write is one transaction that locks the identity row. */
export function postgresHistoryIndex(db: PostgresHistoryDatabase): HistoryIndex {
  return {
    async claim(current, legacy) {
      try {
        const rows = await db.select({ workspace: workspaces.workspace }).from(workspaces)
          .where(inArray(workspaces.workspace, legacy === undefined ? [current] : [current, legacy]))
        if (rows.some(row => row.workspace === current)) return current
        if (legacy !== undefined && rows.some(row => row.workspace === legacy)) return legacy
        await db.insert(workspaces).values({ workspace: current }).onConflictDoNothing()
        return current
      }
      catch (error) {
        throw schemaError(error)
      }
    },

    async claimPartition(parent, partition, workspace) {
      try {
        await db.transaction(async (tx) => {
          await tx.insert(workspaces).values({ workspace }).onConflictDoNothing()
          await tx.insert(partitions).values({ parent, partition, workspace }).onConflictDoNothing()
        })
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
          .where(and(eq(partitions.parent, parent), ref === undefined ? undefined : exists(db.select({ ref: refs.ref }).from(refs).where(and(eq(refs.workspace, partitions.workspace), eq(refs.ref, ref), isNotNull(refs.head))))))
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

    async ref(workspace, ref) {
      const [row] = await db.select({ ref: refs.ref, head: refs.head, sequence: refs.sequence }).from(refs)
        .where(and(eq(refs.workspace, workspace), eq(refs.ref, ref), active(workspace)))
      return row
    },

    async head(workspace, ref) {
      const [row] = await db.select({ head: refs.head, revision: revisionSummaryColumns }).from(refs)
        .leftJoin(revisions, and(
          eq(revisions.workspace, refs.workspace),
          eq(revisions.id, refs.head),
          eq(revisions.committed, true),
        ))
        .where(and(eq(refs.workspace, workspace), eq(refs.ref, ref), active(workspace)))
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
      const [row] = await db.select(revisionColumns).from(revisions).where(and(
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
      const baseWhere = [
        eq(revisions.workspace, workspace),
        eq(revisions.ref, ref),
        eq(revisions.committed, true),
        before === undefined ? undefined : lt(revisions.sequence, before),
        active(workspace),
      ]
      if (path === undefined) {
        return await db.select(revisionSummaryColumns).from(revisions)
          .where(and(...baseWhere))
          .orderBy(desc(revisions.sequence)).limit(limit)
      }
      const previousIndex = sql`coalesce((
        select previous.file_index from ${revisions} as previous
        where previous.workspace = ${revisions.workspace} and previous.id = ${revisions.parentId} and previous.committed
      ), '{}'::jsonb)`
      const encodedPath = JSON.stringify(path)
      const encodedPrefix = JSON.stringify(`${path}/`).slice(0, -1)
      const pathFilter = sql`(
        (${revisions.fileIndex} -> ${encodedPath}) is distinct from (${previousIndex} -> ${encodedPath})
        or (
          not (${revisions.fileIndex} ? ${encodedPath})
          and (
            exists (
              select 1
              from jsonb_each(${revisions.fileIndex}) as current_file
              where starts_with(current_file.key, ${encodedPrefix})
                and current_file.value is distinct from (${previousIndex} -> current_file.key)
            )
            or exists (
              select 1
              from jsonb_each(${previousIndex}) as previous_file
              where starts_with(previous_file.key, ${encodedPrefix})
                and not (${revisions.fileIndex} ? previous_file.key)
            )
          )
        )
      )`
      return await db.select(revisionSummaryColumns).from(revisions)
        .where(and(...baseWhere, pathFilter))
        .orderBy(desc(revisions.sequence)).limit(limit)
    },

    async usage(workspace) {
      const [result] = await db.execute<{ bytes: number | string, objects: number | string }>(sql`
        select coalesce(sum(used.size), 0) as bytes, count(*) as objects from (
          select distinct file.value->>'digest' as digest, (file.value->>'size')::bigint as size
          from ${revisions} cross join lateral jsonb_each(${revisions.fileIndex}) as file
          where ${revisions.workspace} = ${workspace} and ${revisions.committed} and ${active(workspace)}
        ) as used
      `, "objects")
      return { bytes: Number(result?.bytes ?? 0), objects: Number(result?.objects ?? 0) }
    },

    async objectKey(workspace, digest) {
      const [object] = await db.select({ key: objects.digest }).from(objects)
        .where(and(eq(objects.workspace, workspace), sql`${objects.size} >= 0`, eq(digestOf, digest))).limit(1)
      return object?.key
    },

    async register(workspace, registry) {
      if (!registry.length) return
      await db.transaction(async (tx) => {
        if (!await lock(tx, workspace)) return
        await tx.insert(objects).select(sql`
          select ${workspace}, entry.key, entry.size
          from jsonb_to_recordset(${JSON.stringify(registry)}::text::jsonb) as entry(digest text, key text, size bigint)
          where not exists (
            select 1 from ${objects} where ${objects.workspace} = ${workspace} and ${objects.size} >= 0 and ${digestOf} = entry.digest
          )
        `).onConflictDoNothing()
      })
    },

    async objectKeys(workspace, digests) {
      if (!digests.length) return []
      const rows: Array<{ key: string }> = []
      for (let offset = 0; offset < digests.length; offset += 500) {
        rows.push(...await db.select({ key: objects.digest }).from(objects)
          .where(and(eq(objects.workspace, workspace), sql`${objects.size} >= 0`, inArray(digestOf, digests.slice(offset, offset + 500)))))
      }
      return rows.map(row => [row.key.slice(0, 64), row.key])
    },

    async hasObject(workspace, key) {
      const [row] = await db.select({ key: objects.digest }).from(objects)
        .where(and(eq(objects.workspace, workspace), eq(objects.digest, key), gte(objects.size, 0))).limit(1)
      return row !== undefined
    },

    async publish(workspace, { revision, ifHead, ifHeads, keys, complete }) {
      if (!complete) return false
      const fileIndex = await indexFiles(revision.entries)
      return await db.transaction(async (tx) => {
        if (!await lock(tx, workspace)) return false
        const uploaded = [...new Set(keys)]
        if (uploaded.length) {
          const ready = await tx.select({ key: objects.digest }).from(objects)
            .where(and(eq(objects.workspace, workspace), sql`${objects.digest} = any(array${textValues(uploaded)})`, gte(objects.size, 0)))
          if (ready.length !== uploaded.length) return false
        }
        await tx.insert(refs).values({ workspace, ref: revision.ref }).onConflictDoNothing()
        await tx.insert(revisions).values({ ...revision, fileIndex, committed: false }).onConflictDoNothing()
        const crossHead = (ref: string, head: SQL) => tx.select({ ref: crossRef.ref }).from(crossRef)
          .where(and(eq(crossRef.workspace, workspace), eq(crossRef.ref, ref), head))
        const changed = await tx.update(refs).set({ head: revision.id, sequence: sql`${refs.sequence} + 1` }).where(and(
          eq(refs.workspace, workspace),
          eq(refs.ref, revision.ref),
          ifHead === null ? isNull(refs.head) : eq(refs.head, ifHead),
          ...ifHeads.map(([ref, head]) => head === null
            ? notExists(crossHead(ref, isNotNull(crossRef.head)))
            : exists(crossHead(ref, eq(crossRef.head, head)))),
        )).returning({ head: refs.head })
        if (!changed.length) return false
        await tx.update(revisions).set({ committed: true }).where(and(eq(revisions.workspace, workspace), eq(revisions.id, revision.id)))
        return true
      })
    },

    async deleteRef(workspace, ref, head) {
      return await db.transaction(async (tx) => {
        if (!await lock(tx, workspace)) return false
        const [removed] = await tx.delete(refs).where(and(
          eq(refs.workspace, workspace), eq(refs.ref, ref),
          head === null ? isNull(refs.head) : eq(refs.head, head),
        )).returning({ ref: refs.ref })
        if (!removed) return false
        await tx.update(objects).set({ size: -1 }).where(and(
          eq(objects.workspace, workspace),
          sql`${objects.size} >= 0`,
          sql`${digestOf} = any(array${manifestDigests(and(eq(revisions.workspace, workspace), eq(revisions.ref, ref)))})`,
          sql`${digestOf} not in ${manifestDigests(and(eq(revisions.workspace, workspace), ne(revisions.ref, ref), eq(revisions.committed, true)))}`,
        ))
        await tx.delete(revisions).where(and(eq(revisions.workspace, workspace), eq(revisions.ref, ref)))
        return true
      })
    },

    async markedObjects(workspace) {
      const rows = await db.select({ key: objects.digest }).from(objects).where(and(eq(objects.workspace, workspace), lt(objects.size, 0)))
      return rows.map(row => row.key)
    },

    async dropMarkedObjects(workspace, keys) {
      if (!keys.length) return
      await db.delete(objects).where(and(eq(objects.workspace, workspace), sql`${objects.digest} = any(array${textValues(keys)})`, lt(objects.size, 0)))
    },

    async tombstone(workspace) {
      await db.transaction(async (tx) => {
        await tx.update(workspaces).set({ deleted: true }).where(eq(workspaces.workspace, workspace))
        await tx.delete(refs).where(eq(refs.workspace, workspace))
      })
    },

    async objects(workspace) {
      const rows = await db.select({ key: objects.digest }).from(objects).where(eq(objects.workspace, workspace))
      return rows.map(row => row.key)
    },

    async purge(workspace) {
      await db.transaction(async (tx) => {
        await tx.delete(revisions).where(eq(revisions.workspace, workspace))
        await tx.delete(objects).where(eq(objects.workspace, workspace))
        await tx.delete(metadata).where(eq(metadata.workspace, workspace))
      })
    },

    async getMeta(workspace, key) {
      const [row] = await db.select({ value: metadata.value }).from(metadata)
        .where(and(eq(metadata.workspace, workspace), eq(metadata.key, key), active(workspace)))
      return row?.value
    },

    async setMeta(workspace, key, value) {
      await db.transaction(async (tx) => {
        if (!await lock(tx, workspace)) return
        await tx.insert(metadata).values({ workspace, key, value: value === null ? sql`'null'::json` : value }).onConflictDoUpdate({ target: [metadata.workspace, metadata.key], set: { value: sql`excluded.value` } })
      })
    },

    async deleteMeta(workspace, key) {
      await db.delete(metadata).where(and(eq(metadata.workspace, workspace), eq(metadata.key, key)))
    },
  }
}
