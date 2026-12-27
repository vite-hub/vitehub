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

The adapter receives `Build finished.` and the original options object. Channels keeps object identity, methods, and private state. The call adds the Channel name and a new delivery ID to the adapter result:

```json
{
  "channel": "alerts",
  "deliveryId": "9ece8118-5937-42f3-90a2-379e39ee151e",
  "id": "message-1"
}
```

`deliveryId` identifies an adapter call in logs and results. Channels assigns a new UUID on each call to the adapter; replays from the Channels store retain the original UUID.

Pass `idempotencyKey` to send a message once. For a Channels-managed key, a later send through the same Channel skips the adapter and returns the stored receipt with the original `deliveryId`:

```ts fragment
const [error, receipt] = await alerts.send("Invoice 42 is paid.", { label: "billing", idempotencyKey: "invoice-paid:42" })
```

For Channels-managed keys, a completed key answers repeats for one year, and a failed send frees it. A repeat during a claim returns `CHANNEL_SEND_IN_PROGRESS`; Database claims expire after five minutes. With a Database in `vitehub()`, the keys live in `vitehub_idempotency_keys` and every server shares them. Channels requests the implicit default Database if there is no Database Definition. Without a Database, keys live in process memory. `createChannel(name, definition, { store })` takes another store, such as `{ withIdempotency }` from `vite-hub/database`.

The first send returns the original receipt. A replay includes the Channel name, delivery ID, provider ID if present, and a JSON copy of `raw` if serializable. If the adapter reports success but the store cannot save the receipt, `send()` returns `CHANNEL_RECEIPT_STORE_FAILED`. Do not retry it automatically.

Adapters with `handlesIdempotencyKey: true` do not use Channels replay or retention. The chat adapters manage their own keys per recipient or thread, and use KV when available. `message(id, { recipient })` edits, deletes, or reacts to a message that they sent.

The message type comes from the adapter's `send`. A message is non-empty text, or an object that the adapter accepts, such as a card from the chat adapters in `vite-hub/channels/adapters`. `ChannelMessage<typeof adapter>` names it.

Pass `interval: "15m"` to space new sends on a Channel. A send blocked by a live lease returns `CHANNEL_SEND_PACED` with `error.retryAfter` in seconds. A failed send releases the lease, and a stored receipt replay does not take one. With a Database the lease is shared across servers; otherwise it lives in process memory. To share leases from `createChannel()`, pass `useLeases` in `store` alongside `withIdempotency`.

## Discover named Channels

Turn on discovery in `vitehub()`:

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ channels: true })],
});
```

ViteHub discovers files below `server/channels` and files named `*.channel.ts`. A folder with an `index` module, such as `server/channels/teams/index.ts`, is one Channel named after the folder; the other files in that folder are helpers. Discovery reads each module without running it and skips modules whose default export cannot be a Channel: a function, a class, a primitive value, an array, or an object literal without `adapter`.

```ts
// server/channels/alerts.ts
import { defineChannel } from "@vite-hub/channels";

export default defineChannel({
  adapter: {
    kind: "log",
    send(text: string, options: { label: string }) {
      console.log(`[${options.label}] ${text}`);
      return { id: "message-1" };
    },
  },
});
```

Include the generated declarations in the application's TypeScript configuration:

```json
{
  "include": [".vitehub/types/**/*.d.ts", "server/**/*.ts"]
}
```

Server code can then send through the discovered Channel. The message and options are typed from its adapter:

```ts fragment
import { useChannel } from "@vite-hub/channels/server";

const [error, receipt] = await useChannel("alerts").send("Build finished.", { label: "release" });
if (error) throw error;
```

The integration writes Channel registry types to `.vitehub/types/channels.d.ts` and aliases the generated registry into Nitro builds.

## Receive webhooks

`webhook()` and `stripe()` are adapters for HTTP senders. Channels serves their webhooks at `/_vitehub/channels/<name>` and at the adapter `path`: `handleChannelWebhook(name, request)` from `@vite-hub/channels/server` checks the signature through `@vite-hub/webhooks/verify`, and `receive()` drops repeats by delivery ID and retries the target on the Queue. When the Agent Vite plugin is on, the Agent webhook route serves them instead.

```ts
// server/channels/stripe.ts
import { defineChannel } from "@vite-hub/channels";
import { stripe } from "@vite-hub/channels/adapters";

