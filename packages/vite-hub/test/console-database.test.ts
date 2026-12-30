import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { computed, ref } from "vue";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { sql } from "drizzle-orm";
import { integer, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core";
import { Miniflare } from "miniflare";

import { consoleState } from "../src/console/internal.ts";
import {
  consoleDatabaseRequestQuery,
  consoleSchemaLayout,
  consoleSchemaLines,
  consoleSchemaTableHeight,
  parseConsoleDatabase,
} from "../src/console/runtime/components/console-database-model.ts";
import { browseConsoleDatabase } from "../src/database/console/database.get.ts";
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts";
import { installConsoleSections } from "../src/console/runtime/server/sections.ts";
import { installViteHubConsoleOperations } from "./support/console-operations.ts";
import { handleConsoleRpcRequest } from "./support/console-rpc.ts";
import { installConsoleDatabase } from "../src/console/runtime/server/database.ts";
import { operationRpcResponseResult } from "./support/operation-rpc.ts";

const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  name: text("full_name"),
});
const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  authorId: integer("author_id")
    .notNull()
    .references(() => users.id),
  title: text("title").notNull(),
});
const schema = { posts, users };

function memoryClient() {
  const client = createClient({ url: "file::memory:" });
  onTestFinished(() => client.close());
  return client;
}

async function d1Database() {
  const worker = new Miniflare({ d1Databases: ["DB"], modules: true, script: "export default {}" });
  onTestFinished(() => worker.dispose());
  return drizzleD1(await worker.getD1Database("DB"));
}

async function database(name = "default") {
  const client = memoryClient();
  const db = drizzle({ client });
  await client.execute(
    "create table users (id integer primary key autoincrement, email text not null unique, full_name text)",
  );
  await client.execute(
    "create table posts (id integer primary key autoincrement, author_id integer not null references users(id), title text not null)",
  );
  await db.insert(users).values([
    { email: "ada@example.com", name: "Ada Lovelace" },
    { email: "grace@example.com", name: "Grace Hopper" },
    { email: "linus@example.com", name: null },
  ]);
  await db.insert(posts).values({ authorId: 1, title: `${name} database` });
  return { db, schema };
}

afterEach(() => {
  delete consoleState().database;
  delete consoleState().sections;
  delete consoleState().navigationSections;
});

beforeEach(async () => {
  await installViteHubConsoleOperations();
});

