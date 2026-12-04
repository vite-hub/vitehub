---
title: Agent Channel webhook routes
navigation.title: Webhook routes
description: Choose the webhook URL of an Agent Channel, serve an Agent Channel without an Agent, verify signatures, and answer slow providers early.
navigation.order: 40.5
navigation.group: Channels
icon: i-lucide-webhook
navigation.kind: Guides
---

Serve, verify, and acknowledge the webhooks that start Agent Channel Invocations. For every registration option, see [Receive webhooks](/docs/channels/server-api#receive-webhooks).

## Webhook paths

Set `webhooks.path` to choose the webhook URL. On Nitro hosts, ViteHub serves it next to `/_vitehub/agents/:agent/webhooks/:webhook`. Both URLs use the same handler, authentication, HEAD probe, and history export. Other routes keep their request body.

- When Agents share a path, the `publicUrl` host of each Agent selects the Agent by request host.
- To pick the owner yourself, set `agent.routes.aliases[path]` to `{ agent, webhook }`.
- A path with no clear owner answers HTTP 409. ViteHub does not pick an Agent.
- `webhooks.aliases` adds more paths, such as an old URL that a provider still calls.

## Give a Channel its own route

A Channel with the `webhook()` or `stripe()` adapter from `vite-hub/channels/adapters` does not need an Agent Definition. It still needs the `@vite-hub/agent` package to serve the route.

Put the Channel in `server/channels/<name>.ts`. ViteHub serves `/_vitehub/channels/<name>` and the `path` and `aliases` of the adapter. A [task](/docs/agents/triggers) on the trigger selects the Agent that runs:

```ts [server/channels/tickets/index.ts] fragment
import { defineChannelTrigger } from 'vite-hub/channels'
import { defineChannel } from 'vite-hub/channels'
import { webhook } from 'vite-hub/channels/adapters'
import { ticketEvent } from './events'

export default defineChannel({
  adapter: webhook({
    kind: 'tickets',
    path: '/api/tickets/webhook',
    aliases: ['/webhooks/tickets'],
    signature: 'bearer',
    secret: () => process.env.TICKETS_WEBHOOK_SECRET,
  }),
  on: {
    webhook: defineChannelTrigger({
      input: ticketEvent,
      tasks: { triage: { agent: () => import('../../agents/triage') } },
      invoke: (context, { payload: event }) => ({ task: 'triage', input: { prompt: `Triage ticket ${event.id}.` } }),
    }),
  },
})
```

- The file name gives the Channel name. For an `index` module, the folder name gives it. The other files in that folder, such as `events.ts`, are helpers.
- ViteHub reads `path` and `aliases` from the source. It does not run the module. Use string literals, or `const` values in the same module that hold string literals. Any other value fails the build with `AGENT_B0024`.
- An Agent that lists the Channel serves its routes. Otherwise the route also answers at `/_vitehub/agents/channel-<name>/webhooks/<name>`.
- `channel-<name>` is the host that owns the webhook State and the queue of the Channel. It is not an Agent Definition, so no Agent Definition can use that name.
- A Channel that receives webhooks without an Agent needs a Nitro host. Restart the development server after you add or remove one.

A task `agent` is a definition, or a resolver that returns a definition or its default-export module.

- Use a lazy import, as above, when the target Agent lists this Channel.
- ViteHub resolves the Agent before it binds the task callbacks, and stores the resolved Agent name with queued deliveries.
- Do not import the owning Agent statically in the Channel or its helpers. ViteHub reports import cycles through local modules at build time.

## Keep webhook State when a Channel moves

ViteHub keeps the State and queue of a webhook under the scope `webhook:<agent>:<origin>:<registration>:`. Accepted queued deliveries, provider cursors, and Channel State all use this scope.

When you move a Channel to a different owner, the scope changes. For example, you move it from an Agent to `server/channels/<name>.ts`. The new owner does not see the old data. Set `stateScope` on the adapter to the old scope to keep it:

```ts [server/channels/airtable/index.ts]
import { defineChannel } from 'vite-hub/channels'
import { webhook } from 'vite-hub/channels/adapters'

export default defineChannel({
  adapter: webhook({
    kind: 'airtable',
    path: '/api/airtable/webhook',
    durableState: true,
    stateScope: 'webhook:support:airtable:airtable:',
    header: 'x-airtable-content-mac',
    secret: 'AIRTABLE_MAC_SECRET',
    signature: { type: 'hmac-sha256', prefix: 'hmac-sha256=', secretEncoding: 'base64' },
  }),
  on: { /* ... */ },
})
```

- ViteHub uses the value as the scope, with one trailing colon.
- A value that is empty or is not a string makes the route throw a `TypeError`.
- Give each Channel its own `stateScope`, and remove the Channel from the old owner. ViteHub does not check that a scope is unique. Channels with the same scope share one queue and one Channel State.

## Verify a webhook signature

ViteHub verifies the raw request body before the trigger runs, and answers `401` when the check fails.

| Where | Options |
| --- | --- |
| `webhook()` adapter | `signature` and `secret`. Add `header` when the provider uses a different header. |
| Webhook registration of `channelAdapter()` or `defineChannelTrigger()` | `secretHeader`, `secret`, and `signature`. |

A string `secret` is the name of the server variable that holds the secret, as in [Webhooks](/docs/webhooks). A function `secret` returns the secret.

Every webhook registration of `channelAdapter()` that ViteHub verifies must set `secret`, `secretHeader`, or `signature`. To accept unsigned requests, set `secret: false`.

- This rule covers the `webhooks` of a Channel with `messages: false`, and the `webhooks` of each trigger.
- When a registration sets none of these options, `channelAdapter()` throws `AGENT_R1044`, and the route answers `401`.
- The Chat SDK adapter of a chat Channel verifies its own message webhooks.

`webhook()` needs both `signature` and `secret`. When one of them is missing, `defineChannel()` throws `CHANNELS_C0011`. To accept requests that anyone can send, set `secret: false` and no `signature`:

```ts [server/channels/public-events.ts]
import { defineChannel } from 'vite-hub/channels'
import { webhook } from 'vite-hub/channels/adapters'

export default defineChannel({
  // Anyone who knows the URL can send events.
  adapter: webhook({ secret: false }),
  on: { /* ... */ },
})
```

| `signature` | The header carries |
| --- | --- |
| `'token'` on `webhook()`, or not set on a registration | The secret itself, compared in constant time. Set `header`, such as `'x-gitlab-token'`. |
| `'bearer'` | `Bearer <secret>`. The header defaults to `'authorization'`. |
| `'github'` | `sha256=` and the hex HMAC-SHA256 of the body. |
| `'stripe'` or `{ type: 'stripe', tolerance? }` | `t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The signature can be at most `tolerance` old. The default is `'5m'`. |
| `{ type: 'hmac-sha256', prefix?, encoding?, secretEncoding? }` | `prefix` and the HMAC-SHA256 of the body, in `'hex'` by default or in `'base64'`. |
| `{ verify }` | Anything. Your callback gets `{ header, rawBody, request, secret }` and returns `true` to accept the request. |

- `github` is the HMAC signature with `prefix: 'sha256='`. The names are the same as in [Webhooks](/docs/webhooks).
- Set `secretEncoding: 'base64'` for a base64 key. An invalid base64 key fails verification.
- `bearer` compares the token in constant time. The scheme is case-insensitive. A missing header or a wrong token answers `401`.

When the secret function gives no secret, the webhook does not run the trigger. `bearer` answers `500` and names the Channel. The other signatures answer `401`. A missing secret never leaves the route open. To turn verification off for one request, return `false` from the secret function.

`secret` also accepts a Server Env secret, which ViteHub reads from the server environment. ViteHub calls `unseal()` when it verifies the request:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      server: {
        prefect: { webhookSecret: env({ secret: true, source: env.source('PREFECT_WEBHOOK_SECRET') }) },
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
      server: {
        prefect: { webhookSecret: env({ secret: true, source: env.source('PREFECT_WEBHOOK_SECRET') }) },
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
      server: {
        prefect: { webhookSecret: env({ secret: true, source: env.source('PREFECT_WEBHOOK_SECRET') }) },
      },
    },
  })],
})
```
:::
::

```ts [server/channels/prefect.ts]
import { defineChannel } from 'vite-hub/channels'
import { webhook } from 'vite-hub/channels/adapters'
import { useServerEnv } from 'vite-hub/env'

export default defineChannel({
  adapter: webhook({
    kind: 'prefect',
    path: '/api/prefect/webhook',
    secret: () => useServerEnv().prefect.webhookSecret,
    signature: 'bearer',
  }),
  on: { /* ... */ },
})
```

```ts [server/channels/airtable.ts]
import { defineChannel } from 'vite-hub/channels'
import { webhook } from 'vite-hub/channels/adapters'

export default defineChannel({
  adapter: webhook({
    kind: 'airtable',
    path: '/api/airtable/webhook',
    header: 'x-airtable-content-mac',
    secret: 'AIRTABLE_MAC_SECRET',
    signature: { type: 'hmac-sha256', prefix: 'hmac-sha256=', secretEncoding: 'base64' },
  }),
  on: { /* ... */ },
})
```

## Answer slow webhooks early

Some providers wait briefly. GitHub closes the connection after 10 seconds and never sends the request again. A trigger that reads the provider API first, or a starting process, can take longer.

With durable webhook State that survives restarts, such as SQLite, libSQL, or Cloudflare Durable Objects, ViteHub stores the verified request before the trigger runs. It answers within `ackTimeoutMs` of arrival. The default is 5000 ms.

- If admission finishes in time, the provider gets the answer of the trigger.
- If not, the provider gets `202 { accepted: true, deferred: true, ok: true }`, and admission continues in the background. The provider never sees the answer of the trigger, such as `ignored()` or a returned `Response`.
- ViteHub removes the stored request when admission ends. If the process stops first, or admission ends in a 5xx, the next process replays the request through the route at startup.
- A replay checks the signature again. ViteHub checks a timestamped signature such as `stripe` against the first arrival, so late replays still pass.
- A request has at most 3 admissions.
- A second delivery of a request that is still in admission gets `202` when ViteHub has stored the copy of the first delivery. If that copy is not stored within `ackTimeoutMs` of arrival, the second delivery gets `503` with `retry-after`.

```ts [server/agents/support.ts] fragment
webhooks: {
  path: '/api/github/webhook',
  ackTimeoutMs: 8_000, // `false` waits for admission
}
```

ViteHub stores the request at `<scope>inbox:<id>` for one day. The ID is the delivery header, such as `x-github-delivery`, or the SHA-256 of the body. Replay finds the request through an hourly index list at `<scope>inbox-index:<hour>`. The list holds only IDs and expires one day after its last entry. On shutdown, the queue waits up to `VITEHUB_SHUTDOWN_DRAIN_MS` for deferred admissions.

An invalid trigger result answers 5xx and records a `failed` delivery with the reason in `error`. An example is queued input that is not JSON-serializable while the trigger uses `prepare`.

Chat message webhooks always wait for admission. Logs use `scope: "vitehub.channel.delivery"` with `admission.deferred`, `admission.completed`, `admission.failed`, `inbox.replaying`, `inbox.replayed`, and `inbox.dropped`.

## Next steps

::card-group
:::card{title="Hooks and dispatch" icon="i-lucide-workflow" to="/docs/agents/channel-hooks"}
Act on messages and dispatch Invocations.
:::

:::card{title="Replay history" icon="i-lucide-history" to="/docs/agents/channel-replay"}
Run an Agent on past messages.
:::

:::card{title="Admission and delivery" icon="i-lucide-inbox" to="/docs/agents/channel-messages#control-admission-and-delivery"}
Control admission and replies.
:::

:::card{title="Receive webhooks" icon="i-lucide-book-open" to="/docs/channels/server-api#receive-webhooks"}
Every webhook registration option.
:::
::