export default defineChannel({
  adapter: stripe(),
  on: {
    "checkout.session.completed": event => console.log(event.id, event.data.data.object),
  },
});
```

`webhook()` needs `signature` and `secret`, such as `webhook({ signature: "bearer", secret: "HOOK_SECRET" })`. A string `secret` is the name of the server variable that holds the secret; a function returns the secret. The signature names follow Webhooks: `"github"`, `"stripe"`, `{ type: "hmac-sha256" }`, and `{ type: "stripe", tolerance: "5m" }`. `defineChannel()` throws `CHANNELS_C0011` when one of them is missing. Use `webhook({ secret: false })` only for a route that anyone can call.

`on` maps event names to targets: a handler, or a trigger from `defineChannelTrigger()` in `vite-hub/channels`. A handler that throws or returns a failed `Result` runs again. The chat adapters `slack()`, `discord()`, `teams()` and `telegram()` come from `vite-hub/channels/adapters` because they need the Chat SDK. Channels owns them: they read their credentials from Server Env, send through the Chat SDK, and register the Telegram webhook on `vitehub channels sync`. With `vite-hub/agent` installed, they also take the Agent options, such as `message`, `triggers`, `history` and `instructions`, and an Agent that lists the Channel answers its messages. Channels declares these options as the empty interfaces `ChatAdapterExtensionOptions` and `ChatAdapterDefinitions`, and Agent adds to them. The option callbacks get `ChatAdapterContext`, which Agent makes the Agent callback context. On a chat adapter, the `mention` handler answers each message that mentions the bot, or each direct message to it, without an Agent. `event.data` has the `thread` to reply to and the `text`. On `discord()`, a `mention` handler also adds the Daemon `discord-gateway/<name>`, which keeps the Discord Gateway open with `DISCORD_BOT_TOKEN`, resumes the session after a drop, and sends each mention to `useChannel(name).receive()`. With a Queue, a handler that throws runs again as a Queue retry.

Generated Agent code reads `createWebhookRequest` from `@vite-hub/channels/server/internal`, `installChannelKV` and `installChannelServerEnv` from `@vite-hub/channels/server/install`, and `webhookQueueShutdown` from `@vite-hub/channels/server`. `@vite-hub/agent` does not export them.

The webhook inbox now reports an invalid acknowledgement timeout as `CHANNEL_WEBHOOK_ACK_TIMEOUT_INVALID` instead of `AGENT_R0776`. Agent still reports `AGENT_R0776` for invalid webhook delivery options such as `debounce` or `concurrencyTtlMs`; keep existing error checks for those options.

## Receive events from server code

`useChannel(name).receive(event)` gives a Channel one inbound event from server code, such as a Daemon that reads a firehose or a Schedule that pulls notifications. The adapter's `receive(raw)` reads the raw event into `{ name, id, data }`, or returns `undefined` to skip it. An adapter without `receive()` takes `{ name, id, data }` as is.

```ts
// server/channels/bluesky.ts
import { defineChannel } from "@vite-hub/channels";

export default defineChannel({
  adapter: {
    kind: "bluesky",
    receive: (post: { uri: string; text: string }) => ({ name: "mention", id: post.uri, data: post }),
  },
  on: {
    mention: (event) => console.log(event.id, event.data.text),
  },
});
```

```ts fragment
const [error, received] = await useChannel("bluesky").receive(post);
if (error) throw error;
console.log(received.status, received.id);
```

`receive()` never throws. It returns a `ChannelReceiveOutcome` tuple: `[undefined, { channel, id, name, status }]` or `[error, undefined]`. `id` and `name` are not set when the adapter skipped the event.

The Channel runs the `on` handler once per event ID. The IDs live with the send keys, so with a Database every server shares them. When the app has a Queue, `hubChannels()` contributes the `vitehub-channels` Queue: `receive()` returns `status: "queued"`, and a handler that throws or returns a failed `Result` runs again with the Queue retries. Without a Queue, the handler runs in the call and returns `status: "handled"`; a throw returns `CHANNEL_RECEIVE_FAILED` and frees the event ID. A repeat returns `status: "duplicate"`, and an event without a handler returns `status: "ignored"`. `createChannel(name, definition, { enqueue })` sends each event to another Queue; its handler calls `runChannelEvent(job)` from `@vite-hub/channels/server`.

## Post to Bluesky and read mentions

`gmail()` from `@vite-hub/channels/adapters` reads one mailbox. Channels owns the adapter: it checks the options and the `labels`, reads Server Env `gmail`, and holds the Gmail API client, the Google OAuth client, the Pub/Sub push check, and the label sync of `vitehub channels sync`. Bad options throw `CHANNEL_GMAIL_OPTIONS_INVALID`, and Gmail API failures throw `CHANNEL_GMAIL_*` codes. `gmail()` does not send, so `channelCapabilities.send` is `false`; send email with `vite-hub/email`. Agent adds `capabilities`, `driver`, `dryRun`, `instructions` and `prompt` to `GmailAdapterExtensionOptions`. An Agent that lists the adapter adds history, triggers, and message methods and starts one Invocation per new Inbox message.

`bluesky({ connection })` from `@vite-hub/channels/adapters` posts and reads mentions through a Connection with the `bluesky()` provider of `@vite-hub/connections`. Install both packages.

```ts
// server/channels/bluesky.ts
import { defineChannel } from "@vite-hub/channels";
import { bluesky } from "@vite-hub/channels/adapters";

