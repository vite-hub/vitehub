import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { vi } from "vitest"

import { denoKVCapabilities } from "../../src/capabilities.ts"
import { createHostedKVStorage } from "../../src/runtime/hosted-storage.ts"
import { hasDeno, openDenoKVBridge } from "./deno-kv-bridge.ts"
import { defineKVConformance } from "./spec.ts"

const root = await mkdtemp(join(tmpdir(), "vitehub-kv-conformance-"))
vi.stubGlobal("Deno", { openKv: async (path: string) => openDenoKVBridge(path) })

defineKVConformance({
  capabilities: denoKVCapabilities,
  driver: "deno-kv",
  skip: hasDeno() ? undefined : "install deno",
  async open(name) {
    return createHostedKVStorage({ store: { driver: "deno-kv", path: join(root, `${name}.sqlite`) } })
  },
  async teardown() {
    vi.unstubAllGlobals()
    await rm(root, { force: true, recursive: true })
  },
})
