import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterAll, beforeAll, beforeEach } from "vitest"

import { bluesky as blueskyProvider } from "../../../connections/src/bluesky.ts"
import { defineConnection } from "../../../connections/src/definition.ts"
import { getConnectionsRuntime, setConnectionsRuntimeConfig } from "../../../connections/src/runtime/state.ts"
import { createDatabaseConnectionStore } from "../../../connections/src/store.ts"
import { bluesky } from "../../src/adapters.ts"
import { blueskyCapabilities } from "../../src/capabilities.ts"
import { createChannel, defineChannel } from "../../src/index.ts"
import { DID, HANDLE, OWNER, PASSWORD, fakePds, postCid } from "./fake-pds.ts"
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

beforeAll(async () => {
  const store = createDatabaseConnectionStore({ activityRetention: false, db: drizzle({ client: createClient({ url: ":memory:" }) }), encryptionKeys: [new Uint8Array(32).fill(3)] })
  setConnectionsRuntimeConfig({ definitions: { bluesky: defineConnection({ provider: blueskyProvider({ handle: HANDLE, service: pds.origin }) }) }, fetch: pds.fetch, store })
  await getConnectionsRuntime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
})

beforeEach(() => {
  pds.state.offline = false
})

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