export default defineChannel({
  adapter: bluesky({ connection: "bluesky", replyTo: { dids: ["did:plc:owner"] } }),
  on: { mention: (event) => console.log(event.id, event.data.text) },
});
```

`send()` takes text or `{ text, card, images, labels, reply }`. `card` is a link card with a `thumb` of at most 1 MB. `images` are up to 4 `{ data, alt }` of at most 1 MB each. `labels` are `porn`, `sexual`, `nudity`, or `graphic-media`. `reply` is `{ root, parent }`, and a `mention` event has it in `event.data.reply`. The record equals the one that `@atproto/api` builds. Text is at most 300 graphemes and 3,000 UTF-8 bytes. A link with `https://` and an `@handle.domain` mention become facets; tags and links without a scheme stay plain text.

`replyTo: { dids }` refuses a reply to a post of any other DID, before it calls the PDS. `send()` returns `CHANNEL_SEND_FAILED` with `error.cause.code` `BLUESKY_REPLY_NOT_ALLOWED`. Anyone can mention a public account, so set it when the Channel answers mentions.

`receive(raw)` takes a Jetstream post event, a Firehose `create` event, or an item of `listNotifications`. Posts that mention the Connection account become `mention` events with the post URI as ID, so the same post from two sources runs the handler once. `event.data.links` has the URIs of the link facets, then the `http://` and `https://` links in the text that no link facet covers, each once.

A post without a mention facet is skipped before the adapter reads the Connection, so a Daemon can give it every firehose post. While the Connection has no account, firehose mentions are `ignored` too, and the adapter warns once with the fix: `vitehub connections set-key <name>`. After you set the key, the adapter can still ignore firehose mentions for up to 30 seconds. It does not replay the events it ignored.

`pull()` reads mention notifications with a five-minute overlap before the checkpoint and gives each to `receive()` for dedupe. The Channel keeps the cursor in the app Database with the built-in Database integration, and moves it only after every event went through `receive()`. The first pull starts at now. Later pulls with that cursor never read before that start or further back than `maxReplay` (default `"1h"`). `pull({ cursor })` overrides the kept cursor for one call. Each pull reads at most 10 pages and gives its events oldest first. If more pages remain, the next pull continues at the saved page. After it drains the backlog, it scans again from the newest notifications under the old overlap to pick up late mentions before advancing the checkpoint.

```ts fragment
const [error, pulled] = await useChannel("bluesky").pull();
```

Any adapter can define `pull(options)`, which returns `{ events, cursor }`. `pull()` returns `CHANNEL_OPERATION_UNSUPPORTED` for an adapter without it, and `CHANNEL_PULL_FAILED` when it throws.

`github()`, `gitlab()` and `forgejo()` from `@vite-hub/channels/adapters` connect a Forge. Channels owns the adapters: it keeps the options behind a brand, gives `channelCapabilities` with every flag `false`, loads the optional peer `@vite-hub/forge` on the first Forge request, and holds the webhook sync of `vitehub channels sync` for `gitlab()` and `forgejo()` with `sync.repositories`. Sync failures throw `CHANNEL_FORGE_SYNC_*` codes, and a bad `baseUrl` throws `CHANNEL_FORGE_BASE_URL_INVALID`. With `vite-hub/agent` installed, they take the Agent options such as `pullRequest`, `app` and `activity` through the empty interfaces `GitHubAdapterExtensionOptions`, `GitLabAdapterExtensionOptions`, `ForgejoAdapterExtensionOptions` and `ForgeAdapterDefinitions`, and an Agent that lists the Channel starts Invocations from pull request events.

`firehose({ collections, onEvents, signal })` reads the live Jetstream stream in a Daemon. It gives batches of commit events to `onEvents`, keeps the cursor of a batch only after the handler resolves, and reconnects from that cursor with backoff when the connection drops. It returns `CHANNEL_FIREHOSE_HANDLER_FAILED` when the handler throws, and `[undefined, { channel, cursor }]` when `signal` aborts.

```ts fragment
// server/daemons/posts.ts
export default defineDaemon({
  run: async ({ signal }) => {
    const [error] = await useChannel("bluesky").firehose({ collections: ["app.bsky.feed.post"], onEvents: savePosts, signal });
    if (error) throw error;
  },
});
```

Any adapter can define `firehose({ collections, cursor, signal })`, an async iterable of `{ cursor, event }` for one connection. An item `{ cursor }` without `event` is a start position that the Channel keeps before the first batch.

## Inspect the kept cursors

