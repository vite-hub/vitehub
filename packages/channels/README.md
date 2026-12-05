# @vite-hub/channels

[![npm version](https://img.shields.io/npm/v/@vite-hub/channels)](https://npmx.dev/package/@vite-hub/channels)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/channels)](https://npmx.dev/package/@vite-hub/channels)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/channels` defines Channels: one connection to a platform, such as Slack, Teams, Stripe, or your own API, for messages in both directions. A Channel sends through its adapter, and a Channel with an HTTP sender adapter receives webhooks and sends each event to a target.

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

`deliveryId` is a new UUID for every send. It identifies the attempt in logs and results; it does not deduplicate sends.

Pass `idempotencyKey` to send a message once. A later send with the same key through the same Channel does not call the adapter and returns the first receipt:

```ts fragment
const [error, receipt] = await alerts.send("Invoice 42 is paid.", { label: "billing", idempotencyKey: "invoice-paid:42" })
```

A key answers repeats for one year, and a failed send frees it. With a Database in `vitehub()`, the keys live in its table `vitehub_idempotency_keys` and every server shares them. Without one, they live in the memory of the process. `createChannel(name, definition, { store })` takes another store, such as `{ useLeases, withIdempotency }` from `vite-hub/database`.

Pass `interval` to send at most one message through the Channel per interval. Inside the interval, `send()` returns `CHANNEL_SEND_PACED` with `error.retryAfter` in seconds:

```ts fragment
const [error] = await alerts.send("New release.", { label: "release", interval: "15m" })
if (error?.code === "CHANNEL_SEND_PACED") console.log(`Try again in ${error.retryAfter} seconds.`)
```

A failed send does not use up the interval. With a Database, a lease in its table `vitehub_leases` holds the interval for every server.

The message type comes from the adapter's `send`. A message is non-empty text, or an object that the adapter accepts, such as a card from the chat adapters in `vite-hub/channels/adapters`. `ChannelMessage<typeof adapter>` names it.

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

`webhook()` and `stripe()` are adapters for HTTP senders. They are plain data: `@vite-hub/agent` serves their webhooks on its Agent webhook route, which checks the signature, stores the delivery, drops repeats by delivery ID, and retries the target. The Vite plugin fails the build when a Channel imports `webhook()` or `stripe()` and the Agent Vite plugin is off.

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

`on` maps event names to targets: a handler, or a trigger from `defineChannelTrigger()` in `@vite-hub/agent/channels`. A handler that throws or returns a failed `Result` runs again. Chat adapters, such as `slack()` and `teams()`, come from `@vite-hub/agent/channels` because they need the Chat SDK.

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

`send()` waits for the adapter and returns a `Result` from `@vite-hub/runtime`: `[undefined, receipt]` or `[error, undefined]`. `error.code` is `CHANNEL_INVALID_SEND` for invalid input or an adapter without `send`, `CHANNEL_DEFINITION_FAILED` when the Channel is missing or fails to load, `CHANNEL_SEND_FAILED` when the adapter fails, `CHANNEL_SEND_IN_PROGRESS` when another send with the same `idempotencyKey` still runs, `CHANNEL_SEND_PACED` inside the `interval` of an earlier send, with `error.retryAfter` in seconds, and `CHANNEL_STORE_FAILED` when the store of keys and leases fails. `error.cause` keeps the adapter error. Check the error before using the receipt. Outbound sends are not retried, and they have no timeout. Only `idempotencyKey` with its receipt and the `interval` lease are persisted. Add those behaviors before `send()` or inside the adapter when the delivery contract requires them.

Named clients share one definition load for the active registry. A failed definition load can be retried by a later `send()` call. Replacing the runtime registry invalidates that load for existing clients.

For each send, Channels tries to write `outbound.started` and either `outbound.completed` or `outbound.failed` JSON metadata under the `vitehub.channel.send` scope. Input validation and definition-loading failures return before delivery logging starts. ViteHub leaves out message text and options. Failed events include up to 2,000 characters of the thrown error message, so adapters must not put credentials or message content in errors. Adapter code can still read, transmit, or log every value it receives; keep credentials in server-only configuration and redact provider failures before throwing them. In development (`NODE_ENV=development`), Channels prints one readable `[channels] <channel>: …` line for each completed or failed send instead of the JSON events.

Delivery logging is best effort. A logging failure does not change the result of a send. An inaccessible or non-string optional message `id` is left out of the receipt and log without changing delivery success.

Read the [Channels guide](https://vitehub.dev/docs/channels) for Server Env credentials, H3 and Nitro handlers, webhook targets, generated types, and delivery logs. Use the [public import reference](https://vitehub.dev/docs/reference/import-paths) for every import path. `@vite-hub/channels/vite` exports `hubChannels()`, the plugin that `vitehub({ channels })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).
