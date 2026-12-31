import { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  createDatabaseEnvStore,
  listDatabaseEnvNamespaces,
  type EnvPostgresDatabase,
} from "../src/database.ts";
import { importSealKey, sealKeyId, sealWithKey } from "../src/seal.ts";

const pgDialect = new PgDialect();
const keyA = new Uint8Array(32).fill(1);
const keyB = new Uint8Array(32).fill(2);

function openPglite() {
  const client = new PGlite();
  onTestFinished(async () => {
    await client.close();
  });
  return { client, db: drizzle({ client }) };
}

describe("database Env store on Postgres (PGlite)", { timeout: 30_000 }, () => {
  it("memoizes DDL per Postgres database and retries after a transient failure", async () => {
    const { db } = openPglite();
    let ddlCalls = 0;
    let remainingFailures = 2;

    const meteredDb: EnvPostgresDatabase = {
      async execute(query: SQL) {
        const compiled = pgDialect.sqlToQuery(query);
        if (/^\s*CREATE\b/i.test(compiled.sql)) {
          ddlCalls++;
          if (remainingFailures > 0) {
            remainingFailures--;
            throw new Error("transient postgres ddl failure");
          }
        }
        return await db.execute(query);
      },
    };

    await expect(listDatabaseEnvNamespaces(meteredDb, "proj:")).rejects.toThrow(
      "transient postgres ddl failure",
    );
    expect(ddlCalls).toBe(2);

    ddlCalls = 0;
    expect(await listDatabaseEnvNamespaces(meteredDb, "proj:")).toEqual([]);
    expect(ddlCalls).toBe(5);

    const store = createDatabaseEnvStore({
      db: meteredDb,
      encryptionKeys: [keyA],
      namespace: "proj:prod",
    });
    await store.secrets.replace({ key: "API_KEY", value: "secret", expectedRevision: null });
    for (let index = 0; index < 10; index++) {
      expect(await listDatabaseEnvNamespaces(meteredDb, "proj:")).toEqual(["proj:prod"]);
    }
    expect(ddlCalls).toBe(5);
  });

  it("uses COLLATE \"C\" index scan on Postgres and handles empty, Unicode, and special prefixes", async () => {
    const { client, db } = openPglite();
    await listDatabaseEnvNamespaces(db, "init:");

    const now = new Date().toISOString();
    await client.exec(`
      INSERT INTO vitehub_env_secrets (namespace, key, payload, revision, updated_at, preview)
      SELECT
        'proj_' || lpad(p::text, 3, '0') || ':' || s,
        'KEY_' || k,
        'v2:0000000000000000:' || repeat('a', 24) || ':' || repeat('b', 64),
        'rev-' || p || '-' || s || '-' || k,
        '${now}',
        NULL
      FROM generate_series(0, 199) AS p
      CROSS JOIN (VALUES ('prod'), ('preview')) AS st(s)
      CROSS JOIN generate_series(1, 5) AS k
    `);

    const edgeNamespaces = [
      "a\uffff:one",
      "a\uffff:two",
      "a\u{10000}:other",
      "a\u{10ffff}:max-in-a",
      "b:after-a",
      "\uffff:edge",
      "\u{10000}:after",
      "\ud7ff:before",
      "\ue000:after",
      "\u{10ffff}:max",
      "café:prod",
      "café:preview",
      "cafe:ascii",
      "日本語:prod",
      "🚀:prod",
      "p%_:one",
      "p%_:two",
      "pXX:not-wildcard",
      "p'1:quoted",
      "a.b+c(d)[e]:regex",
    ];
    for (const namespace of edgeNamespaces) {
      await createDatabaseEnvStore({ db, encryptionKeys: [keyA], namespace }).secrets.replace({
        key: "K",
        value: "v",
        expectedRevision: null,
      });
    }
    await client.exec("VACUUM ANALYZE vitehub_env_secrets");

    let capturedSelect: { sql: string; params: unknown[] } | undefined;
    const spyDb: EnvPostgresDatabase = {
      async execute(query: SQL) {
        const compiled = pgDialect.sqlToQuery(query);
        if (/SELECT DISTINCT namespace/i.test(compiled.sql)) capturedSelect = compiled;
        return await db.execute(query);
      },
    };

    expect(await listDatabaseEnvNamespaces(spyDb, "proj_042:")).toEqual([
      "proj_042:preview",
      "proj_042:prod",
    ]);
    expect(capturedSelect).toBeDefined();
    expect(capturedSelect!.sql).toContain('COLLATE "C"');
    expect(capturedSelect!.sql).not.toContain("substr(");

    const explain = await client.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, BUFFERS) ${capturedSelect!.sql}`,
      capturedSelect!.params,
    );
    const planText = explain.rows.map((row) => row["QUERY PLAN"]).join("\n");
    expect(planText).toMatch(/Index(?: Only)? Scan using vitehub_env_secrets_namespace_c/);
    expect(planText).not.toContain("Seq Scan");
    expect(planText).not.toContain("Rows Removed by Filter");

    expect(await listDatabaseEnvNamespaces(db, "a\uffff")).toEqual(["a\uffff:one", "a\uffff:two"]);
    expect(await listDatabaseEnvNamespaces(db, "a\u{10ffff}")).toEqual(["a\u{10ffff}:max-in-a"]);
    expect(await listDatabaseEnvNamespaces(db, "\uffff")).toEqual(["\uffff:edge"]);
    expect(await listDatabaseEnvNamespaces(db, "\ud7ff")).toEqual(["\ud7ff:before"]);
    expect(await listDatabaseEnvNamespaces(db, "\u{10ffff}")).toEqual(["\u{10ffff}:max"]);
    expect(await listDatabaseEnvNamespaces(db, "café:")).toEqual(["café:preview", "café:prod"]);
    expect(await listDatabaseEnvNamespaces(db, "日本語:")).toEqual(["日本語:prod"]);
    expect(await listDatabaseEnvNamespaces(db, "🚀:")).toEqual(["🚀:prod"]);
    expect(await listDatabaseEnvNamespaces(db, "p%_:")).toEqual(["p%_:one", "p%_:two"]);
    expect(await listDatabaseEnvNamespaces(db, "p'1:")).toEqual(["p'1:quoted"]);
    expect(await listDatabaseEnvNamespaces(db, "a.b+c(d)[e]:")).toEqual(["a.b+c(d)[e]:regex"]);

    const allNamespaces = await listDatabaseEnvNamespaces(db, "");
    expect(allNamespaces).toHaveLength(400 + edgeNamespaces.length);
    const expectedOrder = [...allNamespaces].sort((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    );
    expect(allNamespaces).toEqual(expectedOrder);
  });

  it("batches rotate() via jsonb_to_recordset on Postgres with exact CAS parity and chunk limits", async () => {
    const { db } = openPglite();
    const withA = createDatabaseEnvStore({ db, encryptionKeys: [keyA], namespace: "shop:prod" });
    const revisions = new Map<string, string>();
    for (let index = 0; index < 65; index++) {
      const key = index === 5 ? `K_"quote"\\special:${index}` : `K_${String(index).padStart(3, "0")}`;
      const res = await withA.secrets.replace({
        key,
        value: `secret-${index}`,
        expectedRevision: null,
      });
      revisions.set(key, res.revision);
    }

    const legacy = await sealWithKey(
      await importSealKey(keyA),
      new TextEncoder().encode(JSON.stringify(["shop:prod", "K_LEGACY", "rev-legacy"])),
      "legacy-value",
    );
    await db.execute(
      sql`INSERT INTO vitehub_env_secrets (namespace, key, payload, revision, updated_at, preview) VALUES ('shop:prod', 'K_LEGACY', ${legacy}, 'rev-legacy', ${new Date().toISOString()}, NULL)`,
    );
    const withBSeed = createDatabaseEnvStore({ db, encryptionKeys: [keyB], namespace: "shop:prod" });
    await withBSeed.secrets.replace({ key: "K_ALREADY_1", value: "already-1", expectedRevision: null });
    await withBSeed.secrets.replace({ key: "K_ALREADY_2", value: "already-2", expectedRevision: null });

    let updateCalls = 0;
    let racePending = true;
    const racingDb: EnvPostgresDatabase = {
      async execute(query: SQL) {
        const compiled = pgDialect.sqlToQuery(query);
        if (/^\s*UPDATE\b/i.test(compiled.sql)) {
          updateCalls++;
          expect(compiled.sql).toContain("jsonb_to_recordset");
          if (racePending) {
            racePending = false;
            await createDatabaseEnvStore({
              db,
              encryptionKeys: [keyB, keyA],
              namespace: "shop:prod",
            }).secrets.replace({
              key: "K_010",
              value: "concurrently-updated",
              expectedRevision: revisions.get("K_010")!,
            });
            await createDatabaseEnvStore({
              db,
              encryptionKeys: [keyB, keyA],
              namespace: "shop:prod",
            }).remove("K_020");
          }
        }
        return await db.execute(query);
      },
    };

    const rotating = createDatabaseEnvStore({
      db: racingDb,
      encryptionKeys: [keyB, keyA],
      namespace: "shop:prod",
    });
    expect(await rotating.rotate()).toEqual({ rotated: 64, skipped: 4 });
    expect(updateCalls).toBe(1);

    updateCalls = 0;
    expect(await rotating.rotate()).toEqual({ rotated: 0, skipped: 67 });
    expect(updateCalls).toBe(0);

    const withB = createDatabaseEnvStore({ db, encryptionKeys: [keyB], namespace: "shop:prod" });
    expect((await withB.secrets.read("K_010"))?.value).toBe("concurrently-updated");
    expect(await withB.secrets.read("K_020")).toBeUndefined();
    expect((await withB.secrets.read("K_LEGACY"))?.value).toBe("legacy-value");
    expect((await withB.secrets.read('K_"quote"\\special:5'))?.value).toBe("secret-5");
    expect((await withB.secrets.read("K_064"))?.value).toBe("secret-64");
    const legacyRow = await db.execute(
      sql`SELECT payload FROM vitehub_env_secrets WHERE namespace = 'shop:prod' AND key = 'K_LEGACY'`,
    );
    const legacyPayload = (legacyRow.rows[0] as { payload: string }).payload;
    expect(legacyPayload.startsWith(`v2:${await sealKeyId(keyB)}:`)).toBe(true);

    const bigStoreA = createDatabaseEnvStore({ db, encryptionKeys: [keyA], namespace: "shop:large" });
    const bigValue = "x".repeat(48 * 1024);
    for (let index = 0; index < 6; index++) {
      await bigStoreA.secrets.replace({
        key: `BIG_${index}`,
        value: `${index}:${bigValue}`,
        expectedRevision: null,
      });
    }
    let bigUpdateCalls = 0;
    const meteredBigDb: EnvPostgresDatabase = {
      async execute(query: SQL) {
        const compiled = pgDialect.sqlToQuery(query);
        if (/^\s*UPDATE\b/i.test(compiled.sql)) bigUpdateCalls++;
        return await db.execute(query);
      },
    };
    const bigRotate = createDatabaseEnvStore({
      db: meteredBigDb,
      encryptionKeys: [keyB, keyA],
      namespace: "shop:large",
    });
    expect(await bigRotate.rotate()).toEqual({ rotated: 6, skipped: 0 });
    expect(bigUpdateCalls).toBeGreaterThan(1);
    const bigStoreB = createDatabaseEnvStore({ db, encryptionKeys: [keyB], namespace: "shop:large" });
    expect((await bigStoreB.secrets.read("BIG_5"))?.value).toBe(`5:${bigValue}`);
  });
});
