import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { fsLiteCapabilities } from "../../src/capabilities.ts"
import { createHostedKVStorage } from "../../src/runtime/hosted-storage.ts"
import { defineKVConformance } from "./spec.ts"

const root = await mkdtemp(join(tmpdir(), "vitehub-kv-conformance-"))

defineKVConformance({
  capabilities: fsLiteCapabilities,
  driver: "fs-lite",
  expiry: 1,
  async open(name) {
    return createHostedKVStorage({ store: { base: join(root, name), driver: "fs-lite" } })
  },
  async teardown() {
    await rm(root, { force: true, recursive: true })
  },
})
