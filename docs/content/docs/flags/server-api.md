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

Pass the request event, or `{ user }` in jobs and scripts. With an event, Flags reads the signed-in user from [Auth](/docs/auth). It returns the value of every flag, with the type of `server/flags.ts`. One request reads the Database once, also when it calls `useFlags()` many times. When the Database fails, each flag gets its default for the user. When the Auth user read fails, the request gets the values of a visitor who is not signed in. Both log one error.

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

Stores the signed-in user's value for a flag with `userChoice: true`. `null` clears it. It returns `[error, data]`:

| Code | When |
| --- | --- |
| `FLAGS_UNKNOWN` | `server/flags.ts` has no flag with this name. |
| `FLAGS_CHOICE_REFUSED` | The flag has no `userChoice: true`. |
| `FLAGS_CHOICE_INVALID` | The value is not one of the flag's values. |
| `FLAGS_SIGNED_OUT` | No user is signed in. |
| `FLAGS_USER_FAILED` | Flags could not read the signed-in user. |
| `FLAGS_DATABASE_FAILED` | The Database did not store the value. |

## Vue

```ts
import { refreshFlags, setFlagChoice, useFlags } from 'vite-hub/flags/vue'
```

- `useFlags()` returns a reactive object with the values of the `public` flags.
- `refreshFlags()` asks the server again.
- `setFlagChoice(name, value)` stores the user's choice and refreshes the values. It returns `[error, data]` with the codes of the server function, or `FLAGS_REQUEST_FAILED` when the route gives no answer of Flags. The browser can choose only flags with `public: true` and `userChoice: true`.

Nuxt auto-imports `useFlags` and `refreshFlags`.

## HTTP route

`GET /_vitehub/flags` answers `{ flags, signedIn }` with the `public` flags of the current user. `PUT /_vitehub/flags/<name>` with `{ "value": true }` sets a choice. Both answer `Cache-Control: private, no-store`. A `PUT` without a signed-in user answers `401`. A `PUT` from another origin answers `403`. A `PUT` for a flag that is not both `public` and `userChoice` answers `403` with the same `FLAGS_CHOICE_REFUSED` for every name, so the browser learns no flag names.

## Operations

| Operation | CLI | What it does |
| --- | --- | --- |
| `flags.list` | `vitehub flags list` | Lists the flags with their rules, and stored rules of flags that the code no longer has. |
| `flags.set` | `vitehub flags set <flag> <value>` | Stores the rule of a flag. Each `set` replaces the whole rule, so pass every condition of `--users`, `--roles`, and `--percent` in one call. |
| `flags.clear` | `vitehub flags clear <flag>` | Removes the stored rule. |
| `flags.explain` | `vitehub flags explain <flag> [user] [--role]` | Shows the value for one user and where it comes from. |

The Console and the app's MCP server run the same operations.

## Tables

Flags stores rules in `vitehub_flags` and user choices in `vitehub_flag_users`. When a user is deleted through Auth, their choices are deleted too.
