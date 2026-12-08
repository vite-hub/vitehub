import { memoryStoreCapabilities } from "../src/core/capabilities.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { defineStoreConformance } from "./store-conformance.ts"

defineStoreConformance({
  title: "memory Workspace Store conformance",
  capabilities: memoryStoreCapabilities,
  create: () => createMemoryWorkspaceStore(),
})
