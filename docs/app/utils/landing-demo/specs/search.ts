import type { RuleSpec } from "../types";

const definition = `import { asc, gt } from 'drizzle-orm'
import { useDatabase } from 'vite-hub/database'
import { defineSearch } from 'vite-hub/search'

export default defineSearch({
  fields: ['title', 'body'],
  rows: ({ after, limit }) => {
    const { db, schema } = useDatabase('default')
    return db.select({ id: schema.posts.id, title: schema.posts.title, body: schema.posts.body })
      .from(schema.posts)
      .where(after ? gt(schema.posts.id, after) : undefined)
      .orderBy(asc(schema.posts.id))
      .limit(limit)
  },
})`;

const route = `import { desc, eq } from 'drizzle-orm'
import { defineEventHandler, getQuery } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'
import { useSearch } from 'vite-hub/search'

export default defineEventHandler(async (event) => {
  const { db, schema } = useDatabase('default')
  const match = useSearch('posts').match(String(getQuery(event).q ?? ''))
  return await db.select({ title: schema.posts.title, snippet: match.snippet })
    .from(schema.posts)
    .innerJoin(match, eq(match.id, schema.posts.id))
    .where(eq(schema.posts.published, true))
    .orderBy(desc(match.score))
    .limit(20)
})`;

const spec: RuleSpec = {
  key: "search",
  type: "rule",
  label: "Node · Database",
  summary: "The query finds words by their start, with no case and no accents. The draft post matches the words, but the route keeps only published posts, so it never comes back.",
  files: [
    { path: "server/search/posts.ts", code: definition },
    { path: "server/api/search.get.ts", code: route },
  ],
  code: [
    {
      path: "server/search/posts.ts",
      lines: ["fields: ['title', 'body'],"],
    },
    {
      path: "server/api/search.get.ts",
      lines: [
        "const match = useSearch('posts').match(String(getQuery(event).q ?? ''))",
        ".innerJoin(match, eq(match.id, schema.posts.id))",
        ".where(eq(schema.posts.published, true))",
      ],
    },
  ],
  rows: [
    {
      id: "prefix",
      req: "GET /api/search?q=block edi",
      status: "200",
      tone: "ok",
      verdict: "allow",
      body: "[{ \"title\": \"Block editor\", \"snippet\": \"[Block] [editor] for long posts\" }]",
    },
    {
      id: "accents",
      req: "GET /api/search?q=cafe",
      status: "200",
      tone: "ok",
      verdict: "allow",
      body: "[{ \"title\": \"Café menu\", \"snippet\": \"[Café] menu of the week\" }]",
    },
    {
      id: "draft",
      req: "GET /api/search?q=launch",
      status: "200",
      verdict: "deny",
      body: "[] · the draft post matches, but it is not published",
    },
  ],
  primaryFiles: {
    prefix: "server/api/search.get.ts",
  },
  steps: [
    { line: [0, 1, 2], show: "prefix", hot: "prefix" },
    { line: 1, show: "accents", hot: "accents" },
    { line: 3, show: "draft", hot: "draft" },
  ],
  hosts: [
    ["Node, Docker", "Database"],
    ["Cloudflare", "Database"],
    ["Vercel", "Database"],
    ["Netlify", "Database"],
  ],
  off: [],
};

export default spec;
