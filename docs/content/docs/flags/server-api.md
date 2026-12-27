---
title: Flags server API
description: Read flags in server code and Vue, set a user's choice, and run the flags operations.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code
---

## `useFlags()`

```ts
import { useFlags } from 'vite-hub/flags'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const flags = await useFlags(event)
  return { newEditor: flags.newEditor }
})

const forJob = await useFlags({ user: { id: 'user_1', role: 'admin' } })
```

Pass the request event, or `{ user }` in jobs and scripts. With an event, Flags reads the signed-in user from [Auth](/docs/auth). It returns the value of every flag, with the type of `server/flags.ts`. One request reads the Database once, also when it calls `useFlags()` many times. When the Database fails, each flag gets its default for the user and Flags logs one error. When the Auth user read fails, the request gets the values of a visitor who is not signed in; Flags logs one error, except for a 4xx answer from Auth such as an expired session, which logs nothing.

## `setFlagChoice()`

```ts
import { setFlagChoice } from 'vite-hub/flags'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const [error] = await setFlagChoice(event, 'newEditor', true)
  if (error) throw error
  return { saved: true }
})
```

Stores the signed-in user's value for a flag with `userChoice: true`, or clears it when `value` is `null`. Returns `[error, data]`. See [Flags diagnostics](/docs/flags/diagnostics) for every error code.

## Vue

```ts
import { refreshFlags, setFlagChoice, useFlags } from 'vite-hub/flags/vue'
```

- `useFlags()` returns a reactive readonly object with the values of the `public` flags. A value is `undefined` until the first read completes; on uncached Nuxt pages, the server populates it during rendering. When Auth fails while Nuxt renders on the server, the page renders the values of a visitor who is not signed in, and the browser reads its own values after hydration.
- `refreshFlags()` asks the server again. Call it after sign-in or sign-out in a plain Vite app, or after a server route calls `setFlagChoice()`. When the request fails, it clears the values and throws so the previous user's values do not stay on the page; catch the error in your app.
- `setFlagChoice(name, value)` stores the user's choice for a flag with `public: true` and `userChoice: true`, refreshes the values, and returns `[error, data]`. See [Flags diagnostics](/docs/flags/diagnostics) for every error code.

Nuxt auto-imports `useFlags` and `refreshFlags` in Vue, and `useFlags` and `setFlagChoice` in server routes.

## HTTP route

`GET <base>_vitehub/flags` answers `{ flags, signedIn }` with the `public` flags of the current user. `PUT <base>_vitehub/flags/<name>` with `{ "value": true }` (or `{ "value": null }` to clear) stores a choice and answers `200` with the updated `{ flags, signedIn }`. Both answer `Cache-Control: private, no-store` and `Vary: cookie`. A `PUT` without a signed-in user answers `401`. A `PUT` from another origin answers `403`. A `PUT` for a flag that is not both `public` and `userChoice` answers `403` with [`FLAGS_CHOICE_REFUSED`](/docs/flags/diagnostics/flags_choice_refused) for every name, so the browser learns no flag names.

## Operations

| Operation | CLI | What it does |
| --- | --- | --- |
| `flags.list` | `vitehub flags list` | Lists the flags with their rules, and stored rules of flags that the code no longer has. |
| `flags.set` | `vitehub flags set <flag> <value>` | Stores the rule of a flag. Each `set` replaces the whole rule, so pass every condition of `--users`, `--roles`, and `--percent` in one call. |
| `flags.clear` | `vitehub flags clear <flag>` | Removes the stored rule. |
| `flags.explain` | `vitehub flags explain <flag> [user] [--role <role>]` | Shows the value for one user and where it comes from. |

`vitehub flags explain` does not look up a user's role. Pass `--role` to check a rule or `default` that reads `user.role`:

```bash
vitehub flags explain newEditor <user-id> --role admin
```

The app's MCP server exposes all four operations. The Console **Flags** view lists flags and lets you clear stored rules.

## Tables

Flags stores rules in `vitehub_flags` and user choices in `vitehub_flag_users`. When Auth deletes a user, Flags deletes their choices and removes their id from `users` in stored rules.
