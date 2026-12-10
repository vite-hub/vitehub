import { gitlabCapabilities } from "../../src/capabilities.ts"
import { gitlab } from "../../src/adapters.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler, withoutOptions } from "./spec.ts"

const tracked = trackedHandler()
const channel = createChannel("gitlab", defineChannel({ adapter: gitlab(), on: { push: tracked.handler } }))

defineChannelConformanceSuite({
  calls: () => 0,
  capabilities: gitlabCapabilities,
  channel: withoutOptions(channel),
  name: "gitlab",
})

defineChannelInboundConformanceSuite({
  channel: withoutOptions(channel),
  event: id => ({ data: { id }, id, name: "push" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "push" },
  name: "gitlab",
  skipped: { data: {}, id: "event-1", name: "ping" },
})
