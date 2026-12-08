import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach } from "vitest"

import { localStoreCapabilities } from "../src/core/capabilities.ts"
import { createLocalWorkspaceStore } from "../src/storage/local.ts"
import { defineStoreConformance } from "./store-conformance.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

defineStoreConformance({
  title: "local Workspace Store conformance",
  capabilities: localStoreCapabilities,
  create: async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-store-local-"))
    roots.push(root)
    return createLocalWorkspaceStore(root, { locks: "process" })
  },
})