describe("Console database inspection", () => {
  it.each(["sqlite", "d1"])("orders tied rows by an unshadowed rowid on %s", async (driver) => {
    const db = driver === "d1" ? await d1Database() : drizzle({ client: memoryClient() });
    const tickets = sqliteTable("tickets", { rowid: text("ROWID"), id: integer("id"), key: text("key").primaryKey() });
    await db.run(sql`create table tickets (ROWID text, id integer, key text primary key)`);
    await db.run(sql`insert into tickets (ROWID, id) values ('same', 3), ('same', 1), ('same', 2)`);
    installConsoleDatabase("/project", { default: { db, schema: { tickets } } }, ["default"]);
    const ids = [];
    for (let offset = 0; offset < 3; offset++) {
      const page = await browseConsoleDatabase({ direction: "desc", limit: 1, offset, sort: "rowid", table: "tickets" });
      ids.push(page.rows[0]?.id?.value);
    }
    expect(ids).toEqual(["2", "1", "3"]);
  });

  it("keeps primary key order on a SQLite table without rowid", async () => {
    const client = memoryClient();
    const tickets = sqliteTable("tickets", { status: text("status"), id: integer("id").primaryKey() });
    await client.execute("create table tickets (status text, id integer primary key) without rowid");
    await client.execute("insert into tickets values ('open', 3), ('open', 1), ('open', 2)");
    installConsoleDatabase("/project", { default: { db: drizzle({ client }), schema: { tickets } } }, ["default"]);
    const page = await browseConsoleDatabase({ limit: 2, sort: "status", table: "tickets" });
    expect(page.rows.map(row => row.id?.value)).toEqual(["1", "2"]);
  });

  it("skips PRAGMA tie-breaker queries on a SQLite table with an integer primary key", async () => {
    const rawClient = memoryClient();
    await rawClient.execute("create table users (id integer primary key autoincrement, email text not null unique, full_name text)");
    let queries = 0;
    const countedClient = new Proxy(rawClient, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if ((prop === "execute" || prop === "batch") && typeof value === "function") {
          return (...args: unknown[]) => {
            queries++;
            return Reflect.apply(value, target, args);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const db = drizzle({ client: countedClient });
    await db.insert(users).values([
      { email: "ada@example.com", name: "Ada" },
      { email: "grace@example.com", name: "Grace" },
    ]);
    installConsoleDatabase("/project", { default: { db, schema: { users } } }, ["default"]);

    queries = 0;
    const page = await browseConsoleDatabase({ table: "users" });
    expect(page.total).toBe(2);
    expect(queries).toBe(2);
  });

  it("serves local table and row operations with Setup-only navigation", async () => {
    installConsoleSections("/project", ["setup", "databases"], ["setup"]);
    installConsoleDatabase("/project", { default: await database() }, ["default"]);
    for (const [operation, input, expected] of [
      ["sections.list", {}, { sections: ["setup"] }],
      ["databases.tables", {}, { tables: [expect.objectContaining({ name: "posts" }), expect.objectContaining({ name: "users" })] }],
      ["databases.browse", { table: "users" }, { table: "users", total: 3 }],
    ] as const) {
      const response = await handleConsoleRpcRequest(new Request(`http://localhost/_vitehub/rpc/${operation}`, {
        body: JSON.stringify(input),
        headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
        method: "POST",
      }), { remoteAddress: "127.0.0.1" });
      expect(response.status).toBe(200);
      expect(await operationRpcResponseResult(response)).toMatchObject({ ok: true, value: expected });
    }
  });

  it("omits table controls from schema requests", () => {
    expect(
      consoleDatabaseRequestQuery({
        database: "default",
        direction: "desc",
        offset: 50,
        search: "Ada",
        sort: "email",
        table: "users",
        view: "schema",
      }),
    ).toEqual({ database: "default" });
  });

  it("lists schema metadata before reading a selected table", async () => {
    installConsoleDatabase("/project", { default: await database() }, ["default"]);

    const result = await browseConsoleDatabase({});

    expect(result).toMatchObject({
      database: "default",
      databases: ["default"],
      rows: [],
      total: 0,
    });
    expect(result.table).toBeUndefined();
    expect(result.tables.map((table) => table.name)).toEqual(["posts", "users"]);
    expect(result.tables.find((table) => table.name === "users")?.columns).toEqual([
      expect.objectContaining({ key: "id", name: "id", nullable: false, primary: true }),
      expect.objectContaining({ key: "email", name: "email", nullable: false, unique: true }),
      expect.objectContaining({ key: "name", name: "full_name", nullable: true }),
    ]);
    expect(result.relationships).toContainEqual({
      from: { column: "author_id", table: "posts" },
      to: { column: "id", table: "users" },
    });
  });

  it("marks only individually unique columns across constraints and indexes", async () => {
    const accounts = sqliteTable("accounts", {
      tenant: text("tenant"),
      email: text("email"),
      handle: text("handle"),
      externalId: text("external_id"),
      activeAlias: text("active_alias"),
      expression: text("expression"),
    }, table => [
      unique().on(table.tenant, table.email),
      unique().on(table.handle),
      uniqueIndex("external_id_unique").on(table.externalId),
      uniqueIndex("active_alias_unique").on(table.activeAlias).where(sql`${table.activeAlias} <> 'shared'`),
      uniqueIndex("expression_unique").on(sql`lower(${table.expression})`),
    ]);
    const client = memoryClient();
    const schema = { accounts };
    installConsoleDatabase("/project", { default: { db: drizzle({ client }), schema } }, ["default"]);

    const result = await browseConsoleDatabase({});

    expect(Object.fromEntries(result.tables[0]!.columns.map(column => [column.key, column.unique])))
      .toEqual({ tenant: false, email: false, handle: true, externalId: true, activeAlias: false, expression: false });
  });

  it("paginates, filters, and sorts rows through structured read-only inputs", async () => {
    installConsoleDatabase("/project", { default: await database() }, ["default"]);

    const page = await browseConsoleDatabase({ direction: "desc", limit: 1, offset: 1, sort: "email", table: "users" });
    expect(page).toMatchObject({
      direction: "desc",
      limit: 1,
      offset: 1,
      sort: "email",
      table: "users",
      total: 3,
    });
    expect(page.rows).toEqual([
      {
        email: { kind: "text", value: "grace@example.com" },
        id: { kind: "number", value: "2" },
        name: { kind: "text", value: "Grace Hopper" },
      },
    ]);

    const filtered = await browseConsoleDatabase({ search: "lovelace", table: "users" });
    expect(filtered.total).toBe(1);
    expect(filtered.rows[0]?.email).toEqual({ kind: "text", value: "ada@example.com" });
  });

  it("names the missing migration when a declared table is not in the database", async () => {
    const client = memoryClient();
    installConsoleDatabase("/project", { default: { db: drizzle({ client }), schema } }, ["default"]);

    await expect(browseConsoleDatabase({})).resolves.toMatchObject({ tables: expect.arrayContaining([expect.objectContaining({ name: "users" })]) });
    await expect(browseConsoleDatabase({ table: "users" })).rejects.toMatchObject({
      code: "DATABASE_TABLE_MISSING",
      fix: expect.stringContaining("vitehub database migrate"),
      message: expect.stringContaining("declares the table \"users\""),
      status: 409,
    });
  });

  it("points native D1 at Wrangler migrations for the binding", async () => {
    installConsoleDatabase("/project", { default: { db: await d1Database(), schema } }, ["default"]);

    await expect(browseConsoleDatabase({ table: "users" })).rejects.toMatchObject({
      code: "DATABASE_TABLE_MISSING",
      fix: expect.stringMatching(/wrangler d1 migrations apply <binding> --local.*wrangler d1 migrations apply <binding> --remote/u),
      status: 409,
    });
  });

  it("preserves missing-column errors when the column name contains 'no such table'", async () => {
    const client = memoryClient();
    await client.execute("create table notes (id integer)");
    const notes = sqliteTable("notes", { id: integer().primaryKey(), missing: integer("no such table") });
    installConsoleDatabase("/project", { default: { db: drizzle({ client }), schema: { notes } } }, ["default"]);

    await expect(browseConsoleDatabase({ table: "notes" })).rejects.toMatchObject({
      cause: { message: expect.stringContaining("no such column: no such table") },
    });
  });

  it("selects named databases and rejects free-form query inputs", async () => {
    installConsoleDatabase(
      "/project",
      { analytics: await database("analytics"), default: await database() },
      ["analytics", "default"],
    );

    const named = await browseConsoleDatabase({ database: "analytics", table: "posts" });
    expect(named.database).toBe("analytics");
    expect(named.databases).toEqual(["default", "analytics"]);
    expect(named.rows[0]?.title).toEqual({ kind: "text", value: "analytics database" });

    await expect(browseConsoleDatabase({ database: "missing" })).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      browseConsoleDatabase({ sort: "drop table users", table: "users" }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(browseConsoleDatabase({ limit: 101, table: "users" })).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("validates the serialized response at the client boundary", () => {
    const value = parseConsoleDatabase({
      database: "default",
      databases: ["default"],
      direction: "asc",
      limit: 50,
      offset: 0,
      relationships: [
        {
          from: { column: "author_id", table: "posts" },
          to: { column: "id", table: "users" },
        },
      ],
      rows: [{ id: { kind: "number", value: "1" } }],
      search: "",
      table: "users",
      tables: [
        {
          columns: [
            {
              key: "id",
              name: "id",
              nullable: false,
              primary: true,
              type: "integer",
              unique: false,
            },
          ],
          name: "users",
        },
      ],
      total: 1,
    });

    expect(value.tables[0]).toMatchObject({ name: "users", position: { x: consoleSchemaLayout.origin, y: consoleSchemaLayout.origin } });
    expect(value.rows[0]?.id).toEqual({ kind: "number", value: "1" });
  });

  it("routes schema lines around the table cards", () => {
    const column = (name: string) => ({ key: name, name, nullable: false, primary: name === "id", type: "text", unique: false });
    const table = (name: string, ...columns: string[]) => ({ columns: ["id", ...columns].map(column), name });
    const relation = (from: string, to: string) => {
      const [fromTable = "", fromColumn = ""] = from.split(".");
      const [toTable = "", toColumn = ""] = to.split(".");
      return { from: { column: fromColumn, table: fromTable }, to: { column: toColumn, table: toTable } };
    };
    const database = parseConsoleDatabase({
      database: "default",
      databases: ["default"],
      direction: "asc",
      limit: 50,
      offset: 0,
      relationships: [
        relation("sessions.userId", "users.id"),
        relation("posts.authorId", "users.id"),
        relation("comments.postId", "posts.id"),
        relation("comments.userId", "users.id"),
      ],
      rows: [],
      search: "",
      tables: [table("users", "name"), table("sessions", "userId"), table("posts", "authorId"), table("comments", "postId", "userId")],
      total: 0,
    });

    const comments = database.tables.find((entry) => entry.name === "comments");
    expect(comments?.position).toEqual({ x: consoleSchemaLayout.origin, y: consoleSchemaLayout.origin + consoleSchemaTableHeight(table("users", "name")) + consoleSchemaLayout.gap });

    const lines = consoleSchemaLines(database.tables, database.relationships);
    expect(lines.map((line) => [line.from.table, line.to.table])).toEqual([
      ["sessions", "users"],
      ["posts", "users"],
      ["comments", "posts"],
      ["comments", "users"],
    ]);
    for (const line of lines) {
      const points = [...line.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])] as const);
      for (const [x, y] of points) {
        expect(y, `${line.id} runs under the header`).toBeGreaterThanOrEqual(16);
        for (const card of database.tables) {
          const inside = x > card.position.x && x < card.position.x + consoleSchemaLayout.cardWidth
            && y > card.position.y && y < card.position.y + consoleSchemaTableHeight(card);
          expect(inside, `${line.id} enters ${card.name} at ${x},${y}`).toBe(false);
        }
      }
    }
  });

  it("routes to the first matching table as the schema changes", () => {
    const columns = [{ key: "id", name: "id", type: "text", nullable: false, primary: true, unique: true }];
    const first = { name: "users", columns, position: { x: 80, y: 80 } };
    const second = { ...first, position: { x: 80, y: 300 } };
    const posts = { ...first, name: "posts", position: { x: 400, y: 80 } };
    const tables = ref([first, second, posts]);
    const relationships = [{ from: { table: "posts", column: "id" }, to: { table: "users", column: "id" } }];
    const lines = computed(() => consoleSchemaLines(tables.value, relationships));
    expect(lines.value).toEqual(consoleSchemaLines([first, posts], relationships));
    tables.value[0]!.name = "authors";
    expect(lines.value).toEqual(consoleSchemaLines([second, posts], relationships));
    tables.value.splice(1, 1);
    expect(lines.value).toEqual([]);
  });

  it("keeps distinct gutter and top lanes when many relationships leave one card", () => {
    const fields = Array.from({ length: 8 }, (_, index) => `author${index}`);
    const table = (name: string, columns: string[]) => ({
      name,
      columns: columns.map((key) => ({ key, name: key, type: "text" })),
    });
    const database = parseConsoleDatabase({
      database: "default",
      databases: ["default"],
      direction: "asc",
      limit: 50,
      offset: 0,
      relationships: fields.map((column) => ({
        from: { table: "posts", column },
        to: { table: "users", column: "id" },
      })),
      rows: [],
      search: "",
      tables: [table("posts", fields), table("sessions", ["id"]), table("users", ["id"])],
      total: 0,
    });

    const corners = consoleSchemaLines(database.tables, database.relationships).map((line) =>
      [...line.d.matchAll(/Q ([\d.]+) ([\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])]),
    );
    expect(new Set(corners.map((points) => points[0]?.[0])).size).toBe(fields.length);
    expect(new Set(corners.map((points) => points[1]?.[1])).size).toBe(fields.length);
    expect(new Set(corners.map((points) => points[2]?.[0])).size).toBe(fields.length);
    expect(Math.min(...corners.flatMap((points) => points.map((point) => point[1] ?? 0)))).toBeGreaterThanOrEqual(16);
  });

  it.each([
    undefined,
    {
      database: "default",
      databases: [],
      direction: "asc",
      limit: 50,
      offset: 0,
      relationships: [],
      rows: [],
      search: "",
      tables: [],
      total: 0,
    },
    {
      database: "default",
      databases: ["default"],
      direction: "sideways",
      limit: 50,
      offset: 0,
      relationships: [],
      rows: [],
      search: "",
      tables: [],
      total: 0,
    },
  ])("rejects an unusable inspection payload", (value) => {
    expect(() => parseConsoleDatabase(value)).toThrow("database inspection");
  });
});
