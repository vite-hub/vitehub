---
title: Env server API
description: Read Public Env and Server Env, load provider-backed values, and inspect Env status.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `env` from `vite-hub/env` or `@vite-hub/env/vite` | Declare values and sources. `env.boolean()`, `env.number()`, `env.enum()`, `env.list()`, and `env.json()` declare typed values. |
| `getViteHubErrorShape` from `vite-hub/runtime` | Read Env failures by `ENV_*` code. |
| `hubEnv` from `@vite-hub/env/vite` | Add the Vite plugin. |
| `defineEnvProvider` from `vite-hub/env` | Define a read-only provider for outside Env storage. |
| `loadServerEnv` from `vite-hub/env` | Load one frozen Server Env snapshot, with provider values. |
| `describeServerEnv` from `vite-hub/env` | List declaration metadata. Reads no values and calls no provider. |
| `inspectServerEnv` from `vite-hub/env` | List declaration metadata and the status of each value, never the value. |
| `isBlockingServerEnvEntry` from `vite-hub/env` | Check if an inspection entry makes `loadServerEnv()` fail. |
| `usePublicEnv` from `vite-hub/env`, or from `#vitehub/env/public` in browser code | Read generated Public Env. |
| `useServerEnv` from `vite-hub/env` | Read Server Env in server code. |
| `deriveSecret` from `vite-hub/env` | Derive a purpose-specific secret from [`VITEHUB_SECRET`](/docs/env/app-secret). |
| `seal`, `unseal` from `vite-hub/env` | Encrypt and sign a JSON value for one purpose, with an optional `ttl`, and read it back as a `Result`. See [Sign and seal values](/docs/env/seal). |
| `requireServiceToken`, `checkServiceToken` from `vite-hub/env` | Check the `Authorization: Bearer` token of a machine route against a server variable. See [Service tokens](/docs/env/service-tokens). |
| `verifyWebhook` from `vite-hub/env` | Check the signature of a Stripe, GitHub, or HMAC webhook against a server variable, and return `[error, body]`. See [Verify webhooks](/docs/env/webhooks). |
| `SecretEnv` from `vite-hub/env` | A secret value that prints hidden by default. |
| `resolveServerEnv`, and the registry forms of `loadServerEnv`, `describeServerEnv`, `inspectServerEnv` from `vite-hub/env/server` | Resolve, load, or inspect an explicit Server Env registry. |
| `openWorkflowEnv` from `vite-hub/env` | Use the OpenWorkflow env preset. |
| `typesafeEnv` from `vite-hub/env` | Server Env of the [`typesafe()` AI gateway](/docs/gateways), the default of [`driver.ask`](/docs/agents/agent-drivers#use-an-ask-driver). |
| `parseSchema` from `vite-hub/env` | Parse Standard Schema-compatible values. |

## Use it at runtime

The examples in this section read these declarations:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      public: {
        appName: env({ default: 'Acme' }),
      },
      server: {
        github: {
          token: env({ secret: true, source: env.source('GITHUB_TOKEN') }),
        },
      },
    },
  },
})
```
:::

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      public: {
        appName: env({ default: 'Acme' }),
      },
      server: {
        github: {
          token: env({ secret: true, source: env.source('GITHUB_TOKEN') }),
        },
      },
    },
  }), nitro()],
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      public: {
        appName: env({ default: 'Acme' }),
      },
      server: {
        github: {
          token: env({ secret: true, source: env.source('GITHUB_TOKEN') }),
        },
      },
    },
  })],
})
```
:::
::

Read Public Env in browser code. ViteHub generates the module behind this import.

```ts [src/config.ts]
import { usePublicEnv } from '#vitehub/env/public'

export const appName = usePublicEnv().appName
```

Read Server Env in server code. A secret prints hidden. Call `unseal()` to get the string for an SDK or request.

```ts [server/github.ts]
import { useServerEnv } from 'vite-hub/env'

export async function listIssues() {
  const { github } = useServerEnv()

  return fetch('https://api.github.com/issues', {
    headers: {
      authorization: `Bearer ${github.token.unseal()}`,
    },
  })
}
```

`useServerEnv()` checks every declared value, not only the ones you read. If a required value is missing, every call throws `ENV_REQUIRED_MISSING`. Its message names the path and the variables to set. If the app can run without a value, mark it `optional: true`, or give it a default. Defaults go into the generated server code, so never give a secret one. Run `vitehub env check` before a release to list missing values. A built server also checks when it starts: it logs one `ENV_SERVER_VALUES_MISSING` warning that names each missing required value and its variables, then serves. On Cloudflare the first request of each Worker isolate checks, because bindings come with requests. The check skips provider values and `vite dev`.

