import { createChannel, defineChannel } from "@vite-hub/channels"
import { discordCapabilities } from "@vite-hub/channels/capabilities"

import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler } from "./spec.ts"
import { discordConnector, withChatSend } from "../../src/server/internal.ts"
import { fakeChat, installFakeKV } from "./fake-chat.ts"

installFakeKV()
const threads = { decode: (threadId: string) => ({ threadId }), encode: ({ channel }: { channel: string }) => channel }

const fake = fakeChat(threads)
const tracked = trackedHandler()
const channel = createChannel("discord", defineChannel({ adapter: withChatSend({ kind: "discord" }, discordCapabilities, () => discordConnector({ adapter: fake.adapter as never })), on: { mention: tracked.handler } }))

defineChannelConformanceSuite({
  calls: fake.calls,
  capabilities: discordCapabilities,
  channel,
  failure: fake.failure,
  missing: fake.missing,
  name: "discord",
  recipient: "discord:guild:channel",
})

defineChannelInboundConformanceSuite({
  channel,
  event: id => ({ data: { id }, id, name: "mention" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "mention" },
  name: "discord",
})
