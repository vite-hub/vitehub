import { stripe } from "../../src/adapters.ts"
import { stripeCapabilities } from "../../src/capabilities.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler, withoutOptions } from "./spec.ts"

const tracked = trackedHandler()
const channel = createChannel("payments", defineChannel({ adapter: stripe(), on: { "invoice.paid": tracked.handler } }))

defineChannelConformanceSuite({
  calls: () => 0,
  capabilities: stripeCapabilities,
  channel: withoutOptions(channel),
  name: "stripe",
})

defineChannelInboundConformanceSuite({
  channel: withoutOptions(channel),
  event: id => ({ data: { id }, id, name: "invoice.paid" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "invoice.paid" },
  name: "stripe",
  skipped: { data: {}, id: "evt_skipped", name: "customer.created" },
})
