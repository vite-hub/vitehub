// The database landing demo. Ported from the landing preview (preview/demos/database.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// POST with no title fails validation before the insert
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "database",
  "type": "code-result",
  "label": "Node · SQLite",
  "summary": "A POST adds note 1, Buy milk, and returns the row. A GET reads it back by id. A POST with no title fails validation.",
  "files": [
    {
      "path": "src/database.ts",
      "code": "import { defineDatabase } from 'vite-hub/database'\nimport {\n  integer,\n  sqliteTable,\n  text,\n} from 'drizzle-orm/sqlite-core'\n\n// Your tables, written with Drizzle\nexport default defineDatabase({\n  schema: {\n    notes: sqliteTable('notes', {\n      id: integer('id').primaryKey(),\n      title: text('title').notNull(),\n    }),\n  },\n})"
    },
    {
      "path": "server/api/notes.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'h3'\nimport * as v from 'valibot'\nimport { useDatabase } from 'vite-hub/database'\n\n// Add a note and return the new row\nexport default defineEventHandler(async (event) => {\n  const body = await readValidatedBody(event, v.object({ title: v.string() }))\n  const { db, schema } = useDatabase('default')\n\n  const [note] = await db\n    .insert(schema.notes)\n    .values({ title: body.title })\n    .returning()\n  return note\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    host: 'node',\n    // On Node, tables are saved in local SQLite\n    database: true,\n  },\n})",
    "nitro": "import { nitro } from 'nitro/vite'\nimport { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // On Node, tables are saved in local SQLite\n      database: true,\n    }),\n    nitro(),\n  ],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // On Node, tables are saved in local SQLite\n      database: true,\n    }),\n  ],\n})"
  },
  "code": [
    {
      "path": "src/database.ts",
      "lines": [
        "notes: sqliteTable('notes', {",
        "  id: integer('id').primaryKey(),",
        "  title: text('title').notNull(),",
        "}),"
      ]
    },
    {
      "path": "server/api/notes.post.ts",
      "lines": [
        "const body = await readValidatedBody(event, v.object({ title: v.string() }))",
        "const [note] = await db",
        "  .insert(schema.notes)",
        "  .values({ title: body.title })",
        "  .returning()"
      ]
    }
  ],
  "rows": [
    {
      "id": "add",
      "req": "POST /api/notes · { \"title\": \"Buy milk\" }",
      "status": "200",
      "tone": "ok",
      "body": "{ \"id\": 1, \"title\": \"Buy milk\" }"
    },
    {
      "id": "get",
      "req": "GET /api/notes/1",
      "status": "200",
      "tone": "ok",
      "body": "{ \"id\": 1, \"title\": \"Buy milk\" }"
    },
    {
      "id": "bad",
      "req": "POST /api/notes · { }",
      "status": "400",
      "tone": "err",
      "body": "title: expected a string · nothing inserted"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        4
      ],
      "show": "add",
      "hot": "add"
    },
    {
      "at": 1300,
      "line": [
        5,
        6,
        7,
        8
      ],
      "hot": "add"
    },
    {
      "at": 2600,
      "line": [],
      "show": "get",
      "hot": "get"
    },
    {
      "at": 3900,
      "line": [
        4,
        2
      ],
      "show": "bad",
      "hot": "bad"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "SQLite, libSQL, or Postgres"
    ],
    [
      "Cloudflare",
      "D1"
    ],
    [
      "Vercel",
      "libSQL, D1, or Postgres"
    ],
    [
      "Netlify",
      "libSQL, D1, or Postgres"
    ],
    [
      "Deno",
      "libSQL, D1, or Postgres"
    ]
  ],
  "off": []
};

export default spec;
