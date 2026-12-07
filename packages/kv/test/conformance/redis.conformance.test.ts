import { randomUUID } from "node:crypto"

import { redisCapabilities } from "../../src/capabilities.ts"
import { createHostedKVStorage } from "../../src/runtime/hosted-storage.ts"
import { defineKVConformance } from "./spec.ts"

const url = process.env.VITEHUB_TEST_REDIS_URL
const run = randomUUID()

defineKVConformance({
  capabilities: redisCapabilities,
  driver: "redis",
  expiry: 1,
  skip: url ? undefined : "set VITEHUB_TEST_REDIS_URL",
  async open(name) {
    return createHostedKVStorage({ store: { base: `vitehub:conformance:${run}:${name}`, driver: "redis", url: url ?? "" } })
  },
})
