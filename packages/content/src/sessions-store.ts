import type { BlobDatabaseWorkspaceStoreTarget } from "@vite-hub/workspace/blob-database"
import type { SQL } from "drizzle-orm"

let sql: typeof import("drizzle-orm").sql
try {
  const drizzle = await import("drizzle-orm")
  sql = drizzle.sql
}
catch (error) {
  throw error
}

export interface SessionTimeouts {
  presence: number
  lease: number
  idle: number
}

export interface SessionKey {
  collection: string
  document: string
  session: string
}

export interface SessionUserRow {
  id: string
  name: string | null
  image: string | null
}

export interface SessionRow {
  collection: string
  document: string
  session: string
  userId: string
  userName: string | null
  userImage: string | null
  kind: "view" | "edit" | "live"
  acquiredAt: number | null
  renewedAt: number
  expiresAt: number
  lastInputAt: number | null
  /** The Database clock when the row was read. */
  now: number
}

export interface ReportInput extends SessionKey {
  user: SessionUserRow
  /**
   * `view` drops a lease the session holds. `edit` renews it, or, with `claim`, takes it when it is free. `live` does
   * the same for a Realtime room that holds the lease for everyone in it.
   */
  kind: "view" | "edit" | "live"
  input: boolean
  /** Whether the collection uses leases. Without, `edit` is a presence label only. */
  lease: boolean
  claim: boolean
  takeover: boolean
}

/** The Database of the Workspace history, as the Blob + Database Store target names it. */
export type SessionDatabase = Pick<Extract<BlobDatabaseWorkspaceStoreTarget, { dialect: "sqlite" }>, "dialect" | "database">
  | Pick<Extract<BlobDatabaseWorkspaceStoreTarget, { dialect: "postgresql" }>, "dialect" | "database">

interface Dialect {
  now: SQL
  greatest: (left: SQL, right: SQL) => SQL
  least: (left: SQL, right: SQL) => SQL
  atomic: (lock: string, statements: [SQL, ...SQL[]], select: SQL) => Promise<unknown[]>
  all: (query: SQL) => Promise<unknown[]>
}

function rowsOf(result: unknown): unknown[] {
  if (Array.isArray(result)) return result
  const rows: unknown = Reflect.get(Object(result), "rows")
  return Array.isArray(rows) ? rows : []
}

