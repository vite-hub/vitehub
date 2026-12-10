import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { localQueueCapabilities } from "../../src/capabilities.ts"
import { closeLocalQueues, createLocalQueueRuntimeClient, startLocalQueue } from "../../src/internal/runtime/local-client.ts"
import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../../src/internal/runtime/state.ts"
import { namedQueueHandle } from "../../src/runtime/client.ts"
import { defineQueueConformanceSuite } from "./spec.ts"

let base = ""

defineQueueConformanceSuite({
  behavior: { enqueuedAt: true, repeatedKey: "duplicate", stableId: true },
  capabilities: localQueueCapabilities,
  async deliver() {},
  name: "local",
  queue: name => namedQueueHandle(name),
  async setup(definitions) {
    base = await mkdtemp(join(tmpdir(), "vitehub-queue-conformance-"))
    const config = { base, driver: "local" } as const
    setQueueRuntimeConfig(config, createLocalQueueRuntimeClient)
    setQueueRuntimeRegistry(Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, async () => ({ default: definition })])))
    startLocalQueue(config)
  },
  async teardown() {
    closeLocalQueues()
    setQueueRuntimeConfig(undefined)
    setQueueRuntimeRegistry(undefined)
    await rm(base, { force: true, recursive: true })
  },
})