On Cloudflare, Server Env also reads Worker bindings. Pass the request event, as in `useServerEnv(event)`, to read the bindings in its [Standard Context](/docs/runtime/context#standard-context). Without it, Server Env uses the active request. `loadServerEnv()`, `inspectServerEnv()`, and `runWithServerEnv()` take the same event. Pass it as `{ event }` to `deriveSecret()`. To give secrets to `wrangler dev` on a production build, see [Secrets in a local preview](/docs/frameworks-hosts/cloudflare#secrets-in-a-local-preview).

## Read external Env storage

Use an Env provider when your credentials live outside the host environment. A provider connects to your store. It is not a ViteHub secret store. Your app picks the store, gives it a first credential through host Env, and sets its access rules.

Set the provider module and declare only the keys you use.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      providers: {
        credentials: './server/env/credentials.ts',
      },
      server: {
        credentialsGatewayKey: env({ secret: true }),
        codexAuthJson: env({
          secret: true,
          source: env.provider('credentials', 'codex/auth.json'),
        }),
        githubToken: env({
          secret: true,
          source: env.provider('credentials', 'github/token'),
        }),
      },
    },
  },
})
```
:::

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [
    vitehub({
      env: {
        providers: {
          credentials: './server/env/credentials.ts',
        },
        server: {
          credentialsGatewayKey: env({ secret: true }),
          codexAuthJson: env({
            secret: true,
            source: env.provider('credentials', 'codex/auth.json'),
          }),
          githubToken: env({
            secret: true,
            source: env.provider('credentials', 'github/token'),
          }),
        },
      },
    }),
    nitro(),
  ],
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [
    vitehub({
      env: {
        providers: {
          credentials: './server/env/credentials.ts',
        },
        server: {
          credentialsGatewayKey: env({ secret: true }),
          codexAuthJson: env({
            secret: true,
            source: env.provider('credentials', 'codex/auth.json'),
          }),
          githubToken: env({
            secret: true,
            source: env.provider('credentials', 'github/token'),
          }),
        },
      },
    }),
  ],
})
```
:::
::

The provider reads all keys once. It gets a frozen snapshot of literal and host values, so a Kubernetes or Cloudflare secret can sign in to the store without a circular import of `vite-hub/env`.

```ts [server/env/credentials.ts]
import { defineEnvProvider } from 'vite-hub/env'
import type { SecretEnv } from 'vite-hub/env'

export default defineEnvProvider<{
  credentialsGatewayKey: SecretEnv<string>
}>({
  async read({ env, keys, signal }) {
    const response = await fetch('https://credentials.internal/env', {
      headers: {
        authorization: `Bearer ${env.credentialsGatewayKey.unseal()}`,
      },
      signal,
    })
    const values = await response.json() as Record<string, string | undefined>
    return Object.fromEntries(keys.map(key => [key, values[key]]))
  },
})
```

Call `loadServerEnv()` at the start of each operation. Each call makes a new frozen snapshot, reads each key once, and caches nothing between loads. The next load sees a rotated value, while a running operation keeps its snapshot.

```ts [server/utils/private-repository.ts]
import { loadServerEnv } from 'vite-hub/env'
import { github } from 'vite-hub/workspace'

export const privateRepository = github(async () => {
  const env = await loadServerEnv()
  return {
    auth: env.githubToken.unseal(),
    repo: 'acme/private-repository',
  }
})
```

This GitHub token lets the app fetch Sources. It is not the model or shell credential, such as Codex auth or `GH_TOKEN` in an Agent workspace.

`useServerEnv()` stays synchronous for host and literal values, but throws `ENV_ASYNC_REQUIRED` for a provider field. `loadServerEnv()` and `runWithServerEnv()` load the full snapshot.

`describeServerEnv()` lists declarations without reading values or calling provider `read()`. Each entry has the path, the declaration's `description` if set, the [variable names](/docs/env/configure#variable-names) an env declaration reads in read order, source kind, provider alias, secret and required flags, whether a default exists, and the value type, such as `boolean` or `"draft" | "send"`. It leaves out defaults, provider keys, and provider module paths.

The Console Env section shows this metadata behind Console access. Host variables stay read-only.

`inspectServerEnv()` loads providers the same way as `loadServerEnv()`. Each entry has every `describeServerEnv()` field and a status: `available`, `defaulted`, `missing`, `invalid`, or `error`. For host variables it can also report the `name` that supplied the value, `via`, and `conflict`; see [Variable names](/docs/env/configure#variable-names).

For a host-variable checklist, call this server utility only after the setup route has verified the caller's permission to view setup. Check permission before inspection: it can read providers and returns metadata about secret declarations.

```ts [server/utils/setup-checklist.ts]
import { inspectServerEnv } from "vite-hub/env"
import type { H3Event } from "h3"

export async function getSetupChecklist(event: H3Event) {
  const { entries } = await inspectServerEnv(event)
  return entries.flatMap(({ names, description, secret, required, status }) =>
    names?.length ? [{ names, description, secret, required, status }] : [],
  )
}
```

Inspection never returns values, hashes, lengths, provider keys, or provider errors. Paths match `describeServerEnv()`. `isBlockingServerEnvEntry()` returns `true` when an entry makes `loadServerEnv()` fail: a missing required value, an invalid value, or a failed provider.

From the terminal, run `vitehub env list` or `vitehub env check`. `env check` exits with `1` for any blocking entry, so CI can run it before a release. Both load the stage's Vite env files and never print values. See [CLI](/docs/cli/primitives#inspect-server-env) for options.

To check a running app, such as a deployment, call the `env.inspect` [operation](/docs/console/operations) on its signed RPC endpoint: `vitehub env list --url <app URL>`. It needs the `env` Console section and returns a status report with a `blocking` flag per entry, an overall `ok`, and the `host` when detected. The report omits local inspection fields such as `hasDefault` and `type` and never returns values. The Console Env section runs it when it opens, for an app in the app's Console and for each linked app in a hosted Console. It shows each entry's host variable names, the name that supplied the value, its status, and a fix for blocking values, such as `vitehub env push --host cloudflare` for a missing variable. An Agent connected to the ViteHub MCP of a Console calls `read_operation` with `env.inspect`.

Provider reads are read-only and get the caller's abort signal. [Env Bridge](/docs/env/bridge) adds safe replacement, scoped access, and stored activity for managed credentials. Env adds no watches, leases, or caches between requests. A provider must not import the generated Server Env module. Use the `env` snapshot that `read()` gets for its first credential.
