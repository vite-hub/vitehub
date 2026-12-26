import * as drizzle from "drizzle-orm";
import * as v from "valibot";
import type { SQL } from "drizzle-orm";
import { envBridgeError } from "./bridge-error.ts";
import type { EnvAccessStore, EnvSecretMetadata, EnvSecretStore } from "./bridge.ts";
import { ViteHubError } from "@vite-hub/runtime";
import { importSealKey, sealedPayloadPattern, sealKeyId, sealWithKey, unsealWithKey } from "./seal.ts";
import type { SealKey } from "./seal.ts";

const sql = drizzle.sql;

/** A Drizzle SQLite database: libSQL or D1. */
export interface EnvDatabase {
  run(query: SQL): unknown;
  all(query: SQL): unknown[] | PromiseLike<unknown[]>;
}
/** A Drizzle Postgres database. Postgres is recognized by `execute`, the same way as in `@vite-hub/database`. */
export interface EnvPostgresDatabase {
  execute(query: SQL): unknown;
}
/** The databases that the Env store and the Connection store accept. */
export type EnvStoreDatabase = EnvDatabase | EnvPostgresDatabase;
function isPostgresDatabase(db: EnvStoreDatabase): db is EnvPostgresDatabase {
  return typeof Reflect.get(db, "execute") === "function";
}
/** One way to run SQL on either dialect. */
export interface EnvSqlRunner {
  /** `true` for a Postgres database. */
  postgres: boolean;
  /** Run a statement and return its rows, such as from `RETURNING`. */
  all(query: SQL): Promise<unknown[]>;
  run(query: SQL): Promise<void>;
  /**
   * Run `CREATE ... IF NOT EXISTS` statements in order. D1 and libSQL get several statements in one batch: one round
   * trip and one transaction. A sync SQLite driver runs them one by one, so earlier statements stay when a later one
   * fails. Postgres fails when two connections create the same table together, so it also runs them one by one and
   * retries each once.
   */
  define(...queries: SQL[]): Promise<void>;
}
function isLazyQuery(statement: unknown): boolean {
  return typeof statement === "object" && statement !== null && "then" in statement;
}
/** Wraps a Drizzle SQLite or Postgres database in one `run` and `all` pair. */
export function envSqlRunner(db: EnvStoreDatabase): EnvSqlRunner {
  let runner: EnvSqlRunner | undefined;
  const resolve = () => runner ??= resolveSqlRunner(db);
  return {
    get postgres() { return resolve().postgres; },
    all: async (query) => resolve().all(query),
    run: async (query) => resolve().run(query),
    define: async (...queries) => resolve().define(...queries),
  };
}
function resolveSqlRunner(db: EnvStoreDatabase): EnvSqlRunner {
  if (isPostgresDatabase(db)) {
    const all = async (query: SQL): Promise<unknown[]> => {
      const result = await db.execute(query);
      if (Array.isArray(result)) return result;
      const rows = typeof result === "object" && result !== null && "rows" in result ? result.rows : undefined;
      return Array.isArray(rows) ? rows : [];
    };
    const run = async (query: SQL) => void (await all(query));
    return {
      postgres: true,
      all,
      run,
      async define(...queries) {
        for (const query of queries) await run(query).catch(() => run(query));
      },
    };
  }
  return {
    postgres: false,
    all: async (query) => await db.all(query),
    run: async (query) => void (await db.run(query)),
    async define(...queries) {
      const batch: unknown = Reflect.get(db, "batch");
      if (typeof batch !== "function" || queries.length === 1) {
        for (const query of queries) await db.run(query);
        return;
      }
      const statements = queries.map((query) => db.run(query));
      const syncDriverAlreadyRan = !statements.every(isLazyQuery);
      if (!syncDriverAlreadyRan) await Reflect.apply(batch, db, [statements]);
    },
  };
}
export interface DatabaseEnvStore {
  /** SQL predicate for atomically updating related records at a secret revision. */
  revisionCondition(key: string, revision: string | null): Promise<SQL>;
  /** The keys of the namespace with their metadata, by key. It never reads a value. */
  list(): Promise<(EnvSecretMetadata & { key: string })[]>;
  /** Delete a key. Returns `false` when the namespace has no such key. Activity and grants stay. */
  remove(key: string): Promise<boolean>;
  /**
   * Re-encrypts every value of the namespace that another key sealed with the current key, the first of
   * `encryptionKeys`. Revisions stay the same. A value that a write replaces during the rotation keeps the new write.
   */
  rotate(): Promise<EnvStoreRotation>;
  secrets: EnvSecretStore;
  access: EnvAccessStore;
}
/** The result of `DatabaseEnvStore.rotate()`. */
export interface EnvStoreRotation {
  /** Values re-encrypted with the current key. */
  rotated: number;
  /** Values that the current key already sealed, or that a concurrent write replaced. */
  skipped: number;
}
const storedPayloadPattern = new RegExp(`^(?:v2:[a-f0-9]{16}:)?${sealedPayloadPattern.source.slice(1, -1)}$`);
const identifier = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(512),
  // eslint-disable-next-line no-control-regex
  v.regex(/^[^\u0000-\u001f]+$/),
);
const actor = v.object({ id: identifier, kind: v.picklist(["user", "agent", "service"]) });
const permission = v.picklist(["inspect", "preview", "replace", "use"]);
const timestamp = v.pipe(v.string(), v.isoTimestamp());
const activity = v.object({
  id: identifier,
  operationId: identifier,
  timestamp,
  actor,
  key: identifier,
  action: v.picklist(["inspect", "preview", "replace", "remove", "resolve", "use", "grant", "revoke"]),
  outcome: v.picklist(["started", "succeeded", "failed", "denied"]),
  revision: v.optional(identifier),
  operation: v.optional(identifier),
  target: v.optional(actor),
  permissions: v.optional(v.array(permission)),
  traceId: v.optional(v.string()),
  invocationId: v.optional(v.string()),
});
const grant = v.object({
  actor,
  key: identifier,
  permissions: v.pipe(v.array(permission), v.minLength(1)),
});
const secretRow = v.object({
  payload: v.pipe(v.string(), v.regex(storedPayloadPattern)),
  revision: identifier,
  updated_at: timestamp,
  preview: v.nullable(v.string()),
});
const activityRow = v.object({ payload: v.string(), id: identifier });
const grantRow = v.object({
  payload: v.string(),
  actor_kind: v.picklist(["user", "agent", "service"]),
  actor_id: identifier,
});
const revisionRow = v.object({ revision: identifier });
const listRow = v.object({ key: identifier, revision: identifier, updated_at: timestamp, preview: v.nullable(v.string()) });
const namespaceRow = v.object({ namespace: v.string() });

