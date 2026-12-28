---
title: Web chat
navigation.title: Web chat
description: "Connect a browser to an Agent Channel web chat with useChat(), authenticate the route, and resume active replies."
navigation.order: 10
navigation.group: AI components
icon: i-lucide-messages-square
navigation.kind: Guide
---

The `webChat()` Channel connects a browser chat to an Agent. For a complete app with sign-in and saved chats, follow [Build a chat app](/docs/agents/build-a-chat-app). To choose which prior messages reach the model, see [Chat History and sessions](/docs/agents/chat-history-sessions).

## Connect a web chat

`webChat()` adds a chat route at `/_vitehub/agents/[agent]/chat`. Set `route: false` to keep the Agent off this shared route. Turn on `agent: true` in your config (see [Enable Agents](/docs/getting-started/first-agent#enable-agents)).

Use the client of your framework from the application. The three have the same functions, options, routes, and streamed parts:

::tabs{sync="ui-framework"}
:::tabs-item{label="Vue"}
```vue [app/components/SupportChat.vue]
<script setup lang="ts">
import { useAgent, useChat } from 'vite-hub/agent/vue'

const agent = useAgent('support')
const { messages, status, sendMessage, stop } = useChat(agent)
</script>
```
:::

:::tabs-item{label="React"}
```tsx [app/routes/support.tsx] fragment
import { useAgent, useChat } from 'vite-hub/agent/react'

export default function SupportChat() {
  const { messages, status, sendMessage, stop } = useChat(useAgent('support'))
  return <button disabled={status !== 'ready'} onClick={() => sendMessage({ text: 'Hello' })}>Ask</button>
}
```
:::

:::tabs-item{label="Svelte"}
```svelte [src/routes/support/+page.svelte]
<script lang="ts">
  import { useAgent, useChat } from 'vite-hub/agent/svelte'

  const chat = useChat(useAgent('support'))
</script>

<button disabled={chat.status !== 'ready'} onclick={() => chat.sendMessage({ text: 'Hello' })}>Ask</button>
```
:::
::

- Vue ships with ViteHub. For React, install `react` and `@ai-sdk/react`. For Svelte 5, install `svelte` and `@ai-sdk/svelte`.
- In React, `useChat()` reads `api`, `transport`, and the callbacks when it uses them, so a new function on each render does not start a new chat. A new `id` starts one, with the `messages` of that render.
- In Svelte, read each value from the object, as in `chat.messages`: a destructured value does not update. Pass the options as a function to follow `$state` and `$props`, as in `useChat(agent, () => ({ id }))`.
- React and Svelte load when the component mounts in the browser, so a server render makes no request.

- `useAgent()` takes the name of a discovered Agent. ViteHub writes the names from `server/agents` and `*.agent.ts` files to `.vitehub/types/agents.d.ts` during `nuxt prepare`, `vitehub types prepare`, dev, and build, so `useAgent('suport')` fails the type check. Before the first of these runs, any name type checks.
- If the Agent name comes from runtime configuration and not from a literal, pass it to `useChat({ name })`.
- `useChat()` sends each message to the chat route of the `webChat()` Channel of the Agent. When the Agent has no such Channel, the route answers 404 with a message that tells you to add `channels: { web: webChat() }`.
- `useChat()` also gives a reactive `invocationId`, set when the route accepts a request. To link to the run in the Console, pass the path `/agents/~support/invocations/<invocationId>` to `hostedConsoleUrl()` from `vite-hub/runtime`. See [Links to the Console](/docs/console/site-access#link-to-the-console).

`route.admission.authenticate` requires authentication. ViteHub reads the raw body once and verifies the UI-message format. After authentication, it copies only the fields that `route.input.trust` names.

```ts [server/agents/support.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import { webChat } from 'vite-hub/agent/channels'

export default defineAgent({
  channels: {
    portal: webChat({
      route: {
        admission: {
          authenticate({ rawBody, request }) {
            verifyPortalSignature(rawBody, request.headers.get('x-portal-signature'))
            return { customer: request.headers.get('x-customer') }
          },
        },
        input: { trust: ['meta', 'user', 'session'] },
      },
    }),
  },
  driver: { run: () => 'ok' },
})
```

With `resumable` on the route and `resume: true` in `useChat()`, `stop()` asks the server to abort the run. Closing the connection or leaving the chat view does not stop the run, so the client can resume the reply.

Without `resumable`, `stop()` closes the connection. The server aborts the run if the host reports the disconnect by aborting the request signal or cancelling the response body. On Netlify Functions, a run can continue after the browser disconnects.

Chat and webhook routes accept at most 1 MiB by default. `route.maxBodyBytes` lowers the limit, or raises it up to 10 MiB for larger JSON. ViteHub checks both `Content-Length` and the streamed bytes, so a chunked request cannot exceed the limit.

If the shared route does not fit your rules, write your own with [`streamAgentTrigger()`](/docs/agents/triggers#consume-a-capability-trigger).

## Resume a web chat

A browser can reconnect to an active response. Set `resume: true` in `useChat()` and `resumable` on the route:

```ts [server/agents/support.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import { webChat } from 'vite-hub/agent/channels'

export default defineAgent({
  channels: {
    portal: webChat({
      route: {
        admission: {
          authenticate: ({ request }) => requireSession(request),
        },
        resumable: {
          owner: ({ auth }) => auth.user.id,
          scope: 'shared',
          ttlMs: 10 * 60 * 1000,
        },
      },
    }),
  },
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

The route keys each stream on a `submissionId`. `useChat()` sends a new one for each user action: a send, a regenerate, an edit, or an approval. The route drops a repeated request with the same `submissionId` from the same owner, replays the stream from its first byte, follows the live response, and keeps a completed one for `ttlMs`. `chat.stop()` sends a `DELETE` with the `submissionId` of the current action.

A custom client must send a new `submissionId` for each user action, and reuse it when retrying that request. Send it in the `x-vitehub-submission-id` POST header (as `useChat()` does) or in the POST body. Use visible ASCII characters without spaces, such as a UUID. Replay responses expose the ID in the same header. To stop that submission, send it in the `submissionId` query parameter of `DELETE`. A resumable route refuses a POST or `DELETE` without it with `AGENT_RESUMABLE_CHAT_SUBMISSION_ID_MISSING`.

`scope` sets where the streams live:

| Scope | Streams live in | Use it when |
| --- | --- | --- |
| `'shared'` | The database of the [Agent journal](/docs/agents/invocation-storage) | Requests can reach different instances, or completed replies must survive a deploy. |
| `'process'` | The memory of the process | The chat stays on one process. Active streams stop with the process, and other instances cannot find them. |

With `'shared'`, the process that runs the Agent writes the stream to the journal database, and any instance reads it back. A client that reconnects to another instance gets the same bytes in the same order.

- If the writer exits during a reply, another instance can replay the committed bytes but cannot continue generation. The replay fails when ViteHub detects that the writer is stale.
- A `DELETE` on any instance tells the owning run to stop within about two seconds, also before it starts to send a response.
- The journal must keep its rows in a database: the default journal on SQLite, libSQL, or D1, or `invocations: 'database'`. A journal in memory or a custom store fails with `AGENT_RESUMABLE_CHAT_JOURNAL_UNSUPPORTED`.
- A reader of a stream whose first request failed before it started gets `AGENT_RESUMABLE_CHAT_STREAM_FAILED`. A claim that loses to other requests three times fails with `AGENT_RESUMABLE_CHAT_CLAIM_CONFLICT`.
- The streams are only as shared as the journal. The default journal file is on one host. When instances run on different hosts, set `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` to a libSQL endpoint, or use D1 or a Postgres Database. The `agent-chat-streams` line of the boot Durability report shows the scope.
- A reader polls the database every 100 ms, also while the Agent is idle.
- On SQLite, libSQL, and D1, ViteHub creates the tables on first use. On Postgres, ViteHub adds `vitehub_agent_chat_streams` and `vitehub_agent_chat_stream_chunks` to the [journal tables](/docs/agents/invocation-storage#store-invocations-in-a-postgres-database). Run `vitehub database generate` and `vitehub database migrate`.

::warning
With D1, use Workers Paid. Turn on shared streams only when the writer and each resumed request fit in the [D1 query limit per invocation](https://developers.cloudflare.com/d1/platform/limits/). Workers Free does not support this mode, because idle readers alone can use about 10 queries per second. Plan for one query per stored batch and a heartbeat every two seconds on the writer, plus setup, completion, and the other D1 queries of the request. For long replies or high query volume, use libSQL or Postgres.
::

## Next steps

See [Agent Channels](/docs/channels/agent-channels), [Build a chat app](/docs/agents/build-a-chat-app), [Chat History and sessions](/docs/agents/chat-history-sessions), and [Admission and delivery](/docs/channels/messages).
