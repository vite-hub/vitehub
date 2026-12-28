# Search in a Nitro app

A Nitro app with a ViteHub Database, a `posts` table, and one search index, `server/search/posts.ts`.

```sh
pnpm vitehub database generate
pnpm dev
SEARCH_E2E_URL=http://127.0.0.1:5173 pnpm e2e
```

`e2e.mjs` writes posts through the API and searches them. It checks that a draft never comes back from the route, also
when the index has it, that accents and the start of the last word match, and that a failed batch leaves no index entry.
It then adds a row to the table outside the index and checks that `vitehub search-index rebuild` adds it.
