import { DatabaseSync } from "node:sqlite"

import { describe, expect, it } from "vitest"

import { addStatementBreakpoints, findDataLoss, isNoTransactionMigration, quoteIdentifier, splitSqlStatements, withoutNewTableDataLoss } from "../src/internal/migration-sql.ts"

it("preserves same-line statements in a whole script with existing breakpoints", () => {
  const sql = "CREATE TABLE notes (id INTEGER);\n--> statement-breakpoint\nINSERT INTO notes VALUES (1); INSERT INTO notes VALUES (2);"
  const rewritten = addStatementBreakpoints(sql)
  expect(rewritten.split("--> statement-breakpoint")).toHaveLength(3)
  using database = new DatabaseSync(":memory:")
  database.exec(rewritten)
  expect(database.prepare("SELECT id FROM notes ORDER BY id").all()).toEqual([{ id: 1 }, { id: 2 }])
})

it("keeps a Postgres dollar-quoted body in one statement", () => {
  const fn = "CREATE FUNCTION f() RETURNS integer LANGUAGE plpgsql AS $body$ BEGIN PERFORM 'a;b'; RETURN 1; END; $body$;"
  const trigger = "CREATE TRIGGER t BEFORE UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION f();"
  expect(splitSqlStatements(`${fn}\n${trigger}\nSELECT $$;$$;`, "postgresql")).toEqual([fn, trigger, "SELECT $$;$$;"])
  expect(addStatementBreakpoints(`${trigger}\n${fn}`, "postgresql").split("--> statement-breakpoint")).toHaveLength(2)
  expect(splitSqlStatements("SELECT $1; SELECT 2;", "postgresql")).toEqual(["SELECT $1;", "SELECT 2;"])
})

it("does not mistake dollar signs in SQLite identifiers for quotes", () => {
  const sql = "CREATE TABLE café$archive$ (id INTEGER); CREATE TABLE notes (id INTEGER);"
  expect(addStatementBreakpoints(sql)).toContain(";\n--> statement-breakpoint\n CREATE TABLE notes")
  expect(splitSqlStatements(sql)).toHaveLength(2)
})

it("reads -- vitehub:no-transaction only on the first line that is not blank", () => {
  expect(isNoTransactionMigration("\n  -- vitehub:no-transaction\nCREATE INDEX CONCURRENTLY i ON t (c);")).toBe(true)
  expect(isNoTransactionMigration("CREATE TABLE t (c integer);\n-- vitehub:no-transaction")).toBe(false)
  expect(isNoTransactionMigration("-- vitehub:no-transaction later")).toBe(false)
  expect(isNoTransactionMigration("-- vitehub:no-transaction\r\nVACUUM t;")).toBe(true)
})

it("splits a -- vitehub:no-transaction file into single statements across breakpoints", () => {
  const sql = [
    "-- vitehub:no-transaction",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS a ON t (id); VACUUM t;",
    "--> statement-breakpoint",
    "DO $body$ BEGIN PERFORM 1; RAISE NOTICE 'a;b'; END $body$;",
    "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;",
    "SELECT 'it''s; fine', price$1 FROM t;",
  ].join("\n")
  expect(splitSqlStatements(sql, "postgresql")).toEqual([
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS a ON t (id);",
    "VACUUM t;",
    "DO $body$ BEGIN PERFORM 1; RAISE NOTICE 'a;b'; END $body$;",
    "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;",
    "SELECT 'it''s; fine', price$1 FROM t;",
  ])
})

function reasons(sql: string | string[], before?: Map<string, string[]>) {
  return findDataLoss(Array.isArray(sql) ? sql : [sql], before).map(loss => loss.reason)
}

