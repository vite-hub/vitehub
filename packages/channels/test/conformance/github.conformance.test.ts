import { githubCapabilities } from "../../src/capabilities.ts"
import { github } from "../../src/adapters.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler, withoutOptions } from "./spec.ts"

const tracked = trackedHandler()
const channel = createChannel("github", defineChannel({ adapter: github(), on: { push: tracked.handler } }))

defineChannelConformanceSuite({
  calls: () => 0,
  capabilities: githubCapabilities,
  channel: withoutOptions(channel),
  name: "github",
})

defineChannelInboundConformanceSuite({
  channel: withoutOptions(channel),
  event: id => ({ data: { id }, id, name: "push" }),
  failure: tracked.failure,
  handled: tracked.handled,
  invalid: { data: {}, id: "", name: "push" },
  name: "github",
  skipped: { data: {}, id: "event-1", name: "ping" },
})