function dialectOf(target: SessionDatabase): Dialect {
  if (target.dialect === "postgresql") {
    const { database } = target
    return {
      now: sql`(extract(epoch from statement_timestamp()) * 1000)::bigint`,
      greatest: (left, right) => sql`greatest(${left}, ${right})`,
      least: (left, right) => sql`least(${left}, ${right})`,
      atomic: async (lock, statements, select) => {
        const locked = [sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`, ...statements]
        const batch: unknown = Reflect.get(database, "batch")
        if (typeof batch === "function") {
          const results: unknown = await Reflect.apply(batch, database, [[...locked, select].map(statement => database.execute(statement))])
          return rowsOf(Array.isArray(results) ? results.at(-1) : undefined)
        }
        return await database.transaction(async (tx) => {
          for (const statement of locked) await tx.execute(statement)
          return rowsOf(await tx.execute(select))
        })
      },
      all: async query => rowsOf(await database.execute(query)),
    }
  }
  const { database } = target
  return {
    now: sql`cast((julianday('now') - 2440587.5) * 86400000 as integer)`,
    greatest: (left, right) => sql`max(${left}, ${right})`,
    least: (left, right) => sql`min(${left}, ${right})`,
    atomic: async (_lock, [first, ...rest], select) => {
      const results = await database.batch([database.run(first), ...rest.map(statement => database.run(statement)), database.all(select)])
      return rowsOf(results.at(-1))
    },
    all: async query => rowsOf(await database.all(query)),
  }
}

function text(value: unknown): string {
  return String(value)
}

function optionalText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

function optionalNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value)
}

function sessionRow(value: unknown): SessionRow {
  const row = Object(value)
  const kind: unknown = Reflect.get(row, "kind")
  return {
    collection: text(Reflect.get(row, "collection")),
    document: text(Reflect.get(row, "document")),
    session: text(Reflect.get(row, "session")),
    userId: text(Reflect.get(row, "userId")),
    userName: optionalText(Reflect.get(row, "userName")),
    userImage: optionalText(Reflect.get(row, "userImage")),
    kind: kind === "edit" ? "edit" : kind === "live" ? "live" : "view",
    acquiredAt: optionalNumber(Reflect.get(row, "acquiredAt")),
    renewedAt: Number(Reflect.get(row, "renewedAt")),
    expiresAt: Number(Reflect.get(row, "expiresAt")),
    lastInputAt: optionalNumber(Reflect.get(row, "lastInputAt")),
    now: Number(Reflect.get(row, "now")),
  }
}

/** Content sessions in one SQLite or Postgres Database. Each method is one atomic batch, transaction, or statement. */
export function createSessionStore(target: SessionDatabase, workspace: string, timeouts: SessionTimeouts): {
  report(input: ReportInput): Promise<SessionRow[]>
  release(key: SessionKey): Promise<void>
  list(collection?: string): Promise<SessionRow[]>
  holder(key: SessionKey): Promise<SessionRow | undefined>
  renew(key: SessionKey): Promise<void>
} {
  const { now, greatest, least, atomic, all } = dialectOf(target)
  const table = sql`vitehub_content_sessions`
  const columns = sql`collection, document, session, user_id as "userId", user_name as "userName", user_image as "userImage", kind,
    acquired_at as "acquiredAt", renewed_at as "renewedAt", expires_at as "expiresAt", last_input_at as "lastInputAt", ${now} as "now"`
  const document = (key: Pick<SessionKey, "collection" | "document">) =>
    sql`workspace = ${workspace} and collection = ${key.collection} and document = ${key.document}`
  const mine = (key: SessionKey) => sql`${document(key)} and session = ${key.session}`
  const leaseKinds = sql`kind in ('edit', 'live')`
  /** A lease that blocks others: an edit or live row that has not expired and had input in the idle window. */
  const liveLease = sql`(${leaseKinds} and expires_at > ${now} and last_input_at > ${now} - ${timeouts.idle})`
  /** Another session of the document holds a live lease. The alias keeps the subquery apart from the updated row. */
  const otherHolds = (key: SessionKey) => sql`exists (
    select 1 from ${table} as other
    where other.workspace = ${workspace} and other.collection = ${key.collection} and other.document = ${key.document}
      and other.session <> ${key.session} and other.kind in ('edit', 'live')
      and other.expires_at > ${now} and other.last_input_at > ${now} - ${timeouts.idle}
  )`
  const select = (where: SQL, limit?: number) =>
    sql`select ${columns} from ${table} where ${where}${limit === undefined ? sql`` : sql` limit ${limit}`}`

  return {
    async report(input) {
      const key: SessionKey = { collection: input.collection, document: input.document, session: input.session }
      const presenceUntil = sql`${now} + ${timeouts.presence}`
      const statements: SQL[] = input.lease
        ? [sql`update ${table} set kind = 'view', acquired_at = null where ${mine(key)} and ${leaseKinds} and not ${liveLease}`]
        : []
      const kind = input.lease ? "view" : input.kind
      const holding = !input.lease && input.kind !== "view"
      const update = [
        sql`user_id = excluded.user_id`,
        sql`user_name = excluded.user_name`,
        sql`user_image = excluded.user_image`,
        sql`renewed_at = excluded.renewed_at`,
        ...(input.input ? [sql`last_input_at = excluded.last_input_at`] : []),
        ...(input.kind === "view" || !input.lease
          ? [
              sql`kind = ${input.kind}`,
              input.kind !== "view" ? sql`acquired_at = coalesce(${table}.acquired_at, excluded.renewed_at)` : sql`acquired_at = null`,
              sql`expires_at = excluded.expires_at`,
            ]
          : [sql`expires_at = ${greatest(sql`${table}.expires_at`, sql`excluded.expires_at`)}`]),
      ]
      statements.push(sql`insert into ${table} (workspace, collection, document, session, user_id, user_name, user_image, kind, acquired_at, renewed_at, expires_at, last_input_at)
        values (${workspace}, ${key.collection}, ${key.document}, ${key.session}, ${input.user.id}, ${input.user.name}, ${input.user.image}, ${kind},
          ${holding ? now : sql`null`}, ${now}, ${presenceUntil}, ${input.input ? now : sql`null`})
        on conflict (workspace, collection, document, session) do update set ${sql.join(update, sql`, `)}`)
      if (input.lease && input.kind !== "view") {
        if (input.takeover) {
          statements.push(sql`update ${table} set kind = 'view', acquired_at = null, expires_at = ${least(sql`expires_at`, presenceUntil)}
            where ${document(key)} and session <> ${key.session} and ${leaseKinds}`)
        }
        if (input.claim) {
          statements.push(sql`update ${table} set kind = ${input.kind}, acquired_at = case when ${liveLease} then acquired_at else ${now} end,
            expires_at = ${now} + ${timeouts.lease}, last_input_at = ${now}
            where ${mine(key)}${input.takeover ? sql`` : sql` and not ${otherHolds(key)}`}`)
        }
        else {
          statements.push(sql`update ${table} set expires_at = ${now} + ${timeouts.lease} where ${mine(key)} and ${leaseKinds}`)
        }
      }
      const sweep = sql`delete from ${table} where workspace = ${workspace} and expires_at < ${now} - 3600000`
      return (await atomic(JSON.stringify(["vitehub_content_sessions", workspace, key.collection, key.document]), [sweep, ...statements], select(sql`${document(key)} and expires_at > ${now}`))).map(sessionRow)
    },

    async release(key) {
      await all(sql`delete from ${table} where ${mine(key)}`)
    },

    async list(collection) {
      const filter = collection === undefined ? sql`` : sql` and collection = ${collection}`
      return (await all(select(sql`workspace = ${workspace}${filter} and expires_at > ${now}`))).map(sessionRow)
    },

    async holder(key) {
      const [row] = await all(select(sql`${document(key)} and session <> ${key.session} and ${liveLease}`, 1))
      return row === undefined ? undefined : sessionRow(row)
    },

    async renew(key) {
      await all(sql`update ${table} set expires_at = ${now} + ${timeouts.lease}, last_input_at = ${now} where ${mine(key)} and ${liveLease}`)
    },
  }
}