describe("migration data loss", () => {
  it.each([
    ["DROP TABLE `notes`;", "drops table \"notes\""],
    ["DROP TABLE IF EXISTS \"public\".\"notes\" CASCADE;", "drops table \"notes\""],
    ["ALTER TABLE `notes` DROP COLUMN `body`;", "drops column \"body\" from \"notes\""],
    ["ALTER TABLE \"notes\" DROP COLUMN IF EXISTS \"body\";", "drops column \"body\" from \"notes\""],
    ["alter table notes drop body;", "drops column \"body\" from \"notes\""],
    ["TRUNCATE TABLE \"notes\";", "deletes every row of \"notes\""],
    ["DELETE FROM `notes`;", "deletes every row of \"notes\""],
    ["DELETE FROM \"where\";", "deletes every row of \"where\""],
    ["DROP SCHEMA \"reports\" CASCADE;", "drops schema \"reports\""],
  ])("flags %s", (sql, reason) => {
    expect(reasons(sql)).toEqual([reason])
  })

  it.each([
    "CREATE TABLE `notes` (`id` integer PRIMARY KEY NOT NULL);",
    "ALTER TABLE `notes` ADD `body` text;",
    "ALTER TABLE \"notes\" DROP CONSTRAINT \"notes_owner_fk\";",
    "ALTER TABLE \"notes\" ALTER COLUMN \"body\" DROP NOT NULL;",
    "ALTER TABLE \"notes\" DROP DEFAULT;",
    "DELETE FROM `notes` WHERE `id` = 1;",
    "DELETE FROM `notes` WHERE `label` = 'WHERE';",
    "DROP INDEX `notes_title_idx`;",
    "INSERT INTO `notes` (`title`) VALUES ('DROP TABLE notes; DELETE FROM notes');",
    "-- DROP TABLE notes;\nCREATE INDEX `notes_title_idx` ON `notes` (`title`);",
  ])("keeps %s", (sql) => {
    expect(reasons(sql)).toEqual([])
  })

  it("splits statements outside quotes and comments", () => {
    expect(splitSqlStatements("SELECT '; -- not a comment'; /* ; */ DROP TABLE `a``b`; -- ;\nSELECT 1")).toEqual(["SELECT '; -- not a comment';", "DROP TABLE `a``b`;", "SELECT 1"])
  })

  const rebuild = [
    "PRAGMA foreign_keys=OFF;",
    "CREATE TABLE `__new_notes` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL\n);\n",
    "INSERT INTO `__new_notes`(\"id\", \"title\") SELECT \"id\", \"title\" FROM `notes`;",
    "DROP TABLE `notes`;",
    "ALTER TABLE `__new_notes` RENAME TO `notes`;",
    "PRAGMA foreign_keys=ON;",
  ]

  it("accepts a SQLite table rebuild that copies every column", () => {
    expect(reasons(rebuild, new Map([["notes", ["id", "title"]]]))).toEqual([])
  })

  it("flags a SQLite table rebuild that leaves out a column", () => {
    expect(reasons(rebuild, new Map([["notes", ["id", "title", "body"]]]))).toEqual([
      "rebuilds table \"notes\" without column \"body\"",
    ])
  })

  it("flags a SQLite table rebuild that runs the ON DELETE action of a referencing table", () => {
    const references = new Map([["notes", [
      { table: "comments", columns: ["note_id"], onDelete: "CASCADE" },
      { table: "pins", columns: ["note_id"], onDelete: "SET NULL" },
    ]]])
    const [loss] = findDataLoss(rebuild, new Map([["notes", ["id", "title"]]]), references)
    expect(loss).toMatchObject({
      reason: "rebuilds table \"notes\", and dropping the old table deletes the rows of \"comments\".\"note_id\" (ON DELETE CASCADE), clears \"pins\".\"note_id\" (ON DELETE SET NULL)",
      statement: "DROP TABLE `notes`;",
      tables: ["comments", "pins"],
    })
  })

  it("retains losses through a new cascading intermediate table, including cycles", () => {
    const references = new Map([
      ["notes", [{ table: "membership", columns: ["note_id"], onDelete: "CASCADE" }]],
      ["membership", [{ table: "document", columns: ["membership_id"], onDelete: "CASCADE" }]],
      ["document", [{ table: "membership", columns: ["document_id"], onDelete: "CASCADE" }]],
    ])
    const dataLoss = findDataLoss(rebuild, new Map([["notes", ["id", "title"]]]), references)
    expect(dataLoss[0]?.tables).toEqual(["membership", "document"])
    const filtered = withoutNewTableDataLoss([
      { statements: ["CREATE TABLE membership (id integer PRIMARY KEY);"], dataLoss: [] },
      { statements: rebuild, dataLoss },
    ])
    expect(filtered[1]?.dataLoss).toHaveLength(1)
  })

  it("accepts a SQLite table rebuild that only the table itself references", () => {
    expect(findDataLoss(rebuild, new Map([["notes", ["id", "title"]]]), new Map([["notes", [{ table: "notes", columns: ["parent_id"], onDelete: "CASCADE" }]]]))).toEqual([])
  })

  it("flags a SQLite table rebuild when the previous columns are unknown", () => {
    expect(reasons(rebuild)).toEqual([
      "rebuilds table \"notes\", and ViteHub cannot confirm that the copy keeps every column",
    ])
  })

  describe("in one run of pending migrations", () => {
    function runLosses(...migrations: string[][]) {
      const run = migrations.map(statements => ({ dataLoss: findDataLoss(statements, new Map()), statements }))
      return withoutNewTableDataLoss(run).flatMap(migration => migration.dataLoss.map(loss => loss.reason))
    }

    function runPostgresLosses(...migrations: string[][]) {
      const run = migrations.map(statements => ({ dataLoss: findDataLoss(statements, new Map(), undefined, "postgresql"), statements }))
      return withoutNewTableDataLoss(run, "postgresql").flatMap(migration => migration.dataLoss.map(loss => loss.reason))
    }

    const createNotes = ["CREATE TABLE `notes` (`id` integer PRIMARY KEY NOT NULL, `body` text);"]

    const createParent = ["CREATE TABLE `parent` (`id` integer PRIMARY KEY NOT NULL);"]

    it("keeps the loss on a new table that a table with older rows references with a foreign key of the run", () => {
      const addReference = ["ALTER TABLE `accounts` ADD `parent_id` integer REFERENCES parent(id) ON DELETE cascade;", "INSERT INTO `parent` (`id`) VALUES (1);", "UPDATE `accounts` SET `parent_id` = 1;"]
      expect(runLosses(createParent, addReference, ["DROP TABLE `parent`;"])).toEqual(["drops table \"parent\""])
      expect(runLosses(createParent, addReference, ["DELETE FROM `parent`;"])).toEqual(["deletes every row of \"parent\""])
      const rebuildAccounts = [
        "CREATE TABLE `__new_accounts` (`id` integer PRIMARY KEY, `parent_id` integer, FOREIGN KEY (`parent_id`) REFERENCES `parent`(`id`) ON DELETE cascade);",
        "INSERT INTO `__new_accounts`(\"id\") SELECT \"id\" FROM `accounts`;",
        "DROP TABLE `accounts`;",
        "ALTER TABLE `__new_accounts` RENAME TO `accounts`;",
      ]
      expect(runLosses(createParent, rebuildAccounts, ["DROP TABLE `parent`;"])).toContain("drops table \"parent\"")
    })

    it("accepts a drop of a new table that only new tables reference", () => {
      const createChild = ["CREATE TABLE `child` (`id` integer PRIMARY KEY, `parent_id` integer REFERENCES `parent`(`id`) ON DELETE cascade);"]
      expect(runLosses(createParent, createChild, ["DROP TABLE `child`;", "DROP TABLE `parent`;"])).toEqual([])
      expect(runLosses(createParent, createChild, ["DELETE FROM `parent`;"])).toEqual([])
    })

    it.each([
      ["main.parent", " parent", "accounts"],
      ['"Parent"', " parent", "accounts"],
      ["parent", '"parent"', "accounts"],
      ["parent", "'parent'", "'accounts'"],
    ])("keeps the loss through a SQLite foreign key to %s (%s)", (parent, referenceName, child) => {
      const create = [`CREATE TABLE ${parent} (id integer PRIMARY KEY);`]
      const reference = [`ALTER TABLE ${child} ADD COLUMN parent_id integer REFERENCES${referenceName}(id) ON DELETE CASCADE;`]
      expect(runLosses(create, reference, [`DROP TABLE ${parent};`])).toHaveLength(1)
      expect(runLosses(create, reference, [`DELETE FROM ${parent};`])).toHaveLength(1)
    })

    it("keeps the loss on a new table that an older table references in the previous snapshot", () => {
      const references = new Map([["parent", [{ table: "accounts", columns: ["parent_id"], onDelete: "CASCADE" }]]])
      for (const statement of ["DROP TABLE `parent`;", "DELETE FROM `parent`;"]) {
        const dataLoss = findDataLoss([statement], new Map(), references)
        expect(dataLoss[0]).toMatchObject({ reason: expect.stringContaining("deletes the rows of \"accounts\".\"parent_id\" (ON DELETE CASCADE)"), tables: ["parent", "accounts"] })
        expect(withoutNewTableDataLoss([{ dataLoss: [], statements: createParent }, { dataLoss, statements: [statement] }])[1]!.dataLoss).toHaveLength(1)
      }
    })

    it("accepts data loss on tables that an earlier migration of the run created", () => {
      expect(runLosses(createNotes, ["INSERT INTO `notes` (`id`) VALUES (1);", "DROP TABLE `notes`;"])).toEqual([])
      expect(runLosses(createNotes, ["ALTER TABLE `notes` DROP COLUMN `body`;", "DELETE FROM notes;"])).toEqual([])
      expect(runLosses(createNotes, ["ALTER TABLE `notes` RENAME TO `posts`;"], ["DROP TABLE `posts`;"])).toEqual([])
      expect(runLosses(createNotes, ["DROP TABLE `notes`;"], ["DROP TABLE IF EXISTS `notes`;"])).toEqual([])
    })

    it("accepts a rebuild of a table that the run created, and a drop after it", () => {
      expect(runLosses(createNotes, rebuild, ["DROP TABLE `notes`;"])).toEqual([])
    })

    it("accepts a drop after a trigger that writes into another table", () => {
      const trigger = "CREATE TRIGGER `count_views` AFTER INSERT ON `views` BEGIN\n  INSERT OR IGNORE INTO `totals` (`id`, `n`) VALUES (NEW.id, 0);\n  UPDATE `totals` SET `n` = `n` + 1 WHERE `id` = NEW.id;\nEND;"
      expect(runLosses([...createNotes, trigger], ["DROP TABLE `notes`;"])).toEqual([])
    })

    it("keeps losses when a delete or cascade can fire a SQLite trigger", () => {
      const child = "CREATE TABLE child (id integer PRIMARY KEY, parent_id integer REFERENCES parent(id) ON DELETE SET NULL);"
      const trigger = "CREATE TRIGGER remove_account AFTER UPDATE OF parent_id ON child BEGIN DELETE FROM accounts WHERE id = OLD.id; END;"
      expect(runLosses([...createParent, child, trigger], ["DROP TABLE parent;"])).toEqual(["drops table \"parent\""])
      expect(runLosses([...createParent, child, trigger], ["DELETE FROM parent;"])).toEqual(["deletes every row of \"parent\""])
      expect(runLosses([...createParent, child, trigger], ["DROP TABLE child;"])).toEqual([])
    })

    it("flags data loss on tables that existed before the run", () => {
      expect(runLosses(["DROP TABLE `notes`;"])).toEqual(["drops table \"notes\""])
      expect(runLosses(["CREATE TABLE IF NOT EXISTS `notes` (`id` integer);"], ["DROP TABLE `notes`;"])).toEqual(["drops table \"notes\""])
      expect(runLosses(createNotes, ["DROP TABLE `notes`, `users`;"])).toEqual(["drops table \"notes\"; drops table \"users\""])
      expect(runLosses(createNotes, ["DROP SCHEMA `main`;"])).toEqual(["drops schema \"main\""])
    })

    it.each([
      "TABLE users",
      "TABLE ONLY \"public\".\"users\"",
      "TABLE notes UNION ALL TABLE users",
    ])("flags a copy of older rows with %s", (query) => {
      expect(runLosses(createNotes, [`CREATE TABLE copy AS ${query};`, "DROP TABLE copy;"])).toEqual(["drops table \"copy\""])
      expect(runLosses(
        [...createNotes, "CREATE TABLE copy (id integer);", "DROP TABLE copy;"],
        [`CREATE TABLE copy AS ${query};`, "DROP TABLE copy;"],
      )).toEqual(["drops table \"copy\""])
    })

    it("accepts a TABLE query that only copies rows from a table created by the run", () => {
      expect(runLosses(createNotes, ["CREATE TABLE copy AS TABLE notes;", "DROP TABLE copy;"])).toEqual([])
    })

    it("flags older rows copied by INSERT with a TABLE query", () => {
      expect(runLosses(createNotes, ["INSERT INTO notes TABLE users;", "DROP TABLE notes;"])).toEqual(["drops table \"notes\""])
    })

    it.each([
      "TRUNCATE TABLE ONLY notes, ONLY users;",
      "TRUNCATE ONLY notes, ONLY users;",
      "TRUNCATE TABLE ONLY notes, ONLY users RESTART IDENTITY;",
    ])("checks every target of %s", (statement) => {
      expect(runLosses(createNotes, [statement])).toEqual(["deletes every row of \"notes\"; deletes every row of \"users\""])
      expect(runLosses([...createNotes, "CREATE TABLE users (id integer);"], [statement])).toEqual([])
    })

    it("records qualified TRUNCATE targets separately", () => {
      const statement = "TRUNCATE TABLE ONLY \"public\".\"notes\", ONLY \"public\".\"users\";"
      expect(findDataLoss([statement])).toEqual([{
        reason: "deletes every row of \"notes\"; deletes every row of \"users\"",
        statement,
        tables: ["public.notes", "public.users"],
      }])
    })

    it.each(["notes", '"notes"'])("retains an unqualified PostgreSQL loss on %s after the run dropped or renamed the table", (name) => {
      expect(runPostgresLosses(
        [`CREATE TABLE ${name} (id integer);`],
        [`DROP TABLE ${name};`, `DROP TABLE ${name};`],
      )).toEqual(['drops table "notes"'])
      expect(runPostgresLosses(
        [`CREATE TABLE ${name} (id integer);`],
        [`ALTER TABLE ${name} RENAME TO posts;`, `DROP TABLE ${name};`, "DROP TABLE posts;"],
      )).toEqual(['drops table "notes"'])
    })

    it("accepts PostgreSQL losses on an unqualified table that the run created, as Drizzle Kit writes them", () => {
      const createAccount = ['CREATE TABLE "account" (\n\t"id" serial PRIMARY KEY,\n\t"issuer" text\n);']
      expect(runPostgresLosses(createAccount, ['ALTER TABLE "account" DROP COLUMN "issuer";'])).toEqual([])
      expect(runPostgresLosses(createAccount, ['CREATE INDEX "account_issuer" ON "account" ("issuer");'], ['DROP TABLE "account";'])).toEqual([])
      expect(runPostgresLosses(['ALTER TABLE "account" DROP COLUMN "issuer";'])).toEqual(['drops column "issuer" from "account"'])
      expect(runPostgresLosses(['CREATE TABLE IF NOT EXISTS "account" ("id" serial);'], ['ALTER TABLE "account" DROP COLUMN "issuer";'])).toEqual(['drops column "issuer" from "account"'])
    })

    it.each([
      'ALTER TABLE public."account" RENAME TO staging;',
      'DROP TABLE public."account";',
      'INSERT INTO public."account" SELECT * FROM public.legacy;',
      'UPDATE public."account" SET issuer = (SELECT max(issuer) FROM public.legacy);',
    ])("retains an unqualified PostgreSQL loss after a possible alias is changed: %s", (statement) => {
      const dropColumn = 'ALTER TABLE account DROP COLUMN issuer;'
      const losses = runPostgresLosses(['CREATE TABLE "account" (issuer text);'], [statement], [dropColumn])
      expect(losses).toContain('drops column "issuer" from "account"')
    })

    it.each([
      ["account", "public.account"],
      ["public.account", "account"],
    ])("retains PostgreSQL losses on %s with a foreign key referencing %s", (table, parent) => {
      const create = [`CREATE TABLE ${table} (id integer PRIMARY KEY);`]
      const reference = [`ALTER TABLE public.legacy ADD FOREIGN KEY (account_id) REFERENCES ${parent}(id) ON DELETE CASCADE;`]
      expect(runPostgresLosses(create, reference, [`DELETE FROM ${table};`])).toEqual(['deletes every row of "account"'])
      const renamed = table.replace("account", "staging")
      expect(runPostgresLosses(create, reference, [`ALTER TABLE ${table} RENAME TO staging;`, `DELETE FROM ${renamed};`]))
        .toEqual(['deletes every row of "staging"'])
    })

    it("does not track a PostgreSQL table that can disappear at commit", () => {
      const dropColumn = 'ALTER TABLE account DROP COLUMN issuer;'
      expect(runPostgresLosses(["CREATE TABLE account (id integer) ON COMMIT DROP;"], [dropColumn]))
        .toEqual(['drops column "issuer" from "account"'])
      expect(runPostgresLosses([`CREATE TABLE account (issuer text DEFAULT 'ON COMMIT DROP');`], [dropColumn])).toEqual([])
    })

    it.each([
      "SET search_path TO archive, public;",
      "SET LOCAL search_path TO archive;",
      "RESET search_path;",
      "SELECT set_config('search_path', 'archive', true);",
      "DO $$ BEGIN PERFORM set_config('search_path', 'archive', true); END $$;",
      "CREATE SCHEMA archive;",
      "DROP SCHEMA public CASCADE;",
      "CREATE TEMP TABLE \"account\" (\"id\" serial);",
    ])("retains unqualified PostgreSQL losses after a statement that can change the search path: %s", (statement) => {
      const losses = runPostgresLosses(['CREATE TABLE "account" ("id" serial);'], [statement], ['CREATE TABLE "session" ("id" serial);', 'DROP TABLE "account";', 'DROP TABLE "session";'])
      expect(losses.filter(loss => loss.startsWith("drops table"))).toEqual(['drops table "account"', 'drops table "session"'])
    })

    it("accepts PostgreSQL losses with a stable schema-qualified identity", () => {
      expect(runPostgresLosses(
        ['CREATE TABLE "public"."notes" (id integer);'],
        ["TRUNCATE ONLY public.notes RESTRICT;", "DROP TABLE public.notes;", "DROP TABLE IF EXISTS public.notes;"],
      )).toEqual([])
    })

    it("does not confuse a PostgreSQL table name containing a dot with a qualified name", () => {
      expect(runPostgresLosses(
        ['CREATE TABLE "public.notes" (id integer);'],
        ['DROP TABLE "public.notes";', 'DROP TABLE "public.notes";'],
      )).toEqual(['drops table "public.notes"'])
    })

    it("keeps the warning when a prepared PostgreSQL query can copy older rows", () => {
      expect(runPostgresLosses(
        ["PREPARE previous AS SELECT * FROM legacy;", "CREATE TABLE notes AS EXECUTE previous;"],
        ["DROP TABLE notes;"],
      )).toEqual(['drops table "notes"'])
    })

    it("retains a qualified PostgreSQL copy when its unqualified source can resolve elsewhere", () => {
      expect(runPostgresLosses(
        ["CREATE TABLE public.notes (id integer);", "CREATE TABLE public.copy AS TABLE notes;"],
        ["DROP TABLE public.copy;"],
      )).toEqual(['drops table "copy"'])
    })

    it.each([
      "INSERT INTO notes SELECT * FROM public.users;",
      "UPDATE notes SET id = (SELECT max(id) FROM public.users);",
    ])("invalidates qualified PostgreSQL tables after an unqualified write: %s", (statement) => {
      expect(runPostgresLosses(["CREATE TABLE public.notes (id integer);"], [statement, "DROP TABLE public.notes;"])).toEqual(['drops table "notes"'])
    })

    it("invalidates a qualified PostgreSQL name after renaming an older table to it", () => {
      expect(runPostgresLosses(
        ["CREATE TABLE public.notes (id integer);", "DROP TABLE public.notes;"],
        ["ALTER TABLE public.users RENAME TO notes;"],
        ["DROP TABLE public.notes;"],
      )).toEqual(['drops table "notes"'])
    })

    it("preserves the source schema when renaming a new PostgreSQL table", () => {
      expect(runPostgresLosses(
        ['CREATE TABLE "my.schema"."fresh" (id integer);'],
        ['ALTER TABLE "my.schema"."fresh" RENAME TO "archived.table";'],
        ['DROP TABLE "my.schema"."archived.table";'],
      )).toEqual([])
      expect(runPostgresLosses(
        ["CREATE TABLE public.fresh (id integer);"],
        ["ALTER TABLE public.fresh RENAME TO archived;"],
        ["DROP TABLE public.archived;"],
      )).toEqual([])
    })

    it("invalidates a tracked PostgreSQL destination after a schema move", () => {
      expect(runPostgresLosses(
        ["CREATE TABLE archive.fresh (id integer);", "DROP TABLE archive.fresh;"],
        ["ALTER TABLE public.fresh SET SCHEMA archive;"],
        ["DROP TABLE archive.fresh;"],
      )).toEqual(['drops table "fresh"'])
    })

    it.each([
      "CREATE TEMP TABLE notes (id integer);",
      "CREATE TEMPORARY TABLE IF NOT EXISTS notes (id integer);",
      "CREATE TABLE temp.notes (id integer);",
    ])("retains SQLite losses after temporary tables can shadow permanent tables: %s", (statement) => {
      expect(runLosses(
        [statement],
        ["DROP TABLE notes;", "DROP TABLE notes;"],
      )).toEqual(['drops table "notes"', 'drops table "notes"'])
      expect(runLosses(
        ["CREATE TABLE notes (id integer);", statement],
        ["DROP TABLE notes;", "DROP TABLE notes;", "DROP TABLE notes;"],
      )).toEqual(['drops table "notes"', 'drops table "notes"', 'drops table "notes"'])
    })

    it.each([
      "TRUNCATE public.fresh CASCADE;",
      "TRUNCATE TABLE ONLY public.fresh RESTART IDENTITY CASCADE;",
      "TRUNCATE public.fresh;",
      "TRUNCATE TABLE public.fresh * RESTRICT;",
      "TRUNCATE TABLE ONLY public.fresh, public.other;",
    ])("retains implicit PostgreSQL targets of %s", (statement) => {
      const losses = runPostgresLosses(
        ["CREATE TABLE public.fresh (id integer PRIMARY KEY);", "INSERT INTO public.fresh VALUES (1);", "CREATE TABLE public.other (id integer);"],
        ["ALTER TABLE public.existing ADD CONSTRAINT fresh_fk FOREIGN KEY (id) REFERENCES public.fresh (id);"],
        [statement],
      )
      expect(losses).toEqual([statement.includes("public.other")
        ? 'deletes every row of "fresh"; deletes every row of "other"'
        : 'deletes every row of "fresh"'])
      expect(findDataLoss([statement])[0]?.tables).toEqual([])
    })

    it("does not treat a quoted TRUNCATE target as a CASCADE clause", () => {
      expect(runPostgresLosses(['CREATE TABLE public."cascade" (id integer);'], ['TRUNCATE ONLY public."cascade";'])).toEqual([])
    })

    it.each(["TRUNCATE public.fresh;", "DELETE FROM public.fresh;"])("retains %s after adding a pre-existing descendant", (statement) => {
      expect(runPostgresLosses(
        ["CREATE TABLE public.fresh (id integer);"],
        ["ALTER TABLE public.existing INHERIT public.fresh;"],
        [statement],
      )).toEqual(['deletes every row of "fresh"'])
    })

    it("flags truncation after attaching a pre-existing partition", () => {
      expect(runLosses(
        ["CREATE TABLE fresh (id integer) PARTITION BY RANGE (id);"],
        ["ALTER TABLE fresh ATTACH PARTITION existing FOR VALUES FROM (0) TO (100);"],
        ["TRUNCATE TABLE fresh;"],
      )).toEqual(["deletes every row of \"fresh\""])
    })

    it("flags data loss on a new table that holds rows of an older table", () => {
      expect(runLosses(rebuild, ["DROP TABLE `notes`;"])).toEqual([
        "rebuilds table \"notes\", and ViteHub cannot confirm that the copy keeps every column",
        "drops table \"notes\"",
      ])
      expect(runLosses(createNotes, ["INSERT INTO `notes` SELECT * FROM `users`;", "DROP TABLE `notes`;"])).toEqual(["drops table \"notes\""])
      expect(runLosses(createNotes, ["UPDATE `notes` SET `body` = (SELECT `name` FROM `users`);", "DROP TABLE `notes`;"])).toEqual(["drops table \"notes\""])
      expect(runLosses(["CREATE TABLE `copy` AS SELECT * FROM `users`;", "DROP TABLE `copy`;"])).toEqual(["drops table \"copy\""])
      expect(runLosses([...createNotes, "CREATE TABLE `copy` (`id` integer);"], ["INSERT INTO `copy` SELECT `id` FROM `notes`, `users`;", "DROP TABLE `copy`;"])).toEqual(["drops table \"copy\""])
      expect(runLosses(["CREATE TABLE `posts` (`id` integer);", "DROP TABLE `posts`;"], ["ALTER TABLE `users` RENAME TO `posts`;"], ["DROP TABLE `posts`;"])).toEqual(["drops table \"posts\""])
      expect(runLosses(createNotes, ["CREATE TRIGGER `copy_users` AFTER INSERT ON `users` BEGIN INSERT INTO `notes` SELECT * FROM `users`; END;"], ["DROP TABLE `notes`;"])).toEqual(["drops table \"notes\""])
    })
  })
})

it("quotes an identifier and doubles the quotes inside it", () => {
  expect(quoteIdentifier("notes")).toBe('"notes"')
  expect(quoteIdentifier('we"ird')).toBe('"we""ird"')
})
