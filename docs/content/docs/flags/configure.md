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

A stored rule changes the value for the next request. Store it with the CLI, the Console, or MCP:

```bash
vitehub flags set newEditor true                       # everyone
vitehub flags set newEditor true --users user_1        # one user
vitehub flags set newEditor true --roles admin         # a role
vitehub flags set newEditor true --percent 10          # 10% of signed-in users
vitehub flags clear newEditor                          # back to choices and the default
```

A rule with `users`, `roles`, and `percent` matches when any one of them matches. `percent` puts each user in the same bucket each time, so the users in 10% are also in 20%. Users that are not signed in never match a rule with conditions.

## Let users choose

A flag with `userChoice: true` takes a value from each signed-in user. Set it from Vue:

```ts
import { setFlagChoice } from 'vite-hub/flags/vue'

const [error] = await setFlagChoice('newEditor', true)
if (error) console.error(error.code)
await setFlagChoice('newEditor', null) // clear the choice
```

Or from server code with `setFlagChoice(event, 'newEditor', true)`. Both return `[error, data]`. Flags without `userChoice` refuse a choice with [`FLAGS_CHOICE_REFUSED`](/docs/flags/diagnostics/flags_choice_refused). The browser can choose only flags that also have `public: true`.

ViteHub reads the value in this order:

1. A stored rule without conditions. Use it as a kill switch: it wins over every choice.
2. The user's own choice.
3. A stored rule with conditions that match the user.
4. The default in code.

## Cached pages

Values of one user never go into HTML that a cache can share. On a route with `swr`, `isr`, `cache`, or `prerender` rules, the page renders with the values for a visitor who is not signed in, and the browser asks for the user's values after hydration. The flags route answers `Cache-Control: private, no-store`. `useFlags()` in Vue asks again after sign-in, sign-out, and `setFlagChoice()`.
