import { forgejoCapabilities } from "../../src/capabilities.ts"
import { forgejo } from "../../src/adapters.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler, withoutOptions } from "./spec.ts"

const tracked = trackedHandler()
const channel = createChannel("forgejo", defineChannel({ adapter: forgejo(), on: { push: tracked.handler } }))

defineChannelConformanceSuite({
  calls: () => 0,
  capabilities: forgejoCapabilities,
  channel: withoutOptions(channel),
  name: "forgejo",
})

defineChannelInboundConformanceSuite({
  channel: withoutOptions(channel),
  event: id => ({ data: { id }, id, name: "push" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "push" },
  name: "forgejo",
  skipped: { data: {}, id: "event-1", name: "ping" },
})
