---
description: "Fix AGENT_DISCORD_GATEWAY_CHANNEL_CONFLICT in ViteHub. Two Discord Channels with an on.mention handler ask to open the Gateway for the same bot."
seo.title: "AGENT_DISCORD_GATEWAY_CHANNEL_CONFLICT: two Discord Channels share one Gateway"
---

The build throws `AGENT_DISCORD_GATEWAY_CHANNEL_CONFLICT` when more than one Discord Channel has an `on.mention` handler. The message names the Channels.

## Why it happens

ViteHub opens one Discord Gateway connection for each app, and the Channels share one bot token. If more than one Channel opened a connection, each of them could receive the same direct message.

## Fix it

Keep `on.mention` on one Discord Channel. Route events to other handlers or Queues from that handler.

```diff [server/channels/sales.ts]
 export default defineChannel({
   adapter: discord(),
-  on: { mention: event => sendQueue("sales", event.data) },
 })
```

## Related

- [Channels server API](/docs/channels/server-api)
