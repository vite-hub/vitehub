import * as drizzle from "drizzle-orm";
import * as v from "valibot";
import type { SQL } from "drizzle-orm";
import { envBridgeError } from "./bridge-error.ts";
import type { EnvAccessStore, EnvActivity, EnvGrant, EnvSecretMetadata, EnvSecretStore } from "./bridge.ts";
import {
  isLazySqlQuery,
  registerBatchedAuditRead,
  registerBatchedMultiRead,
  registerSecretJoinRead,
  type BatchedSecretOutcome,
} from "./internal/bridge-fast-path.ts";
import { ViteHubError } from "@vite-hub/runtime";
import { importSealKey, sealedPayloadPattern, sealKeyId, sealWithKey, unsealWithKey } from "./seal.ts";
import type { SealKey } from "./seal.ts";

const sql = drizzle.sql;
const encoder = new TextEncoder();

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
/** A statement in `EnvSqlRunner.batch()`. */
export type EnvSqlBatchStatement =
  | { readonly kind: "run"; readonly query: SQL }
  | { readonly kind: "all"; readonly query: SQL };
/** One way to run SQL on either dialect. */
export interface EnvSqlRunner {
  /** `true` for a Postgres database. */
  postgres: boolean;
  /** Run a statement and return its rows, such as from `RETURNING`. */
  all(query: SQL): Promise<unknown[]>;
  run(query: SQL): Promise<void>;
  /**
   * Run statements in order, using a single atomic database batch on drivers that support lazy batching (such as D1
   * and libSQL) and falling back sequentially on Postgres, sync SQLite, and custom stores.
   */
  batch(statements: readonly EnvSqlBatchStatement[]): Promise<unknown[][]>;
  /**
   * Run `CREATE ... IF NOT EXISTS` statements in order. D1 and libSQL get several statements in one batch: one round
   * trip and one transaction. A sync SQLite driver runs them one by one, so earlier statements stay when a later one
   * fails. Postgres fails when two connections create the same table together, so it also runs them one by one and
   * retries each once.
   */
  define(...queries: SQL[]): Promise<void>;
}
/** Wraps a Drizzle SQLite or Postgres database in one `run` and `all` pair. */
export function envSqlRunner(db: EnvStoreDatabase): EnvSqlRunner {
  let runner: EnvSqlRunner | undefined;
  const resolve = () => runner ??= resolveSqlRunner(db);
  return {
    get postgres() { return resolve().postgres; },
    all: async (query) => resolve().all(query),
    run: async (query) => resolve().run(query),
    batch: async (statements) => resolve().batch(statements),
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
      async batch(statements) {
        const results: unknown[][] = [];
        for (const step of statements) {
          if (step.kind === "all") results.push(await all(step.query));
          else {
            await run(step.query);
            results.push([]);
          }
        }
        return results;
      },
      async define(...queries) {
        for (const query of queries) await run(query).catch(() => run(query));
      },
    };
  }
  return {
    postgres: false,
    all: async (query) => await db.all(query),
    run: async (query) => void (await db.run(query)),
    async batch(statements) {
      if (!statements.length) return [];
      const batchFn: unknown = Reflect.get(db, "batch");
      if (typeof batchFn !== "function" || statements.length === 1) {
        const results: unknown[][] = [];
        for (const step of statements) {
          if (step.kind === "all") {
            const rows = await db.all(step.query);
            results.push(Array.isArray(rows) ? rows : []);
          } else {
            await db.run(step.query);
            results.push([]);
          }
        }
        return results;
      }
      const prepared: unknown[] = [];
      for (let index = 0; index < statements.length; index++) {
        const step = statements[index]!;
        const statement = step.kind === "all" ? db.all(step.query) : db.run(step.query);
        if (!isLazySqlQuery(statement)) {
          const results: unknown[][] = [];
          for (let previous = 0; previous < index; previous++) {
            const prevResult: unknown = await prepared[previous];
            results.push(statements[previous]!.kind === "all" && Array.isArray(prevResult) ? prevResult : []);
          }
          const current: unknown = await statement;
          results.push(step.kind === "all" && Array.isArray(current) ? current : []);
          for (let remaining = index + 1; remaining < statements.length; remaining++) {
            const next = statements[remaining]!;
            if (next.kind === "all") {
              const rows = await db.all(next.query);
              results.push(Array.isArray(rows) ? rows : []);
            } else {
              await db.run(next.query);
              results.push([]);
            }
          }
          return results;
        }
        prepared.push(statement);
      }
      const raw: unknown = await Reflect.apply(batchFn, db, [prepared]);
      const items = Array.isArray(raw) ? raw : [];
      return statements.map((step, index) => {
        if (step.kind !== "all") return [];
        const rows: unknown = items[index];
        return Array.isArray(rows) ? rows : [];
      });
    },
    async define(...queries) {
      await this.batch(queries.map((query) => ({ kind: "run", query })));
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
  const sequence = db.postgres ? "BIGSERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY";
  const statements: SQL[] = [
    sql`CREATE TABLE IF NOT EXISTS vitehub_env_secrets (namespace TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL, revision TEXT NOT NULL, updated_at TEXT NOT NULL, preview TEXT, PRIMARY KEY (namespace, key))`,
    sql`CREATE TABLE IF NOT EXISTS vitehub_env_activity (sequence ${sql.raw(sequence)}, namespace TEXT NOT NULL, key TEXT NOT NULL, id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_env_activity_key ON vitehub_env_activity (namespace, key, sequence)`,
    sql`CREATE TABLE IF NOT EXISTS vitehub_env_grants (namespace TEXT NOT NULL, key TEXT NOT NULL, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (namespace, key, actor_kind, actor_id))`,
  ];
  if (db.postgres) {
    statements.push(
      sql`CREATE INDEX IF NOT EXISTS vitehub_env_secrets_namespace_c ON vitehub_env_secrets (namespace COLLATE "C")`,
    );
  }
  return statements;
}

const envTablesReady = new WeakMap<EnvStoreDatabase, Promise<void>>();

function createEnvTables(database: EnvStoreDatabase, db: EnvSqlRunner): Promise<void> {
  const existing = envTablesReady.get(database);
  if (existing) return existing;
  const pending = (async () => {
    await db.define(...envTableStatements(db));
  })().catch((error: unknown) => {
    if (envTablesReady.get(database) === pending) envTablesReady.delete(database);
    throw error;
  });
  envTablesReady.set(database, pending);
  return pending;
}

function prefixUpperBound(
  prefix: string,
): { kind: "all" } | { kind: "fallback" } | { kind: "ge" } | { kind: "range"; upper: string } {
  if (!prefix) return { kind: "all" };
  const points: number[] = [];
  for (let index = 0; index < prefix.length; ) {
    const code = prefix.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = prefix.charCodeAt(index + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        points.push(((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000);
        index += 2;
        continue;
      }
      return { kind: "fallback" };
    }
    if (code >= 0xdc00 && code <= 0xdfff) return { kind: "fallback" };
    points.push(code);
    index += 1;
  }
  for (let index = points.length - 1; index >= 0; index--) {
    const point = points[index]!;
    if (point < 0x10ffff) {
      const next = point === 0xd7ff ? 0xe000 : point + 1;
      return { kind: "range", upper: String.fromCodePoint(...points.slice(0, index), next) };
    }
  }
  return { kind: "ge" };
}

/**
 * The namespaces that start with `prefix` and hold at least one key, in text order. A Console that keeps one namespace
 * for each project and stage, such as `<project>:production`, finds the stages of a project with it.
 */
export async function listDatabaseEnvNamespaces(database: EnvStoreDatabase, prefix: string): Promise<string[]> {
  const db = envSqlRunner(database);
  await createEnvTables(database, db);
  const bound = prefixUpperBound(prefix);
  const rows = db.postgres
    ? bound.kind === "all"
      ? await db.all(
          sql`SELECT DISTINCT namespace COLLATE "C" AS namespace FROM vitehub_env_secrets ORDER BY namespace COLLATE "C"`,
        )
      : bound.kind === "range"
        ? await db.all(
            sql`SELECT DISTINCT namespace COLLATE "C" AS namespace FROM vitehub_env_secrets WHERE namespace COLLATE "C" >= ${prefix} AND namespace COLLATE "C" < ${bound.upper} ORDER BY namespace COLLATE "C"`,
          )
        : bound.kind === "ge"
          ? await db.all(
              sql`SELECT DISTINCT namespace COLLATE "C" AS namespace FROM vitehub_env_secrets WHERE namespace COLLATE "C" >= ${prefix} ORDER BY namespace COLLATE "C"`,
            )
          : await db.all(
              sql`SELECT DISTINCT namespace COLLATE "C" AS namespace FROM vitehub_env_secrets WHERE substr(namespace, 1, ${prefix.length}) = ${prefix} ORDER BY namespace COLLATE "C"`,
            )
    : bound.kind === "all"
      ? await db.all(sql`SELECT DISTINCT namespace FROM vitehub_env_secrets ORDER BY namespace`)
      : bound.kind === "range"
        ? await db.all(
            sql`SELECT DISTINCT namespace FROM vitehub_env_secrets WHERE namespace >= ${prefix} AND namespace < ${bound.upper} ORDER BY namespace`,
          )
        : bound.kind === "ge"
          ? await db.all(
              sql`SELECT DISTINCT namespace FROM vitehub_env_secrets WHERE namespace >= ${prefix} ORDER BY namespace`,
            )
          : await db.all(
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

function isIdentifierString(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) <= 0x1f) return false;
  }
  return true;
}

function isLowerHexRange(value: string, start: number, end: number): boolean {
  for (let index = start; index < end; index++) {
    const code = value.charCodeAt(index);
    if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102))) return false;
  }
  return true;
}

