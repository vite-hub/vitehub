import { sql, type SQL } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it, vi } from "vitest";

import { createEnvBridge } from "../src/bridge.ts";
import { createDatabaseEnvStore } from "../src/database.ts";
import { agentEnvAccess } from "./agent-access.ts";
import { adminContext } from "./helpers.ts";
import { openTestDb } from "./support/database.ts";

const dialect = new SQLiteDialect();
const admin = await adminContext();
const agent = agentEnvAccess({ name: "batch-reader" }, { traceId: "trace-batch", invocationId: "inv-batch" });
const keyA = new Uint8Array(32).fill(11);
const keyB = new Uint8Array(32).fill(22);

function wrapMeteredDb(db: ReturnType<typeof openTestDb>["db"]) {
  let rtts = 0;
  let maxParams = 0;
  let secretPayloadRowsWithString = 0;
  let secretPayloadRowsWithNull = 0;
  const rawTargets = new WeakMap<object, unknown>();

  function inspectQuery(query: SQL) {
    const compiled = dialect.sqlToQuery(query);
    if (compiled.params.length > maxParams) maxParams = compiled.params.length;
  }

  function inspectRows(result: unknown) {
    if (!Array.isArray(result)) return;
    for (const item of result) {
      if (Array.isArray(item)) {
        inspectRows(item);
      } else if (item && typeof item === "object" && "revision" in item && "payload" in item) {
        const payload = (item as { payload?: unknown }).payload;
        if (payload === null) secretPayloadRowsWithNull++;
        else if (typeof payload === "string") secretPayloadRowsWithString++;
      }
    }
  }

  function wrapLazy<T extends PromiseLike<unknown>>(query: T, isAll: boolean): T {
    const proxy = new Proxy(query as object, {
      get(target, prop, receiver) {
        if (prop === "then") {
          return (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
            rtts++;
            return Promise.resolve(target)
              .then((res) => {
                if (isAll) inspectRows(res);
                return res;
              })
              .then(onFulfilled, onRejected);
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as T;
    rawTargets.set(proxy as object, query);
    return proxy;
  }

  const rawBatch = (db as unknown as { batch: (items: unknown[]) => Promise<unknown[]> }).batch.bind(db);

  return {
    db: {
      all(query: SQL) {
        inspectQuery(query);
        return wrapLazy(db.all(query), true);
      },
      run(query: SQL) {
        inspectQuery(query);
        return wrapLazy(db.run(query), false);
      },
      async batch(statements: unknown[]) {
        rtts++;
        const unwrapped = statements.map((stmt) =>
          stmt && typeof stmt === "object" ? (rawTargets.get(stmt) ?? stmt) : stmt,
        );
        const result = await rawBatch(unwrapped);
        inspectRows(result);
        return result;
      },
    },
    reset() {
      rtts = 0;
      maxParams = 0;
      secretPayloadRowsWithString = 0;
      secretPayloadRowsWithNull = 0;
    },
    stats() {
      return { rtts, maxParams, secretPayloadRowsWithString, secretPayloadRowsWithNull };
    },
  };
}

describe("DatabaseEnvStore multi-key batching, revision-gated reads, and schema", () => {
  it("batches multi-key bridge.read() into O(1) RTTs for actor and admin contexts", async () => {
    const { db } = openTestDb();
    const metered = wrapMeteredDb(db);
    const store = createDatabaseEnvStore({ db: metered.db, encryptionKeys: [keyA] });
    const emit = vi.fn();
    const bridge = createEnvBridge({ ...store, emit, runtimeActor: agent.actor });

    const keys = Array.from({ length: 10 }, (_, index) => `KEY_${index}`);
    for (const key of keys) {
      await bridge.replace(admin, { key, value: `val_${key}`, expectedRevision: null });
      await bridge.grant(admin, { actor: agent.actor, key, permissions: ["use"] });
    }

    metered.reset();
    emit.mockClear();
    const actorValues = await bridge.read({ env: {}, keys });
    expect(actorValues).toEqual(Object.fromEntries(keys.map((key) => [key, `val_${key}`])));
    expect(metered.stats().rtts).toBe(3);
    expect(metered.stats().maxParams).toBeLessThanOrEqual(90);
    expect(emit).toHaveBeenCalledTimes(20);

    metered.reset();
    emit.mockClear();
    const adminValues = await bridge.read({ env: {}, keys, access: admin });
    expect(adminValues).toEqual(Object.fromEntries(keys.map((key) => [key, `val_${key}`])));
    expect(metered.stats().rtts).toBe(2);
    expect(metered.stats().secretPayloadRowsWithNull).toBe(10);
    expect(metered.stats().secretPayloadRowsWithString).toBe(0);
    expect(emit).toHaveBeenCalledTimes(20);

    const events = await bridge.activity(admin, "KEY_0");
    expect(events.filter((event) => event.action === "resolve").map((event) => event.outcome)).toEqual([
      "succeeded",
      "started",
      "succeeded",
      "started",
    ]);
  });

  it("chunks >90 keys within D1 parameter limits while keeping 3 RTTs", async () => {
    const { db } = openTestDb();
    const metered = wrapMeteredDb(db);
    const store = createDatabaseEnvStore({ db: metered.db, encryptionKeys: [keyA] });
    const bridge = createEnvBridge({ ...store, runtimeActor: agent.actor });

    const keys = Array.from({ length: 120 }, (_, index) => `CHUNK_KEY_${index}`);
    for (const key of keys) {
      await store.secrets.replace({ key, value: `secret_${key}`, expectedRevision: null });
      await store.access.setGrant({ actor: agent.actor, key, permissions: ["use"] });
    }

    metered.reset();
    const cold = await bridge.read({ env: {}, keys });
    expect(cold).toEqual(Object.fromEntries(keys.map((key) => [key, `secret_${key}`])));
    expect(metered.stats().rtts).toBe(3);
    expect(metered.stats().maxParams).toBeLessThanOrEqual(90);

    metered.reset();
    const warm = await bridge.read({ env: {}, keys });
    expect(warm).toEqual(cold);
    expect(metered.stats().rtts).toBe(3);
    expect(metered.stats().maxParams).toBeLessThanOrEqual(90);
    expect(metered.stats().secretPayloadRowsWithNull).toBe(64);
    expect(metered.stats().secretPayloadRowsWithString).toBe(56);
  });

  it("preserves exact prefix audit semantics up to the first denied key", async () => {
    const { db } = openTestDb();
    const store = createDatabaseEnvStore({ db, encryptionKeys: [keyA] });
    const emit = vi.fn();
    const bridge = createEnvBridge({ ...store, emit, runtimeActor: agent.actor });

    for (const key of ["k1", "k2", "k3", "k4"]) {
      await bridge.replace(admin, { key, value: `v_${key}`, expectedRevision: null });
    }
    for (const key of ["k1", "k2", "k4"]) {
      await bridge.grant(admin, { actor: agent.actor, key, permissions: ["use"] });
    }

    emit.mockClear();
    await expect(bridge.read({ env: {}, keys: ["k1", "k2", "k3", "k4"] })).rejects.toMatchObject({
      code: "ENV_BRIDGE_DENIED",
    });

    expect((await bridge.activity(admin, "k1")).filter((e) => e.action === "resolve").map((e) => e.outcome)).toEqual([
      "succeeded",
      "started",
    ]);
    expect((await bridge.activity(admin, "k2")).filter((e) => e.action === "resolve").map((e) => e.outcome)).toEqual([
      "succeeded",
      "started",
    ]);
    expect((await bridge.activity(admin, "k3")).filter((e) => e.action === "resolve").map((e) => e.outcome)).toEqual([
      "denied",
    ]);
    expect((await bridge.activity(admin, "k4")).filter((e) => e.action === "resolve")).toEqual([]);
    expect(emit.mock.calls.map(([event]) => `${event.key}:${event.outcome}`)).toEqual([
      "k1:started",
      "k2:started",
      "k1:succeeded",
      "k2:succeeded",
      "k3:denied",
    ]);

    emit.mockClear();
    await expect(bridge.read({ env: {}, keys: ["k3", "k1"] })).rejects.toMatchObject({
      code: "ENV_BRIDGE_DENIED",
    });
    expect(emit.mock.calls.map(([event]) => `${event.key}:${event.outcome}`)).toEqual(["k3:denied"]);
  });

  it("handles missing secrets, duplicate keys, corrupted secrets, and invalid identifiers in multi-key reads", async () => {
    const { db } = openTestDb();
    const store = createDatabaseEnvStore({ db, encryptionKeys: [keyA] });
    const bridge = createEnvBridge({ ...store, runtimeActor: agent.actor });

    await bridge.replace(admin, { key: "present", value: "ok", expectedRevision: null });
    await bridge.replace(admin, { key: "broken", value: "will-corrupt", expectedRevision: null });
    for (const key of ["present", "missing", "broken"]) {
      await bridge.grant(admin, { actor: agent.actor, key, permissions: ["use"] });
    }

    const withMissingAndDuplicate = await bridge.read({
      env: {},
      keys: ["present", "missing", "present"],
    });
    expect(withMissingAndDuplicate).toEqual({ present: "ok", missing: undefined });
    const missingEvents = (await bridge.activity(admin, "missing")).filter((e) => e.action === "resolve");
    expect(missingEvents.map((e) => e.outcome)).toEqual(["succeeded", "started"]);
    expect(missingEvents[0]?.revision).toBeUndefined();

    await expect(bridge.read({ env: {}, keys: ["present", "", "missing"] })).rejects.toMatchObject({
      code: "ENV_BRIDGE_INVALID",
    });

    await db.run(sql`UPDATE vitehub_env_secrets SET payload = 'corrupted' WHERE key = 'broken'`);
    await expect(bridge.read({ env: {}, keys: ["present", "broken", "denied_tail"] })).rejects.toMatchObject({
      code: "ENV_BRIDGE_OPERATION_FAILED",
    });
    expect((await bridge.activity(admin, "broken")).filter((e) => e.action === "resolve").map((e) => e.outcome)).toEqual([
      "failed",
      "started",
    ]);
    expect(await bridge.activity(admin, "denied_tail")).toEqual([]);
  });

  it("respects AbortSignal before and mid-read without leaving orphaned audit state", async () => {
    const { db } = openTestDb();
    const controller = new AbortController();
    let abortOnNextSelect = false;
    const rawBatch = (db as unknown as { batch: (items: unknown[]) => Promise<unknown[]> }).batch.bind(db);
    const wrappedDb = {
      all(query: SQL) {
        const text = dialect.sqlToQuery(query).sql;
        if (abortOnNextSelect && text.includes("vitehub_env_grants")) {
          abortOnNextSelect = false;
          controller.abort(new Error("aborted-during-grants"));
        }
        return db.all(query);
      },
      run: (query: SQL) => db.run(query),
      batch: (items: unknown[]) => rawBatch(items),
    };
    const store = createDatabaseEnvStore({ db: wrappedDb, encryptionKeys: [keyA] });
    const bridge = createEnvBridge({ ...store, runtimeActor: agent.actor });

    await bridge.replace(admin, { key: "a", value: "1", expectedRevision: null });
    await bridge.replace(admin, { key: "b", value: "2", expectedRevision: null });
    await bridge.grant(admin, { actor: agent.actor, key: "a", permissions: ["use"] });
    await bridge.grant(admin, { actor: agent.actor, key: "b", permissions: ["use"] });

    const preAborted = new AbortController();
    preAborted.abort(new Error("already-aborted"));
    await expect(bridge.read({ env: {}, keys: ["a", "b"], signal: preAborted.signal })).rejects.toThrow(
      "already-aborted",
    );
    expect((await bridge.activity(admin, "a")).filter((e) => e.action === "resolve")).toEqual([]);

    abortOnNextSelect = true;
    await expect(bridge.read({ env: {}, keys: ["a", "b"], signal: controller.signal })).rejects.toThrow(
      "aborted-during-grants",
    );
    expect((await bridge.activity(admin, "a")).filter((e) => e.action === "resolve")).toEqual([]);
    expect((await bridge.activity(admin, "b")).filter((e) => e.action === "resolve")).toEqual([]);
  });

  it("skips ciphertext transfer and WebCrypto decrypt on unchanged revision, and refreshes immediately on cross-isolate replace, remove, and rotate", async () => {
    const { db } = openTestDb();
    const metered = wrapMeteredDb(db);
    const storeA = createDatabaseEnvStore({ db: metered.db, encryptionKeys: [keyA] });
    const storeB = createDatabaseEnvStore({ db, encryptionKeys: [keyA] });
    const bridgeA = createEnvBridge({ ...storeA, runtimeActor: agent.actor });

    const v1 = await storeA.secrets.replace({ key: "token", value: "secret-v1", expectedRevision: null });

    const decryptSpy = vi.spyOn(crypto.subtle, "decrypt");
    try {
      metered.reset();
      expect(await storeA.secrets.read("token")).toEqual({ value: "secret-v1", revision: v1.revision });
      expect(decryptSpy).toHaveBeenCalledTimes(1);
      expect(metered.stats().secretPayloadRowsWithString).toBe(1);
      expect(metered.stats().secretPayloadRowsWithNull).toBe(0);

      decryptSpy.mockClear();
      metered.reset();
      expect(await storeA.secrets.read("token")).toEqual({ value: "secret-v1", revision: v1.revision });
      expect(await bridgeA.use(admin, "token", "op", (s) => s.unseal())).toBe("secret-v1");
      expect(decryptSpy).toHaveBeenCalledTimes(0);
      expect(metered.stats().secretPayloadRowsWithString).toBe(0);
      expect(metered.stats().secretPayloadRowsWithNull).toBe(2);

      const v2 = await storeB.secrets.replace({
        key: "token",
        value: "secret-v2-from-isolate-b",
        expectedRevision: v1.revision,
      });
      decryptSpy.mockClear();
      metered.reset();
      expect(await storeA.secrets.read("token")).toEqual({
        value: "secret-v2-from-isolate-b",
        revision: v2.revision,
      });
      expect(metered.stats().rtts).toBe(1);
      expect(decryptSpy).toHaveBeenCalledTimes(1);
      expect(metered.stats().secretPayloadRowsWithString).toBe(1);

      const storeBWithKeyB = createDatabaseEnvStore({ db, encryptionKeys: [keyB, keyA] });
      expect(await storeBWithKeyB.rotate()).toEqual({ rotated: 1, skipped: 0 });
      await expect(storeA.secrets.read("token")).rejects.toMatchObject({ code: "SEAL_INVALID" });

      const storeAWithBoth = createDatabaseEnvStore({ db: metered.db, encryptionKeys: [keyB, keyA] });
      expect(await storeAWithBoth.secrets.read("token")).toEqual({
        value: "secret-v2-from-isolate-b",
        revision: v2.revision,
      });
      expect(await storeB.remove("token")).toBe(true);
      expect(await storeAWithBoth.secrets.read("token")).toBeUndefined();
    } finally {
      decryptSpy.mockRestore();
    }
  });

  it("evicts least-recently-used entries beyond 64 keys and respects lazy Proxy db bindings", async () => {
    const { db } = openTestDb();
    let activeDb: typeof db | undefined;
    const lazyDb = new Proxy(
      {},
      {
        get(_target, property) {
          if (!activeDb) throw new Error("No active Worker request binding.");
          const value: unknown = Reflect.get(activeDb, property);
          return typeof value === "function" ? value.bind(activeDb) : value;
        },
      },
    ) as unknown as typeof db;

    const store = createDatabaseEnvStore({ db: lazyDb, encryptionKeys: [keyA] });
    const bridge = createEnvBridge({ ...store, runtimeActor: agent.actor });

    activeDb = db;
    for (let index = 0; index < 65; index++) {
      await store.secrets.replace({ key: `LRU_${index}`, value: `v_${index}`, expectedRevision: null });
    }
    const decryptSpy = vi.spyOn(crypto.subtle, "decrypt");
    try {
      for (let index = 0; index < 65; index++) {
        await store.secrets.read(`LRU_${index}`);
      }
      decryptSpy.mockClear();
      expect((await store.secrets.read("LRU_1"))?.value).toBe("v_1");
      expect(decryptSpy).toHaveBeenCalledTimes(0);

      expect((await store.secrets.read("LRU_0"))?.value).toBe("v_0");
      expect(decryptSpy).toHaveBeenCalledTimes(1);
    } finally {
      decryptSpy.mockRestore();
    }

    expect(await bridge.read({ env: {}, keys: ["LRU_0", "LRU_1"], access: admin })).toEqual({
      LRU_0: "v_0",
      LRU_1: "v_1",
    });
  });

  it("falls back to sequential reads when access.grants is wrapped", async () => {
    const { db } = openTestDb();
    const store = createDatabaseEnvStore({ db, encryptionKeys: [keyA] });
    const grantsSpy = vi.fn((key: string) => store.access.grants(key));
    const bridge = createEnvBridge({
      secrets: store.secrets,
      access: { ...store.access, grants: grantsSpy },
      runtimeActor: agent.actor,
    });

    await bridge.replace(admin, { key: "k1", value: "v1", expectedRevision: null });
    await bridge.replace(admin, { key: "k2", value: "v2", expectedRevision: null });
    await bridge.grant(admin, { actor: agent.actor, key: "k1", permissions: ["use"] });
    await bridge.grant(admin, { actor: agent.actor, key: "k2", permissions: ["use"] });
    grantsSpy.mockClear();

    expect(await bridge.read({ env: {}, keys: ["k1", "k2"] })).toEqual({ k1: "v1", k2: "v2" });
    expect(grantsSpy).toHaveBeenCalledTimes(2);
  });

  it("creates vitehub_env_activity without SQLite AUTOINCREMENT and keeps monotonic sequence order", async () => {
    const { db } = openTestDb();
    const store = createDatabaseEnvStore({ db, encryptionKeys: [keyA] });
    await store.secrets.inspect("INIT");

    for (const id of ["e1", "e2", "e3"]) {
      await store.access.append({
        id,
        operationId: `op-${id}`,
        timestamp: "2026-12-26T20:00:00.000Z",
        actor: agent.actor,
        key: "k1",
        action: "resolve",
        outcome: "succeeded",
      });
    }

    const seqTables = await db.all(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`,
    );
    expect(seqTables).toEqual([]);

    const tableSql = (await db.all(
      sql`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'vitehub_env_activity'`,
    )) as Array<{ sql: string }>;
    expect(tableSql[0]?.sql).not.toMatch(/AUTOINCREMENT/i);

    expect((await store.access.activity({ key: "k1", limit: 2 })).map((e) => e.id)).toEqual(["e3", "e2"]);
    expect((await store.access.activity({ key: "k1", before: "e2", limit: 10 })).map((e) => e.id)).toEqual(["e1"]);
  });
});