`vitehub channels cursors [name]` shows the driver, supported methods, and visible firehose and pull cursors of Channels in `server/channels`. It reads the store that `useChannel()` uses, so it works without `@vite-hub/agent`, on the dev server, and on a deployed app with `--url`. Without a cursor store, `?` means the runtime answering the request has no cursor and another runtime may have kept one, even at the same URL. It shows the cursors only, not when they were saved. Inline Agent Channels are excluded. `channels.cursors` is the same read operation for the Console and MCP.

```sh
pnpm vitehub channels cursors
```

```txt
CHANNEL  DRIVER  FIREHOSE  PULL  FIREHOSE CURSOR  PULL CURSOR
ticks    ticker  yes       yes   2                page-7
```

## Draw a chat page for a demo

`@vite-hub/channels/simulator` renders a full HTML page that looks like a direct message in Slack, Discord, Microsoft Teams, or Telegram. It needs no Vue and no Agent. The page uses no logo, font, or asset of the chat app, loads nothing from the network, and shows a strip that says it is an unofficial simulator. Agent simulated Channels use the same page.

Give it `messages` to show a fixed chat, such as a demo on a landing page:

```ts
import { renderSimulatorPage } from "@vite-hub/channels/simulator";

const html = renderSimulatorPage({
  agent: "Support Bot",
  platform: "slack",
  messages: [
    { role: "user", text: "My invoice shows the wrong address." },
    { role: "assistant", text: "I updated it. The **new invoice** is in your inbox." },
  ],
});
```

Add `route` to make it a live chat: the page POSTs the whole conversation to that route as an AI SDK chat request, with the opening messages first, and streams the reply. A route that passes `messages` to `convertToModelMessages()` and returns `toUIMessageStreamResponse()` works without changes. Without `route`, the message box is off. `links` adds a top bar to the other platform pages, such as `[{ platform: "slack", href: "/demo/slack", current: true }, { platform: "discord", href: "/demo/discord" }]`. `isSimulatorPlatform()` checks a value before you pass it as `platform`. The page follows the system light or dark theme. In an iframe on a site with its own theme switch, set `theme: "dark"` or `theme: "light"`, because a browser gives the iframe the system theme.

In an iframe, the page hides the app chrome and posts `{ type: "vitehub:channel-reply" }` to its parent when a reply ends.

## Understand delivery and security limits

Use plain JSON values for `data` in both inline and queued events. Use an ISO string instead of a `Date`, for example. `receive()` and `pull()` return `CHANNEL_INVALID_RECEIVE` for an unreadable event or data that JSON would lose or change, `CHANNEL_RECEIVE_FAILED` when the handler or the Queue fails, and `CHANNEL_RECEIVE_IN_PROGRESS` while another `receive()` holds the event ID.

`send()` returns a `ChannelSendOutcome`: `[undefined, receipt]` or `[error, undefined]`. `error.code` is `CHANNEL_INVALID_SEND` for invalid input, `CHANNEL_OPERATION_UNSUPPORTED` for an adapter without `send`, `CHANNEL_DEFINITION_FAILED` when the Channel is missing or fails to load, and `CHANNEL_SEND_FAILED` when the adapter fails. `CHANNEL_STORE_FAILED` means the key or lease store failed before delivery. For Channels-managed keys, `CHANNEL_SEND_IN_PROGRESS` means another send holds the claim, and `CHANNEL_RECEIPT_STORE_FAILED` means the adapter reported success but the store failed afterward. Check the error before using the receipt. Channels does not retry or time out outbound sends.

Named clients share one definition load for the active registry. A failed definition load can be retried by a later `send()` call. Replacing the runtime registry invalidates that load for existing clients.

For each send, Channels tries to write `outbound.started` and either `outbound.completed` or `outbound.failed` JSON metadata under the `vitehub.channel.send` scope. Input validation and definition-loading failures return before delivery logging starts. ViteHub leaves out message text and options. Failed events include up to 2,000 characters of the thrown error message, so adapters must not put credentials or message content in errors. Adapter code can still read, transmit, or log every value it receives; keep credentials in server-only configuration and redact provider failures before throwing them. In development (`NODE_ENV=development`), Channels prints one readable `[channels] <channel>: …` line for each completed or failed send instead of the JSON events.

Delivery logging is best effort. A logging failure does not change the result of a send. An inaccessible or non-string optional message `id` is left out of the receipt and log without changing delivery success.

Read the [Channels guide](https://vitehub.dev/docs/channels) for Server Env credentials, H3 and Nitro handlers, webhook targets, generated types, and delivery logs. Use the [public import reference](https://vitehub.dev/docs/reference/import-paths) for every import path. `@vite-hub/channels/vite` exports `hubChannels()`, the plugin that `vitehub({ channels })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).
