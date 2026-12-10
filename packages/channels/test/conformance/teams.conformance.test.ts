import { createChannel, defineChannel } from "@vite-hub/channels"
import { teamsCapabilities } from "@vite-hub/channels/capabilities"

import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler } from "./spec.ts"
import { teamsConnector, withChatSend } from "../../src/server/internal.ts"
import { fakeChat, installFakeKV } from "./fake-chat.ts"

installFakeKV()
const serviceUrl = "https://smba.example"
const threads = {
  decode: (threadId: string) => {
    const [, conversationId = "", url = ""] = threadId.split(":")
    return { conversationId: Buffer.from(conversationId, "base64url").toString(), serviceUrl: Buffer.from(url, "base64url").toString() }
  },
  encode: ({ conversationId, serviceUrl: url }: { conversationId: string, serviceUrl: string }) => `teams:${Buffer.from(conversationId).toString("base64url")}:${Buffer.from(url).toString("base64url")}`,
}

const fake = fakeChat(threads)
const tracked = trackedHandler()
const channel = createChannel("teams", defineChannel({ adapter: withChatSend({ kind: "teams" }, teamsCapabilities, () => teamsConnector({ adapter: fake.adapter as never })), on: { mention: tracked.handler } }))

defineChannelConformanceSuite({
  calls: fake.calls,
  capabilities: teamsCapabilities,
  channel,
  failure: fake.failure,
  missing: fake.missing,
  name: "teams",
  recipient: threads.encode({ conversationId: "19:general@thread.tacv2", serviceUrl }),
})

defineChannelInboundConformanceSuite({
  channel,
  event: id => ({ data: { id }, id, name: "mention" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "mention" },
  name: "teams",
})
