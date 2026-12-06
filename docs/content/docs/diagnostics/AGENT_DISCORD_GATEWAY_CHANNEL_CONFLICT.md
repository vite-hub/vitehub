---
title: AGENT_DISCORD_GATEWAY_CHANNEL_CONFLICT
description: Two Discord Channels ask to open the Gateway for the same bot.
---

ViteHub opens one automatic Discord Gateway connection per app. Discord Channels with an `on.mention` handler share the same bot token. If more than one Channel opened a connection, each could receive the same direct message.

Keep `on.mention` on one Discord Channel. Route events to different handlers or Queues from that handler.
