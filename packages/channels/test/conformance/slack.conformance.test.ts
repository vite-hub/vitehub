import { createChannel, defineChannel } from "@vite-hub/channels"
import { slackCapabilities } from "@vite-hub/channels/capabilities"

import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler } from "./spec.ts"
import { slackConnector, withChatSend } from "../../src/server/internal.ts"
import { fakeChat, installFakeKV } from "./fake-chat.ts"

installFakeKV()
const threads = {
  decode: (threadId: string) => {
    const [, channel = "", threadTs = ""] = threadId.split(":")
    return { channel, threadTs }
  },
  encode: ({ channel, threadTs }: { channel: string, threadTs: string }) => `slack:${channel}:${threadTs}`,
}

const fake = fakeChat(threads)
const tracked = trackedHandler()
const channel = createChannel("slack", defineChannel({ adapter: withChatSend({ kind: "slack" }, slackCapabilities, () => slackConnector({ adapter: fake.adapter as never })), on: { mention: tracked.handler } }))

defineChannelConformanceSuite({
  calls: fake.calls,
  capabilities: slackCapabilities,
  channel,
  failure: fake.failure,
  missing: fake.missing,
  name: "slack",
  recipient: "slack:C123",
})

defineChannelInboundConformanceSuite({
  channel,
  event: id => ({ data: { id }, id, name: "mention" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "mention" },
  name: "slack",
})
