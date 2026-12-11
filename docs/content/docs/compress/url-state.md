---
title: Compressed URL state
description: Store JSON state in a URL query or hash with useUrlState(), encodeUrlState(), and decodeUrlState().
navigation.title: URL state
navigation.order: 5
icon: i-lucide-link
---

## Public imports

| Import | Use |
| --- | --- |
| `useUrlState` from `vite-hub/compress/vue` | Bind a Vue `ref` to a compressed query or hash parameter. Auto-imported in Nuxt when `@vite-hub/compress` is installed. |
| `encodeUrlState`, `decodeUrlState` from `vite-hub/compress/url` | Encode and decode compressed JSON strings outside Vue. Also re-exported from `vite-hub/compress/vue`. |

## Sync query filters with `useUrlState`

`useUrlState(key, initial, options)` reads the parameter on setup, returns a reactive `Ref<T>`, and writes changes back after a debounce delay. When the value equals `initial`, ViteHub removes the parameter from the URL and keeps all other parameters intact.

```vue [app/pages/items.vue]
<script setup lang="ts">
import { useUrlState } from 'vite-hub/compress/vue'

const filters = useUrlState('f', {
  page: 1,
  query: '',
  tags: [] as string[],
})
</script>

<template>
  <input v-model="filters.query" placeholder="Filter items">
</template>
```

| Option | Default | Meaning |
| --- | --- | --- |
| `hash` | `false` | Store state in the URL hash (`#key=...`) instead of the query string (`?key=...`). |
| `history` | `"replace"` | Replace the current entry, or pass `"push"` to add a history entry for Back and Forward. |
| `debounce` | `300` | Wait time in milliseconds after the last change before writing to the URL. |
| `schema` | `undefined` | A synchronous Standard Schema that validates and narrows the decoded value. |
| `migrate` | `undefined` | A function that reads a parameter in an older format. See [Keep old links working](#keep-old-links-working). |

## Keep old links working

When a page already stores state in a parameter in another format, such as `btoa(JSON.stringify(value))`, pass `migrate` so links people already shared keep working. `useUrlState` calls it when the parameter is not in the compressed format. If the result passes `schema`, the page uses it and rewrites the parameter in the compressed format on load. If `migrate` throws or returns `undefined`, the page uses `initial` and leaves the URL as it is.

Migration replaces the current history entry, even with `history: 'push'`. It preserves an explicit legacy value even when it equals the current default.

```vue [app/pages/[...pkg].vue]
<script setup lang="ts">
import { useUrlState } from 'vite-hub/compress/vue'

const colors = useUrlState<Record<string, string>>('colors', {}, {
  migrate: raw => JSON.parse(atob(raw)),
})
</script>
```

## Store playground state in the hash

Set `hash: true` for larger editor or WebContainer playground state. The browser keeps the hash on the client and never sends it to the server in an HTTP request.

```vue [app/pages/playground.vue]
<script setup lang="ts">
import { useUrlState } from 'vite-hub/compress/vue'

const playground = useUrlState(
  'code',
  { files: { 'index.ts': 'export const ok = true\n' } },
  { hash: true, debounce: 400 },
)
</script>
```

## Validate with a Standard Schema

Pass any synchronous Standard Schema, such as a Valibot or Zod schema, in `options.schema`. When the URL is corrupt or fails validation, `useUrlState` returns a deep clone of `initial` and leaves the URL as it is until the next write.

```ts
import * as v from 'valibot'
import { useUrlState } from 'vite-hub/compress/vue'

const FiltersSchema = v.object({
  page: v.pipe(v.number(), v.minValue(1)),
  sort: v.picklist(['asc', 'desc']),
})

const filters = useUrlState(
  'f',
  { page: 1, sort: 'asc' },
  { schema: FiltersSchema },
)
```

An async schema throws a diagnostic error on setup because `useUrlState` resolves its initial value synchronously. See [Compress diagnostics](/docs/compress/diagnostics).

## Encode and decode outside Vue

Use `vite-hub/compress/url` in scripts, workers, or non-Vue code. The entry imports no Vue runtime and no Node modules.

```ts
import { decodeUrlState, encodeUrlState } from 'vite-hub/compress/url'

const token = encodeUrlState({ page: 2, sort: 'desc' })
const value = decodeUrlState(token, { maxBytes: 65_536 })
```

`encodeUrlState(value)` serializes JSON, compresses it with raw deflate, encodes it as unpadded base64url, and prefixes `"1"`. It throws a diagnostic error when `value` is not JSON-serializable, such as `undefined`, a function, a symbol, or a circular object.

`decodeUrlState(text, options)` returns `undefined` instead of throwing when the input is missing, uses another version tag, contains invalid base64url or UTF-8, fails decompression, is not valid JSON, or exceeds `maxBytes` (1 MiB by default).

## Limits

- Hash state is browser-only. Servers do not receive URL hashes, so wrap hash-driven views in `<ClientOnly>` during SSR to avoid hydration mismatches.
- Use one `useUrlState` call for each URL key on a page. Two calls on the same key overwrite each other.
- Encoded state is compressed, not encrypted. Do not store secrets or private tokens in a URL.
- Keep query string state under about 2 kB to stay inside proxy and server header limits. Move larger payloads to `hash: true`.
