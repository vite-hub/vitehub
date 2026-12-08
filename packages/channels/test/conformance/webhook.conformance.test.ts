import { webhookCapabilities } from "../../src/capabilities.ts"
import { webhook } from "../../src/adapters.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler } from "./spec.ts"

const tracked = trackedHandler()
const channel = createChannel("hooks", defineChannel({ adapter: webhook({ secret: false }), on: { webhook: tracked.handler } }))

defineChannelConformanceSuite({
  calls: () => 0,
  capabilities: webhookCapabilities,
  channel,
  name: "webhook",
})

defineChannelInboundConformanceSuite({
  channel,
  event: id => ({ data: { id }, id, name: "webhook" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "event-1", name: "" },
  name: "webhook",
})
