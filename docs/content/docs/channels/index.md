---
title: Channels
layout: landing
navigation.title: Overview
description: One connection to Slack, Teams, Stripe, or any HTTP sender, for messages in both directions.
navigation.order: 1
icon: i-lucide-send
---

::product-hero{headline="Receive webhooks and send chat messages from one file." tagline="Verify signed webhooks and drop repeats in `server/channels`. Send to Slack, Teams, Discord, or Telegram." hosts="Node, Docker, Cloudflare, Vercel"}
  :landing-demo{name="channels"}
::

::code-tree
```ts [server/channels/stripe.ts] fragment
import { defineChannel } from 'vite-hub/channels'
import { stripe } from 'vite-hub/channels/adapters'
import { useQueue } from 'vite-hub/queue'

// The file name makes this the "stripe" Channel.
export default defineChannel({
  // Checks Stripe-Signature with STRIPE_WEBHOOK_SECRET
  adapter: stripe(),
  on: {
    // Runs once per Stripe event ID, after ViteHub stores it.
    // A failed Result retries the event.
    'checkout.session.completed': event =>
      useQueue('fulfil').send(event.data),
  },
})
```

```ts [server/queues/fulfil.ts]
import type { StripeEvent } from 'vite-hub/channels/adapters'
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<StripeEvent>({
  run: async ({ payload }) => {
    // Fulfil the order of payload.data.object
    console.log('fulfil', payload.data.object.id)
  },
})
```

```ts [server/channels/slack.ts]
import { createSlackAdapter } from '@chat-adapter/slack'
import { slack } from 'vite-hub/channels/adapters'
import { defineChannel } from 'vite-hub/channels'

// The Agent that lists "slack" answers its messages.
export default defineChannel({
  adapter: slack({ adapter: createSlackAdapter() }),
})
```

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  channels: ['slack'],
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

```ts [server/api/deploys.post.ts] fragment
import { defineEventHandler } from 'vite-hub/server'
import { useChannel } from 'vite-hub/channels/server'

export default defineEventHandler(async () => {
  // Send through the same Channel from any server code
  const [error, receipt] = await useChannel('slack')
    .send('Deploy finished.', { recipient: 'slack:C0123:' })
  // A failed send returns an error, not a throw
  if (error) throw error
  return receipt
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { queue: true },
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ queue: true })],
})
```
:::
::

## Pick it when

Pick Channels for stored webhooks and chat. Pick Webhooks to send events, `verifyWebhook()` to check signatures, or Email. A Channel is not pub/sub: it connects one platform, so use [Realtime](/docs/realtime) to push live updates to many clients.

::product-features
  :::product-feature-item{title="Verify and deduplicate webhooks" icon="i-lucide-webhook" to="/docs/channels/server-api#receive-webhooks"}
  Channels checks the signature through Webhooks, keeps delivery IDs in the Database, and retries handlers on a Queue. No Agent needed.
  :::

  :::product-feature-item{title="Trigger handlers or Agents" icon="i-lucide-workflow" to="/docs/channels/server-api#start-a-trigger-from-code"}
  Target handlers, Queues, Workflows, or Agents. `sendChannelTrigger()` needs a persistent server with SQLite or libSQL State.
  :::

  :::product-feature-item{title="Send without silent retries" icon="i-lucide-send" to="/docs/channels/server-api#send-through-a-chat-adapter"}
  `useChannel().send()` returns `[error, receipt]`. Outbound-only skips `@vite-hub/agent`. `thread` and `idempotencyKey` need KV for chat adapters.
  :::

  :::product-feature-item{title="Log metadata, not text" icon="i-lucide-scroll-text" to="/docs/channels/server-api#send-a-message"}
  Logs omit text and options. Scrub adapter errors. Secrets stay in Server Env. Agent routes have no live smoke.
  :::
::

## Next

- [Build a Channel](/docs/channels/get-started)
- [Read the server API](/docs/channels/server-api)
- [Add Agent tools](/docs/channels/agent-capability)
- [Compare platforms](/docs/channels/hosts)

::agent-only
A Channel is one connection to a platform, defined once in `server/channels/<name>.ts` with `defineChannel({ adapter, on })` from `vite-hub/channels`. Use it for both directions: inbound webhooks go to the `on` targets (a handler, a Queue or Workflow through a handler, or a `defineChannelTrigger()`), or to the Agent that lists the Channel in `defineAgent({ channels: ['name'] })`. Outbound messages go through `useChannel(name).send()` from any server code. `sendChannelTrigger(name, trigger, input)` starts a trigger from code, such as a Schedule, with the same delivery rules as a webhook.

Import `defineChannel()` and `defineChannelTrigger()` from `vite-hub/channels`, and every adapter from `vite-hub/channels/adapters`: `stripe()` or `webhook({ signature, secret })` for HTTP senders, `bluesky({ connection })` for a Bluesky account, and `slack()`, `teams()`, `discord()`, `telegram()`, `github()`, or `gmail()` for chat, forge, and mail. An app with only outbound Channels, such as a custom `{ kind, send }` adapter, needs no `@vite-hub/agent`. Files in `server/channels/` turn Channels on. Install `@vite-hub/channels`. An inbound Channel gets its webhook route without an option. With `@vite-hub/agent` installed, the Agent serves the route instead and adds Agent triggers. Keep secrets in Server Env: a string `secret` is the name of the server variable, such as `webhook({ signature: 'github', secret: 'PREFECT_WEBHOOK_SECRET' })`, and the signature names follow Webhooks. Never parse or verify a webhook by hand. To only check the signature in a plain route, without Agents, use `verifyWebhook(event, { provider: 'stripe', secret: 'STRIPE_WEBHOOK_SECRET' })` from `vite-hub/env`.

Prove one signed delivery reaching its target, one duplicate that does not run twice, and one outbound send with its receipt.
::