/** `CREATE ... IF NOT EXISTS` statements for the Env store tables and indexes. */
export function envTableStatements(db: Pick<EnvSqlRunner, "postgres">): SQL[] {
  const sequence = db.postgres ? "BIGSERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";
  return [
    sql`CREATE TABLE IF NOT EXISTS vitehub_env_secrets (namespace TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL, revision TEXT NOT NULL, updated_at TEXT NOT NULL, preview TEXT, PRIMARY KEY (namespace, key))`,
    sql`CREATE TABLE IF NOT EXISTS vitehub_env_activity (sequence ${sql.raw(sequence)}, namespace TEXT NOT NULL, key TEXT NOT NULL, id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_env_activity_key ON vitehub_env_activity (namespace, key, sequence)`,
    sql`CREATE TABLE IF NOT EXISTS vitehub_env_grants (namespace TEXT NOT NULL, key TEXT NOT NULL, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (namespace, key, actor_kind, actor_id))`,
  ];
}

async function createEnvTables(db: EnvSqlRunner): Promise<void> {
  await db.define(...envTableStatements(db));
}

/**
 * The namespaces that start with `prefix` and hold at least one key, in text order. A Console that keeps one namespace
 * for each project and stage, such as `<project>:production`, finds the stages of a project with it.
 */
export async function listDatabaseEnvNamespaces(database: EnvStoreDatabase, prefix: string): Promise<string[]> {
  const db = envSqlRunner(database);
  await createEnvTables(db);
  const rows = await db.all(
    sql`SELECT DISTINCT namespace FROM vitehub_env_secrets WHERE substr(namespace, 1, ${prefix.length}) = ${prefix} ORDER BY namespace`,
  );
  return rows.map((row) => v.parse(namespaceRow, row).namespace);
}

const rotationRow = v.object({
  key: identifier,
  payload: v.pipe(v.string(), v.regex(storedPayloadPattern)),
  revision: identifier,
});
interface StoreKey {
  id: string;
  key: SealKey;
}

