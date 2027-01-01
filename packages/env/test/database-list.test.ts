import { describe, expect, it } from "vitest";
import type { SQL } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { listDatabaseEnvNamespaces, type EnvDatabase } from "../src/database.ts";
import { createTestEnvStore, openTestDb } from "./support/database.ts";

function setup() {
  const { client, db } = openTestDb();
  const store = (namespace: string) => createTestEnvStore({ db, encryptionKey: new Uint8Array(32).fill(4), namespace }).store;
  return { client, db, store };
}

describe("database Env store keys", () => {
  it("lists the keys of one namespace without values, and removes one", async () => {
    const { db, store } = setup();
    expect(await listDatabaseEnvNamespaces(db, "p1:")).toEqual([]);
    const production = store("p1:production");
    await production.secrets.replace({ key: "B_TOKEN", value: "secret-b", expectedRevision: null });
    await production.secrets.replace({ key: "A_TOKEN", value: "secret-a", expectedRevision: null });
    await store("p1:staging").secrets.replace({ key: "A_TOKEN", value: "secret-s", expectedRevision: null });
    await store("p10:production").secrets.replace({ key: "A_TOKEN", value: "other", expectedRevision: null });

    const listed = await production.list();
    expect(listed.map((item) => item.key)).toEqual(["A_TOKEN", "B_TOKEN"]);
    expect(JSON.stringify(listed)).not.toContain("secret-");
    expect(await listDatabaseEnvNamespaces(db, "p1:")).toEqual(["p1:production", "p1:staging"]);

    expect(await production.remove("A_TOKEN")).toBe(true);
    expect(await production.remove("A_TOKEN")).toBe(false);
    expect(await production.secrets.read("A_TOKEN")).toBeUndefined();
    expect((await store("p1:staging").secrets.read("A_TOKEN"))?.value).toBe("secret-s");
  });

  it("keeps a remove event in the activity", async () => {
    const { store } = setup();
    const production = store("p1:production");
    const event = { id: "e1", operationId: "e1", timestamp: new Date().toISOString(), actor: { id: "u1", kind: "user" as const }, key: "A_TOKEN", action: "remove" as const, outcome: "succeeded" as const };
    await production.access.append(event);
    expect(await production.access.activity({ key: "A_TOKEN", limit: 10 })).toEqual([event]);
  });

  it("uses an index range scan and handles boundary Unicode prefixes", async () => {
    const { client, db, store } = setup();
    const namespaces = [
      "a\uffff:one",
      "a\uffff:two",
      "a\u{10000}:other",
      "\uffff:edge",
      "\u{10000}:after",
      "\ud7ff:before",
      "\ue000:after",
      "\u{10ffff}:max",
      "z:last",
    ];
    for (const namespace of namespaces) {
      await store(namespace).secrets.replace({ key: "K", value: "v", expectedRevision: null });
    }
    expect(await listDatabaseEnvNamespaces(db, "")).toEqual(
      [...namespaces].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))),
    );
    expect(await listDatabaseEnvNamespaces(db, "a\uffff")).toEqual(["a\uffff:one", "a\uffff:two"]);
    expect(await listDatabaseEnvNamespaces(db, "\uffff")).toEqual(["\uffff:edge"]);
    expect(await listDatabaseEnvNamespaces(db, "\ud7ff")).toEqual(["\ud7ff:before"]);
    expect(await listDatabaseEnvNamespaces(db, "\u{10ffff}")).toEqual(["\u{10ffff}:max"]);

    const dialect = new SQLiteDialect();
    const queries: { sql: string; params: unknown[] }[] = [];
    const spyDb: EnvDatabase = {
      run: (query: SQL) => db.run(query),
      all: async (query: SQL) => {
        const built = dialect.sqlToQuery(query);
        if (built.sql.includes("SELECT DISTINCT namespace")) queries.push(built);
        return await db.all(query);
      },
    };
    expect(await listDatabaseEnvNamespaces(spyDb, "a\uffff")).toEqual(["a\uffff:one", "a\uffff:two"]);
    const plan = await client.execute({
      sql: `EXPLAIN QUERY PLAN ${queries[0]!.sql}`,
      args: queries[0]!.params as string[],
    });
    const details = plan.rows.map((row) => String(row.detail)).join(" ; ");
    expect(details).toContain("SEARCH vitehub_env_secrets");
    expect(details).not.toContain("SCAN vitehub_env_secrets");
  });

  it("memoizes DDL per database across repeated namespace listings and retries after transient failure", async () => {
    const { db } = setup();
    const dialect = new SQLiteDialect();
    let ddlStatements = 0;
    let failFirstDdl = true;

    const meteredDb: EnvDatabase = {
      run: (query: SQL) => {
        const built = dialect.sqlToQuery(query);
        if (/^\s*CREATE\b/i.test(built.sql)) {
          ddlStatements++;
          if (failFirstDdl) {
            failFirstDdl = false;
            return Promise.reject(new Error("transient ddl failure"));
          }
        }
        return db.run(query);
      },
      all: (query: SQL) => db.all(query),
    };

    await expect(listDatabaseEnvNamespaces(meteredDb, "p1:")).rejects.toThrow("transient ddl failure");
    expect(ddlStatements).toBe(1);

    ddlStatements = 0;
    expect(await listDatabaseEnvNamespaces(meteredDb, "p1:")).toEqual([]);
    expect(ddlStatements).toBe(4);

    for (let index = 0; index < 10; index++) {
      expect(await listDatabaseEnvNamespaces(meteredDb, "p1:")).toEqual([]);
    }
    expect(ddlStatements).toBe(4);
  });
});
