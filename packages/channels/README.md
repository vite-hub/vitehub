# @vite-hub/channels

[![npm version](https://img.shields.io/npm/v/@vite-hub/channels)](https://npmx.dev/package/@vite-hub/channels)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/channels)](https://npmx.dev/package/@vite-hub/channels)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/channels` defines Channels: one connection to a platform, such as Slack, Teams, Stripe, or your own API, for messages in both directions. A Channel sends through its adapter. A Channel with an HTTP sender adapter receives webhooks, server code gives it events with `receive()`, and it sends each event to a target.

Apps turn on Channels with `vitehub({ channels })` and use the `vite-hub/channels` imports. Use this owner package directly in a library.

## Install

```sh
pnpm add vite-hub @vite-hub/channels
```

The package requires Node.js 24.15 or newer. Vite is an optional peer and is needed only for Channel discovery.

## Send through an explicit Channel

Use `createChannel()` when application code already has the Channel and does not need file discovery.

```ts
import { createChannel, defineChannel } from "@vite-hub/channels";

const delivered: string[] = [];

const alerts = createChannel(
  "alerts",
  defineChannel({
    adapter: {
      kind: "log",
      send(text: string, options: { label: string }) {
        delivered.push(`[${options.label}] ${text}`);
        return { id: "message-1" };
      },
    },
  }),
);

const [error, receipt] = await alerts.send("Build finished.", { label: "release" });
if (error) throw error;
```

## User reference

- [Define and send through Channels](https://vitehub.dev/docs/channels/server-api#define-a-channel) for `defineChannel()`, `useChannel()`, `idempotencyKey`, `interval`, delivery logs, and `CHANNEL_*` errors.
- [Receive webhooks](https://vitehub.dev/docs/channels/server-api#receive-webhooks) and [Webhook routes](https://vitehub.dev/docs/channels/webhooks) for `webhook()`, `stripe()`, `handleChannelWebhook()`, `defineChannelTrigger()`, and `sendChannelTrigger()`.
- [Receive events from server code](https://vitehub.dev/docs/channels/server-api#receive-events-from-server-code) for `receive()`, `vitehub-channels` Queue retries, and dedupe.
- [Post to Bluesky and read mentions](https://vitehub.dev/docs/channels/server-api#post-to-bluesky-and-read-mentions), [Read the Bluesky firehose in a Daemon](https://vitehub.dev/docs/channels/server-api#read-the-bluesky-firehose-in-a-daemon), and [Read the kept cursors](https://vitehub.dev/docs/channels/server-api#read-the-kept-cursors) for `bluesky()`, `pull()`, `firehose()`, and `vitehub channels cursors`.
- [Send through a chat adapter](https://vitehub.dev/docs/channels/server-api#send-through-a-chat-adapter) and [Answer chat mentions without an Agent](https://vitehub.dev/docs/channels/server-api#answer-chat-mentions-without-an-agent) for `slack()`, `teams()`, `discord()`, `telegram()`, `message(id)`, and Discord Gateway Daemons.
- [Draw a chat page for a demo](https://vitehub.dev/docs/channels/server-api#draw-a-chat-page-for-a-demo) for `@vite-hub/channels/simulator` (`renderSimulatorPage()`, `isSimulatorPlatform()`).
- [Channels platforms](https://vitehub.dev/docs/channels/hosts#capabilities) and [Channels limits and errors](https://vitehub.dev/docs/channels/limits-and-errors) for adapter capabilities and error handling.

## Contributor contracts and ownership

- **Discovery and types**: ViteHub discovers `server/channels/**` and `*.channel.ts`, reads each module without running it, and skips modules whose default export cannot be a Channel (a function, a class, a primitive value, an array, or an object literal without `adapter`). The integration writes Channel registry types to `.vitehub/types/channels.d.ts` and aliases the generated registry into Nitro builds.
- **Explicit client stores, webhooks, and receive**: `createChannel(name, definition, { store, enqueue })` accepts `{ withIdempotency, useLeases }` from `vite-hub/database` for shared keys and interval leases, and an `enqueue` callback whose Queue handler calls `runChannelEvent(job)` from `@vite-hub/channels/server`. `handleChannelWebhook()` verifies signatures via `@vite-hub/webhooks/verify`. `receive()` never throws and returns a `ChannelReceiveOutcome` tuple (`[undefined, { channel, id, name, status }]` with `status` `"queued"`, `"handled"`, `"duplicate"`, or `"ignored"`, or `[error, undefined]`). `ChannelMessage<typeof adapter>` names an adapter's message type. Channels does not retry or time out outbound sends. It assigns a new UUID `deliveryId` to each adapter call; replays from the Channels store keep the original UUID. Named clients share one definition load, a failed load can be retried by a later `send()`, and replacing the runtime registry invalidates it.
- **Custom pull and firehose adapters**: Any adapter can define `pull(options)` returning `{ events, cursor }` (`pull()` returns `CHANNEL_OPERATION_UNSUPPORTED` without it, or `CHANNEL_PULL_FAILED` when it throws), or `firehose({ collections, cursor, signal })` returning an async iterable of `{ cursor, event }` (an item `{ cursor }` without `event` sets a start position kept before the first batch).
- **Bluesky record parity**: `bluesky()` builds records equal to `@atproto/api`.
- **Chat, Gmail, and Forge adapter ownership**: Channels owns `slack()`, `discord()`, `teams()`, `telegram()`, `gmail()`, `github()`, `gitlab()`, and `forgejo()` under `@vite-hub/channels/adapters`, plus `vitehub channels sync`. Channels declares Agent options as the empty interfaces `ChatAdapterExtensionOptions`, `ChatAdapterDefinitions`, `ChatAdapterContext`, `GmailAdapterExtensionOptions`, `GitHubAdapterExtensionOptions`, `GitLabAdapterExtensionOptions`, `ForgejoAdapterExtensionOptions`, and `ForgeAdapterDefinitions`, which `@vite-hub/agent` augments. `gmail()` validates options (`CHANNEL_GMAIL_OPTIONS_INVALID`, `CHANNEL_GMAIL_*`), reads Server Env `gmail`, and holds the Gmail API client, Google OAuth client, Pub/Sub push check, and label sync; `channelCapabilities.send` is `false`. Forge adapters keep options behind a brand, give all-`false` `channelCapabilities`, load optional peer `@vite-hub/forge` on the first Forge request, and report `CHANNEL_FORGE_SYNC_*` and `CHANNEL_FORGE_BASE_URL_INVALID`.
- **Internal Agent hooks**: Generated Agent code reads `createWebhookRequest` from `@vite-hub/channels/server/internal`, `installChannelKV` and `installChannelServerEnv` from `@vite-hub/channels/server/install`, and `webhookQueueShutdown` from `@vite-hub/channels/server`. `@vite-hub/agent` does not export them.
- **Webhook inbox ack error**: The webhook inbox reports an invalid acknowledgement timeout as `CHANNEL_WEBHOOK_ACK_TIMEOUT_INVALID` instead of `AGENT_R0776`. Agent still reports `AGENT_R0776` for invalid webhook delivery options such as `debounce` or `concurrencyTtlMs`; keep existing error checks for those options.
- **Simulator chat route**: A route that passes `messages` to `convertToModelMessages()` and returns `toUIMessageStreamResponse()` works with `renderSimulatorPage({ route })` without changes. In an iframe on a site with its own theme switch, pass `theme: "dark"` or `theme: "light"`.
- **Security**: Adapter code can still read, transmit, or log every value it receives; keep credentials in server-only configuration and redact provider failures before throwing them.

Read the [Channels guide](https://vitehub.dev/docs/channels) and [public import reference](https://vitehub.dev/docs/reference/import-paths). `@vite-hub/channels/vite` exports `hubChannels()`, the plugin that `vitehub({ channels })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).