function parseStoredJson(payload: string): unknown {
  try {
    return JSON.parse(payload);
  } catch {
    throw envBridgeError("invalid");
  }
}

/**
 * Persistent encrypted values, activity, and grants on a ViteHub SQLite/Drizzle database.
 * `encryptionKeys` is the keyring: the current 32-byte key first, then previous keys that still decrypt older values.
 */
export function createDatabaseEnvStore(options: {
  db: EnvStoreDatabase;
  encryptionKeys: readonly Uint8Array[];
  /** Custom schema initializer when a caller creates the Env tables inside a combined DDL batch. */
  initialize?: () => Promise<void>;
  namespace?: string;
  previews?: boolean;
}): DatabaseEnvStore {
  if (!options.encryptionKeys.length || options.encryptionKeys.some((key) => key.byteLength !== 32))
    throw envBridgeError("invalid");
  const namespace = options.namespace ?? "default";
  const db = envSqlRunner(options.db);
  let keyring: Promise<StoreKey[]> | undefined;
  const keys = () =>
    (keyring ??= Promise.all(
      options.encryptionKeys.map(async (key) => ({ id: await sealKeyId(key), key: await importSealKey(key) })),
    ));
  async function seal(key: string, revision: string, value: string): Promise<string> {
    const [current] = await keys();
    return `v2:${current!.id}:${await sealWithKey(current!.key, aad(key, revision), value)}`;
  }
  async function unseal(key: string, revision: string, payload: string): Promise<string> {
    const additionalData = aad(key, revision);
    if (payload.startsWith("v2:")) {
      const id = payload.slice(3, 19);
      const match = (await keys()).find((candidate) => candidate.id === id);
      if (!match)
        throw new ViteHubError(
          "SEAL_INVALID",
          `No configured encryption key has the key id ${id}. Add the key that sealed this value to the keyring.`,
        );
      return await unsealWithKey(match.key, additionalData, payload.slice(20));
    }
    let failure: unknown;
    for (const candidate of await keys()) {
      try {
        return await unsealWithKey(candidate.key, additionalData, payload);
      } catch (error) {
        failure ??= error;
      }
    }
    throw failure;
  }
  let ready: Promise<void> | undefined;
  const initialize = options.initialize ?? (() =>
    (ready ??= createEnvTables(db).catch((error: unknown) => {
      ready = undefined;
      throw error;
    })));
  async function row(key: string): Promise<v.InferOutput<typeof secretRow> | undefined> {
    await initialize();
    const stored = (
      await db.all(
        sql`SELECT payload, revision, updated_at, preview FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key}`,
      )
    )[0];
    return stored === undefined ? undefined : v.parse(secretRow, stored);
  }
  function aad(key: string, revision: string): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(JSON.stringify([namespace, key, revision]));
  }
  return {
    async rotate() {
      await initialize();
      const [current] = await keys();
      const rows = await db.all(
        sql`SELECT key, payload, revision FROM vitehub_env_secrets WHERE namespace = ${namespace} ORDER BY key`,
      );
      let rotated = 0;
      let skipped = 0;
      for (const row of rows) {
        const stored = v.parse(rotationRow, row);
        if (stored.payload.startsWith(`v2:${current!.id}:`)) {
          skipped++;
          continue;
        }
        const value = await unseal(stored.key, stored.revision, stored.payload);
        const payload = await seal(stored.key, stored.revision, value);
        const written = await db.all(
          sql`UPDATE vitehub_env_secrets SET payload = ${payload} WHERE namespace = ${namespace} AND key = ${stored.key} AND revision = ${stored.revision} AND payload = ${stored.payload} RETURNING key`,
        );
        if (written.length) rotated++;
        else skipped++;
      }
      return { rotated, skipped };
    },
    async revisionCondition(key, revision) {
      await initialize();
      return revision === null
        ? sql`NOT EXISTS (SELECT 1 FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key})`
        : sql`EXISTS (SELECT 1 FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key} AND revision = ${revision})`;
    },
    async list() {
      await initialize();
      const rows = await db.all(
        sql`SELECT key, revision, updated_at, preview FROM vitehub_env_secrets WHERE namespace = ${namespace} ORDER BY key`,
      );
      return rows.map((row) => {
        const stored = v.parse(listRow, row);
        return {
          key: stored.key,
          revision: stored.revision,
          updatedAt: stored.updated_at,
          ...(stored.preview ? { preview: stored.preview } : {}),
        };
      });
    },
    async remove(key) {
      await initialize();
      const removed = await db.all(
        sql`DELETE FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key} RETURNING revision`,
      );
      return removed.length > 0;
    },
    secrets: {
      async inspect(key) {
        const stored = await row(key);
        return stored
          ? {
              revision: stored.revision,
              updatedAt: stored.updated_at,
              ...(stored.preview ? { preview: stored.preview } : {}),
            }
          : undefined;
      },
      async read(key) {
        const stored = await row(key);
        if (!stored) return;
        const value = await unseal(key, stored.revision, stored.payload);
        return { value, revision: stored.revision };
      },
      async replace({ key, value, expectedRevision }) {
        await initialize();
        const revision = crypto.randomUUID();
        const updatedAt = new Date().toISOString();
        const payload = await seal(key, revision, value);
        const preview =
          options.previews && value.length > 12 && /^[A-Za-z0-9_.-]+$/.test(value)
            ? `${value.slice(0, 4)}••••${value.slice(-4)}`
            : null;
        const written =
          expectedRevision === null
            ? await db.all(
                sql`INSERT INTO vitehub_env_secrets (namespace, key, payload, revision, updated_at, preview) VALUES (${namespace}, ${key}, ${payload}, ${revision}, ${updatedAt}, ${preview}) ON CONFLICT (namespace, key) DO NOTHING RETURNING revision`,
              )
            : await db.all(
                sql`UPDATE vitehub_env_secrets SET payload = ${payload}, revision = ${revision}, updated_at = ${updatedAt}, preview = ${preview} WHERE namespace = ${namespace} AND key = ${key} AND revision = ${expectedRevision} RETURNING revision`,
              );
        if (!written.length) throw envBridgeError("conflict");
        if (written.length !== 1 || v.parse(revisionRow, written[0]).revision !== revision)
          throw envBridgeError("invalid");
        return {
          revision,
          updatedAt,
          activation: "next-resolution",
          ...(preview ? { preview } : {}),
        };
      },
    },
    access: {
      async append(event) {
        await initialize();
        await db.run(
          sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES (${namespace}, ${event.key}, ${event.id}, ${JSON.stringify(event)})`,
        );
      },
      async activity({ key, before, limit }) {
        await initialize();
        const rows = await db.all(
          sql`SELECT payload, id FROM vitehub_env_activity WHERE namespace = ${namespace} AND key = ${key} ${before ? sql`AND sequence < (SELECT sequence FROM vitehub_env_activity WHERE id = ${before} AND namespace = ${namespace} AND key = ${key})` : sql``} ORDER BY sequence DESC LIMIT ${Math.min(Math.max(limit, 1), 100)}`,
        );
        return rows.map((row) => {
          const stored = v.parse(activityRow, row);
          const event = v.parse(activity, parseStoredJson(stored.payload));
          if (event.key !== key || event.id !== stored.id) throw envBridgeError("invalid");
          return event;
        });
      },
      async grants(key) {
        await initialize();
        const rows = await db.all(
          sql`SELECT payload, actor_kind, actor_id FROM vitehub_env_grants WHERE namespace = ${namespace} AND key = ${key} ORDER BY actor_kind, actor_id`,
        );
        return rows.map((row) => {
          const stored = v.parse(grantRow, row);
          const access = v.parse(grant, parseStoredJson(stored.payload));
          if (
            access.key !== key ||
            access.actor.kind !== stored.actor_kind ||
            access.actor.id !== stored.actor_id
          )
            throw envBridgeError("invalid");
          return access;
        });
      },
      async setGrant(grant) {
        await initialize();
        await db.run(
          sql`INSERT INTO vitehub_env_grants (namespace, key, actor_kind, actor_id, payload) VALUES (${namespace}, ${grant.key}, ${grant.actor.kind}, ${grant.actor.id}, ${JSON.stringify(grant)}) ON CONFLICT (namespace, key, actor_kind, actor_id) DO UPDATE SET payload = excluded.payload`,
        );
      },
      async revokeGrant(actor, key) {
        await initialize();
        await db.run(
          sql`DELETE FROM vitehub_env_grants WHERE namespace = ${namespace} AND key = ${key} AND actor_kind = ${actor.kind} AND actor_id = ${actor.id}`,
        );
      },
    },
  };
}
