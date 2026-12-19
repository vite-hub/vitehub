

import { localStoreCapabilities } from "../src/core/capabilities.ts"
import { createLocalWorkspaceStore } from "../src/storage/local.ts"
import { defineStoreConformance } from "./store-conformance.ts"
import { tempDir } from "./support/temp.ts"


defineStoreConformance({
  title: "local Workspace Store conformance",
  capabilities: localStoreCapabilities,
  create: async () => {
    const root = await tempDir("vitehub-store-local-")
    return createLocalWorkspaceStore(root, { locks: "process" })
  },
})
