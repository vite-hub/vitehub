import { randomUUID } from "node:crypto"

import { upstashCapabilities } from "../../src/capabilities.ts"
import { createHostedKVStorage } from "../../src/runtime/hosted-storage.ts"
import { defineKVConformance } from "./spec.ts"

const url = process.env.VITEHUB_TEST_UPSTASH_URL
const token = process.env.VITEHUB_TEST_UPSTASH_TOKEN
const run = randomUUID()

defineKVConformance({
  capabilities: upstashCapabilities,
  driver: "upstash",
  expiry: 1,
  skip: url && token ? undefined : "set VITEHUB_TEST_UPSTASH_URL and VITEHUB_TEST_UPSTASH_TOKEN",
  async open(name) {
    return createHostedKVStorage({ store: { base: `vitehub:conformance:${run}:${name}`, driver: "upstash", token: token ?? "", url: url ?? "" } })
  },
})
