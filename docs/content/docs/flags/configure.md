---
title: Configure Flags
description: Define flags, change them with no deploy, let users choose, and keep cached pages free of other users' values.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-settings
---

## Define the flags

`server/flags.ts` has one `defineFlags()` default export. Each key is a flag name:

```ts [server/flags.ts]
import { defineFlags } from 'vite-hub/flags'

export default defineFlags({
  newEditor: { description: 'The new editor.', default: false, public: true, userChoice: true },
  listLayout: { values: ['list', 'grid'], default: 'list', public: true },
  fastImport: { default: ({ user }) => user?.role === 'admin' },
})
```

| Option | What it does |
| --- | --- |
| `default` | The value when no rule and no choice applies. A function gets `{ user }` and returns the value. |
| `values` | The string values of the flag. Without `values`, the flag is `true` or `false`. |
| `public` | Send the value to the browser. Without it, only server code reads the flag. |
| `userChoice` | Let each signed-in user set an own value with `setFlagChoice()`. |
| `description` | Text for the Console and `vitehub flags list`. |

A wrong name, an empty or repeated value, or a default outside `values` stops the build.

## Change a flag with no deploy

A stored rule changes the value for the next request. Store a rule with the CLI or MCP. You can also inspect flags and clear stored rules in the Console:

```bash
vitehub flags set newEditor true                       # everyone
vitehub flags set newEditor true --users <user-id>     # one user
vitehub flags set newEditor true --roles admin         # a role
vitehub flags set newEditor true --percent 10          # 10% of signed-in users
vitehub flags clear newEditor                          # back to choices and the default
```

Each `set` replaces the flag's stored rule, so pass every condition in one call. A rule with `users`, `roles`, and `percent` matches when any one of them matches. `percent` puts each user in the same bucket each time, so the users in 10% are also in 20%. Visitors who are not signed in never match a rule with conditions.

Check which value a user gets and why with `vitehub flags explain`. Because `explain` does not look up a user's role from Auth, pass `--role` to check a rule or `default` that reads `user.role`:

```bash
vitehub flags explain newEditor <user-id> --role admin
```

## Let users choose

A flag with `userChoice: true` takes a value from each signed-in user. Set it from Vue:

```ts
import { setFlagChoice } from 'vite-hub/flags/vue'

const [error] = await setFlagChoice('newEditor', true)
if (error) console.error(error.code)
await setFlagChoice('newEditor', null) // clear the choice
```

Or from server code with `setFlagChoice(event, 'newEditor', true)`. Both return `[error, data]`. Flags without `userChoice: true` refuse a choice with [`FLAGS_CHOICE_REFUSED`](/docs/flags/diagnostics/flags_choice_refused). The browser can choose only flags that also have `public: true`.

ViteHub reads the value in this order:

1. A stored rule without conditions. Use it as a kill switch: it wins over every choice.
2. The user's own choice.
3. A stored rule with conditions that match the user.
4. The default in code.

## Cached pages

Values of one user never go into HTML that a cache can share. On a route with `swr`, `isr`, `cache`, or `prerender` rules, or when Auth fails while Nuxt renders on the server, the page renders with the values for a visitor who is not signed in, and the browser reads its own values after hydration. The flags route answers `Cache-Control: private, no-store`. In Nuxt, `useFlags()` clears the previous user's values and asks again after sign-in or sign-out, and refreshes after `setFlagChoice()`. In a plain Vite app, call `refreshFlags()` after sign-in or sign-out and catch errors: when the request fails, `refreshFlags()` clears the values and throws so the previous user's values do not stay on the page.

## Measure a flag with Analytics

Record a flag's value as a property on an [Analytics](/docs/analytics) event, then group by `props.<flag>` to compare outcomes:

```ts [server/api/publish.post.ts]
import { analytics } from 'vite-hub/analytics'
import { useFlags } from 'vite-hub/flags'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const flags = await useFlags(event)
  const [error] = await analytics.track(
    'document_published',
    { newEditor: flags.newEditor },
    { event },
  )
  if (error) console.error(error.code, error.why)
  return { ok: true }
})
```

Compare the counts per flag value with `analytics.query()`:

```ts [server/api/analytics/editor-comparison.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, rows] = await analytics.query({
    event: 'document_published',
    by: 'props.newEditor',
    since: '7d',
  })
  if (error) return { error: error.code }
  // rows: [{ group: 'true', value: 42 }, { group: 'false', value: 18 }]
  return { rows }
})
```

Boolean flag values appear in `group` as `'true'` and `'false'`. Pass `metric: 'visitors'` or `metric: 'users'` to count distinct visitors or signed-in users instead of total events.
