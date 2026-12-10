import { gmailCapabilities } from "../../src/capabilities.ts"
import { gmail } from "../../src/adapters.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler, withoutOptions } from "./spec.ts"

const tracked = trackedHandler()
const channel = createChannel("gmail", defineChannel({ adapter: gmail(), on: { received: tracked.handler } }))

defineChannelConformanceSuite({
  calls: () => 0,
  capabilities: gmailCapabilities,
  channel: withoutOptions(channel),
  name: "gmail",
})

defineChannelInboundConformanceSuite({
  channel: withoutOptions(channel),
  event: id => ({ data: { id }, id, name: "received" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "received" },
  name: "gmail",
  skipped: { data: {}, id: "event-1", name: "deleted" },
})