const MAX_SECRET_CACHE_ENTRIES = 64;
const D1_MAX_PARAMS = 90;
const POSTGRES_MAX_PARAMS = 1000;
const D1_MAX_ACTIVITY_ROWS = 20;
const POSTGRES_MAX_ACTIVITY_ROWS = 250;
const CACHED_SECRET_PARAMS_PER_KEY = 4;
const ROTATE_CRYPTO_CONCURRENCY = 16;
const ROTATE_BATCH_MAX_STATEMENTS = 50;
const ROTATE_POSTGRES_BATCH_MAX_ROWS = 500;
const ROTATE_BATCH_MAX_BYTES = 512 * 1024;

interface CachedSecret {
  readonly revision: string;
  readonly value: string;
  readonly payload: string;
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
  const secretCache = new Map<string, CachedSecret>();
  function setCachedSecret(key: string, entry: CachedSecret): void {
    secretCache.delete(key);
    secretCache.set(key, entry);
    if (secretCache.size > MAX_SECRET_CACHE_ENTRIES) {
      const oldest = secretCache.keys().next().value;
      if (oldest !== undefined) secretCache.delete(oldest);
    }
  }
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
      if (payload.length < 77 || payload.charCodeAt(19) !== 58 || !isLowerHexRange(payload, 3, 19)) {
        throw new ViteHubError("SEAL_INVALID", "Invalid sealed value or key.");
      }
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
  const initialize = options.initialize ?? (() => createEnvTables(options.db, db));
  async function row(key: string): Promise<v.InferOutput<typeof secretRow> | undefined> {
    await initialize();
    const stored = (
      await db.all(
        sql`SELECT payload, revision, updated_at, preview FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key}`,
      )
    )[0];
    return stored === undefined ? undefined : v.parse(secretRow, stored);
  }
  function buildSingleSecretSelect(key: string, cached: CachedSecret | undefined): SQL {
    if (!cached) {
      return sql`SELECT payload, revision FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key}`;
    }
    return sql`SELECT revision, CASE WHEN revision = ${cached.revision} AND payload = ${cached.payload} THEN NULL ELSE payload END AS payload FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key}`;
  }
  function buildMultiSecretSelectQueries(distinctKeys: readonly string[]): {
    queries: SQL[];
    cachedSnapshot: Map<string, CachedSecret>;
  } {
    const maxParams = db.postgres ? POSTGRES_MAX_PARAMS : D1_MAX_PARAMS;
    const cachedSnapshot = new Map<string, CachedSecret>();
    const chunks: string[][] = [];
    let current: string[] = [];
    let params = 1;
    for (const key of distinctKeys) {
      const cached = secretCache.get(key);
      if (cached) cachedSnapshot.set(key, cached);
      const cost = cached ? CACHED_SECRET_PARAMS_PER_KEY : 1;
      if (current.length > 0 && params + cost > maxParams) {
        chunks.push(current);
        current = [];
        params = 1;
      }
      current.push(key);
      params += cost;
    }
    if (current.length > 0) chunks.push(current);
    const queries = chunks.map((chunk) => {
      const inList = sql.join(
        chunk.map((key) => sql`${key}`),
        sql`, `,
      );
      const cachedEntries: Array<readonly [string, CachedSecret]> = [];
      for (const key of chunk) {
        const cached = cachedSnapshot.get(key);
        if (cached) cachedEntries.push([key, cached]);
      }
      if (!cachedEntries.length) {
        return sql`SELECT key, payload, revision FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key IN (${inList})`;
      }
      const cases = sql.join(
        cachedEntries.map(([key, cached]) =>
          sql`WHEN key = ${key} AND revision = ${cached.revision} AND payload = ${cached.payload} THEN NULL`,
        ),
        sql` `,
      );
      return sql`SELECT key, revision, CASE ${cases} ELSE payload END AS payload FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key IN (${inList})`;
    });
    return { queries, cachedSnapshot };
  }
  function buildActivityInsertQueries(events: readonly EnvActivity[]): SQL[] {
    const maxRows = db.postgres ? POSTGRES_MAX_ACTIVITY_ROWS : D1_MAX_ACTIVITY_ROWS;
    const queries: SQL[] = [];
    for (let start = 0; start < events.length; start += maxRows) {
      const chunk = events.slice(start, start + maxRows);
      const values = sql.join(
        chunk.map(
          (event) => sql`(${namespace}, ${event.key}, ${event.id}, ${JSON.stringify(event)})`,
        ),
        sql`, `,
      );
      queries.push(
        sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES ${values}`,
      );
    }
    return queries;
  }
  function parseGrantRow(key: string, storedRow: unknown): EnvGrant {
    const stored = v.parse(grantRow, storedRow);
    const parsed = v.parse(grant, parseStoredJson(stored.payload));
    if (
      parsed.key !== key ||
      parsed.actor.kind !== stored.actor_kind ||
      parsed.actor.id !== stored.actor_id
    )
      throw envBridgeError("invalid");
    return parsed;
  }
  async function readSecretFromRow(
    key: string,
    stored: unknown,
    cached?: CachedSecret,
  ): Promise<{ value: string; revision: string } | undefined> {
    if (stored === undefined) {
      secretCache.delete(key);
      return undefined;
    }
    if (typeof stored !== "object" || stored === null) {
      secretCache.delete(key);
      throw envBridgeError("invalid");
    }
    const payload: unknown = Reflect.get(stored, "payload");
    const revision: unknown = Reflect.get(stored, "revision");
    if (!isIdentifierString(revision)) {
      secretCache.delete(key);
      throw envBridgeError("invalid");
    }
    if (payload === null) {
      if (cached && revision === cached.revision) {
        setCachedSecret(key, cached);
        return { value: cached.value, revision: cached.revision };
      }
      secretCache.delete(key);
      throw envBridgeError("invalid");
    }
    if (typeof payload !== "string") {
      secretCache.delete(key);
      throw envBridgeError("invalid");
    }
    try {
      const value = await unseal(key, revision, payload);
      setCachedSecret(key, {
        revision,
        value,
        payload,
      });
      return { value, revision };
    } catch (error) {
      secretCache.delete(key);
      throw error;
    }
  }
  async function unsealBatchRows(
    distinctKeys: readonly string[],
    rows: readonly unknown[],
    cachedSnapshot: ReadonlyMap<string, CachedSecret>,
  ): Promise<ReadonlyMap<string, BatchedSecretOutcome>> {
    const rowByKey = new Map<string, unknown>();
    for (const storedRow of rows) {
      if (typeof storedRow === "object" && storedRow !== null) {
        const rowKey: unknown = Reflect.get(storedRow, "key");
        if (typeof rowKey === "string") rowByKey.set(rowKey, storedRow);
      }
    }
    const settled = await Promise.all(
      distinctKeys.map(async (key): Promise<readonly [string, BatchedSecretOutcome]> => {
        try {
          const secret = await readSecretFromRow(key, rowByKey.get(key), cachedSnapshot.get(key));
          return [key, { ok: true, secret }];
        } catch (error) {
          return [key, { ok: false, error }];
        }
      }),
    );
    return new Map(settled);
  }
  function aad(key: string, revision: string): Uint8Array<ArrayBuffer> {
    return encoder.encode(JSON.stringify([namespace, key, revision]));
  }
  const secrets: EnvSecretStore = {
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
      await initialize();
      const cached = secretCache.get(key);
      const stored = (await db.all(buildSingleSecretSelect(key, cached)))[0];
      return await readSecretFromRow(key, stored, cached);
    },
    async replace({ key, value, expectedRevision }) {
      secretCache.delete(key);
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
      secretCache.delete(key);
      return {
        revision,
        updatedAt,
        activation: "next-resolution",
        ...(preview ? { preview } : {}),
      };
    },
  };
  const access: EnvAccessStore = {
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
      return rows.map((storedRow) => parseGrantRow(key, storedRow));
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
  };
  registerSecretJoinRead(secrets.read, {
    prepareJoinRead(key) {
      const cached = secretCache.get(key);
      const payloadExpr = cached
        ? sql`CASE WHEN e.revision = ${cached.revision} AND e.payload = ${cached.payload} THEN NULL ELSE e.payload END`
        : sql`e.payload`;
      return {
        payloadExpr,
        decode: (stored) => readSecretFromRow(key, stored, cached),
      };
    },
  });
  registerBatchedAuditRead(secrets.read, access.append, async (event, key) => {
    const driver = options.db;
    if (isPostgresDatabase(driver)) return undefined;
    const batch: unknown = Reflect.get(driver, "batch");
    if (typeof batch !== "function") return undefined;
    await initialize();
    const cached = secretCache.get(key);
    const insert = driver.run(
      sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES (${namespace}, ${event.key}, ${event.id}, ${JSON.stringify(event)})`,
    );
    if (!isLazySqlQuery(insert)) {
      await insert;
      return () => secrets.read(key);
    }
    const select = driver.all(buildSingleSecretSelect(key, cached));
    if (!isLazySqlQuery(select)) {
      const result = await Promise.allSettled([insert, select]);
      if (result[0].status === "rejected") throw result[0].reason;
      return async () => {
        if (result[1].status === "rejected") throw result[1].reason;
        return readSecretFromRow(key, result[1].value[0], cached);
      };
    }
    const result: unknown = await Reflect.apply(batch, driver, [[insert, select]]);
    const rows: unknown = Array.isArray(result) ? result[1] : undefined;
    return () => readSecretFromRow(key, Array.isArray(rows) ? rows[0] : undefined, cached);
  });
  registerBatchedMultiRead(secrets.read, access.append, access.grants, {
    async grants(distinctKeys) {
      await initialize();
      const maxKeys = (db.postgres ? POSTGRES_MAX_PARAMS : D1_MAX_PARAMS) - 1;
      const statements: EnvSqlBatchStatement[] = [];
      for (let start = 0; start < distinctKeys.length; start += maxKeys) {
        const chunk = distinctKeys.slice(start, start + maxKeys);
        const inList = sql.join(
          chunk.map((key) => sql`${key}`),
          sql`, `,
        );
        statements.push({
          kind: "all",
          query: sql`SELECT key, payload, actor_kind, actor_id FROM vitehub_env_grants WHERE namespace = ${namespace} AND key IN (${inList}) ORDER BY key, actor_kind, actor_id`,
        });
      }
      const chunks = await db.batch(statements);
      const rowsByKey = new Map<string, unknown[]>();
      for (const rows of chunks) {
        for (const storedRow of rows) {
          if (typeof storedRow === "object" && storedRow !== null) {
            const rowKey: unknown = Reflect.get(storedRow, "key");
            if (typeof rowKey === "string") {
              let bucket = rowsByKey.get(rowKey);
              if (!bucket) {
                bucket = [];
                rowsByKey.set(rowKey, bucket);
              }
              bucket.push(storedRow);
            }
          }
        }
      }
      const loaders = new Map<string, () => readonly EnvGrant[]>();
      for (const key of distinctKeys) {
        const keyRows = rowsByKey.get(key);
        loaders.set(key, () => (keyRows ? keyRows.map((storedRow) => parseGrantRow(key, storedRow)) : []));
      }
      return loaders;
    },
    async readMany(events, distinctKeys) {
      await initialize();
      const insertQueries = buildActivityInsertQueries(events);
      const { queries: selectQueries, cachedSnapshot } = buildMultiSecretSelectQueries(distinctKeys);
      const driver = options.db;
      if (!isPostgresDatabase(driver)) {
        const batchFn: unknown = Reflect.get(driver, "batch");
        if (typeof batchFn === "function") {
          const preparedInserts: unknown[] = [];
          let insertsLazy = true;
          for (let index = 0; index < insertQueries.length; index++) {
            const stmt = driver.run(insertQueries[index]!);
            if (!isLazySqlQuery(stmt)) {
              insertsLazy = false;
              for (let prev = 0; prev < index; prev++) await preparedInserts[prev];
              await stmt;
              for (let rest = index + 1; rest < insertQueries.length; rest++) {
                await driver.run(insertQueries[rest]!);
              }
              break;
            }
            preparedInserts.push(stmt);
          }
          if (insertsLazy) {
            const preparedSelects: unknown[] = [];
            for (let index = 0; index < selectQueries.length; index++) {
              const stmt = driver.all(selectQueries[index]!);
              if (!isLazySqlQuery(stmt)) {
                const insertSettled = await Promise.allSettled(preparedInserts);
                const selectSettled = await Promise.allSettled([...preparedSelects, stmt]);
                for (const settled of insertSettled) {
                  if (settled.status === "rejected") throw settled.reason;
                }
                return async () => {
                  const allRows: unknown[] = [];
                  for (const settled of selectSettled) {
                    if (settled.status === "rejected") throw settled.reason;
                    if (Array.isArray(settled.value)) allRows.push(...settled.value);
                  }
                  for (let rest = index + 1; rest < selectQueries.length; rest++) {
                    allRows.push(...(await db.all(selectQueries[rest]!)));
                  }
                  return await unsealBatchRows(distinctKeys, allRows, cachedSnapshot);
                };
              }
              preparedSelects.push(stmt);
            }
            const raw: unknown = await Reflect.apply(batchFn, driver, [
              [...preparedInserts, ...preparedSelects],
            ]);
            const items = Array.isArray(raw) ? raw : [];
            const allRows: unknown[] = [];
            for (
              let offset = preparedInserts.length;
              offset < preparedInserts.length + preparedSelects.length;
              offset++
            ) {
              const rows: unknown = items[offset];
              if (Array.isArray(rows)) allRows.push(...rows);
            }
            return () => unsealBatchRows(distinctKeys, allRows, cachedSnapshot);
          }
          return async () => {
            const allRows: unknown[] = [];
            for (const query of selectQueries) allRows.push(...(await db.all(query)));
            return await unsealBatchRows(distinctKeys, allRows, cachedSnapshot);
          };
        }
      }
      for (const query of insertQueries) await db.run(query);
      return async () => {
        const allRows: unknown[] = [];
        for (const query of selectQueries) allRows.push(...(await db.all(query)));
        return await unsealBatchRows(distinctKeys, allRows, cachedSnapshot);
      };
    },
    async appendMany(events) {
      if (!events.length) return;
      await initialize();
      const queries = buildActivityInsertQueries(events);
      await db.batch(queries.map((query) => ({ kind: "run", query })));
    },
  });
  return {
    async rotate() {
      secretCache.clear();
      await initialize();
      const [current] = await keys();
      const rows = await db.all(
        sql`SELECT key, payload, revision FROM vitehub_env_secrets WHERE namespace = ${namespace} ORDER BY key`,
      );
      let rotated = 0;
      let skipped = 0;
      const pending: v.InferOutput<typeof rotationRow>[] = [];
      for (const row of rows) {
        const stored = v.parse(rotationRow, row);
        if (stored.payload.startsWith(`v2:${current!.id}:`)) {
          skipped++;
        } else {
          pending.push(stored);
        }
      }
      if (pending.length > 0) {
        const reencrypted = Array.from<{ stored: v.InferOutput<typeof rotationRow>; payload: string }>({
          length: pending.length,
        });
        let nextIndex = 0;
        const workerCount = Math.min(ROTATE_CRYPTO_CONCURRENCY, pending.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (nextIndex < pending.length) {
              const index = nextIndex++;
              const stored = pending[index]!;
              const value = await unseal(stored.key, stored.revision, stored.payload);
              const payload = await seal(stored.key, stored.revision, value);
              reencrypted[index] = { stored, payload };
            }
          }),
        );
        if (db.postgres) {
          let chunk: Array<{
            key: string;
            revision: string;
            previous_payload: string;
            next_payload: string;
          }> = [];
          let chunkBytes = 0;
          const flushPostgresChunk = async () => {
            if (!chunk.length) return;
            const payloadJson = JSON.stringify(chunk);
            const written = await db.all(
              sql`UPDATE vitehub_env_secrets AS t SET payload = v.next_payload FROM jsonb_to_recordset(${payloadJson}::text::jsonb) AS v(key text, revision text, previous_payload text, next_payload text) WHERE t.namespace = ${namespace} AND t.key = v.key AND t.revision = v.revision AND t.payload = v.previous_payload RETURNING t.key`,
            );
            const updated = written.length;
            rotated += updated;
            skipped += chunk.length - updated;
            chunk = [];
            chunkBytes = 0;
          };
          for (const item of reencrypted) {
            const itemBytes =
              item.payload.length + item.stored.payload.length + item.stored.key.length + item.stored.revision.length;
            if (
              chunk.length >= ROTATE_POSTGRES_BATCH_MAX_ROWS ||
              (chunk.length > 0 && chunkBytes + itemBytes > ROTATE_BATCH_MAX_BYTES)
            ) {
              await flushPostgresChunk();
            }
            chunk.push({
              key: item.stored.key,
              revision: item.stored.revision,
              previous_payload: item.stored.payload,
              next_payload: item.payload,
            });
            chunkBytes += itemBytes;
          }
          await flushPostgresChunk();
        } else {
          let batchStatements: EnvSqlBatchStatement[] = [];
          let batchBytes = 0;
          const flushBatch = async () => {
            if (!batchStatements.length) return;
            const results = await db.batch(batchStatements);
            for (const written of results) {
              if (written.length) rotated++;
              else skipped++;
            }
            batchStatements = [];
            batchBytes = 0;
          };
          for (const item of reencrypted) {
            const itemBytes = item.payload.length + item.stored.payload.length;
            if (
              batchStatements.length >= ROTATE_BATCH_MAX_STATEMENTS ||
              (batchStatements.length > 0 && batchBytes + itemBytes > ROTATE_BATCH_MAX_BYTES)
            ) {
              await flushBatch();
            }
            batchStatements.push({
              kind: "all",
              query: sql`UPDATE vitehub_env_secrets SET payload = ${item.payload} WHERE namespace = ${namespace} AND key = ${item.stored.key} AND revision = ${item.stored.revision} AND payload = ${item.stored.payload} RETURNING key`,
            });
            batchBytes += itemBytes;
          }
          await flushBatch();
        }
      }
      secretCache.clear();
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
      secretCache.delete(key);
      await initialize();
      const removed = await db.all(
        sql`DELETE FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key = ${key} RETURNING revision`,
      );
      secretCache.delete(key);
      return removed.length > 0;
    },
    secrets,
    access,
  };
}
