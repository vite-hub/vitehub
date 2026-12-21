import { afterAll, beforeAll, beforeEach } from "vitest"

import { setConnectionsRuntimeConfig } from "../../../connections/src/runtime/state.ts"
import { bluesky } from "../../src/adapters.ts"
import { blueskyCapabilities } from "../../src/capabilities.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { setupBlueskyConnection } from "../support/runtime.ts"
import { DID, OWNER, fakePds, postCid } from "./fake-pds.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler } from "./spec.ts"

const pds = fakePds()
const tracked = trackedHandler()
const channel = createChannel("bluesky", defineChannel({ adapter: bluesky({ connection: "bluesky" }), on: { mention: tracked.handler } }))

const record = {
  $type: "app.bsky.feed.post",
  createdAt: "2026-12-06T10:00:00.000Z",
  facets: [{ features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }], index: { byteEnd: 11, byteStart: 0 } }],
  text: "@alice.test look at https://vitehub.dev",
}

const commit = (rkey: string, patch: object = {}) => ({ commit: { cid: postCid, collection: "app.bsky.feed.post", operation: "create", record, rev: "r", rkey, ...patch }, did: OWNER, kind: "commit" as const, time_us: 1 })

beforeAll(() => setupBlueskyConnection(pds))
beforeEach(() => { pds.state.offline = false })
afterAll(() => setConnectionsRuntimeConfig(undefined))

defineChannelConformanceSuite({
  calls: () => pds.hits.filter(hit => hit.path === "com.atproto.repo.createRecord").length,
  capabilities: blueskyCapabilities,
  channel,
  failure: { arm: () => { pds.state.offline = true } },
  name: "bluesky",
})

defineChannelInboundConformanceSuite({
  channel,
  event: id => commit(id),
  failure: tracked.failure,
  handled: tracked.handled,
  name: "bluesky",
  skipped: commit("skipped", { operation: "delete" }),
})
