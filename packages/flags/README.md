# @vite-hub/flags

`@vite-hub/flags` reads feature flags from one Definition file and stored rules, for each signed-in user. In a ViteHub app, run `vitehub add flags` to install the packages and create `server/flags.ts`. See the [Flags docs](https://vitehub.dev/docs/flags) for app setup and guides.

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/flags` | `defineFlags()`, `useFlags()`, `setFlagChoice()`, `flagsErrors` |
| `@vite-hub/flags/vue` | `useFlags()`, `refreshFlags()`, `setFlagChoice()`, `createFlagsState()`, `flagsStateKey` |
| `@vite-hub/flags/database` | `flagsSchema`, `flagsPostgresSchema`, `flagsTables`, `flagsPostgresTables`, `flagsTableNames`, `createDrizzleFlagsStore()` |
| `@vite-hub/flags/runtime` | `installFlags()`, `handleFlagsRequest()`, `listFlags()`, `setFlagRule()`, `clearFlagRule()`, `explainFlag()` |
| `@vite-hub/flags/operations` | `flagsOperations` for `flags.list`, `flags.set`, `flags.clear`, and `flags.explain` |
| `@vite-hub/flags/vite` | `hubFlags()`, which `vitehub()` adds for you, `usesFlags()`, `flagsConsoleSection` |

## Define flags

```ts
// server/flags.ts
import { defineFlags } from "vite-hub/flags"

export default defineFlags({
  newEditor: { description: "The new editor.", default: false, public: true, userChoice: true },
  listLayout: { values: ["list", "grid"], default: "list", public: true },
  fastImport: { default: ({ user }) => user?.role === "admin" },
})
```

## Read flags

```ts
import { useFlags } from "vite-hub/flags"
import { defineEventHandler } from "vite-hub/server"

export default defineEventHandler(async (event) => {
  const flags = await useFlags(event)
  return { newEditor: flags.newEditor }
})
```

The value comes from, in this order: a stored rule without conditions, the user's own choice, a stored rule whose `users`, `roles`, or `percent` match, and the default in code. Change rules with `vitehub flags set`, with no deploy.
