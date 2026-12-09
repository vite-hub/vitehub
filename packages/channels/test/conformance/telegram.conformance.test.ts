import { createChannel, defineChannel } from "@vite-hub/channels"
import { telegramCapabilities } from "@vite-hub/channels/capabilities"

import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler } from "./spec.ts"
import { telegramConnector, withChatSend } from "../../src/server/internal.ts"
import { fakeChat, installFakeKV } from "./fake-chat.ts"

installFakeKV()
const threads = { decode: (threadId: string) => ({ threadId }), encode: ({ channel }: { channel: string }) => channel }

const fake = fakeChat(threads)
const tracked = trackedHandler()
const channel = createChannel("telegram", defineChannel({ adapter: withChatSend({ kind: "telegram" }, telegramCapabilities, () => telegramConnector({ adapter: fake.adapter as never })), on: { mention: tracked.handler } }))

defineChannelConformanceSuite({
  calls: fake.calls,
  capabilities: telegramCapabilities,
  channel,
  failure: fake.failure,
  missing: fake.missing,
  name: "telegram",
  recipient: "telegram:123",
})

defineChannelInboundConformanceSuite({
  channel,
  event: id => ({ data: { id }, id, name: "mention" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "mention" },
  name: "telegram",
})
