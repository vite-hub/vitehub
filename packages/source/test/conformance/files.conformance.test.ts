import { filesSourceCapabilities } from "../../src/capabilities.ts"
import { files, useSource } from "../../src/index.ts"
import { defineSourceConformanceSuite } from "./spec.ts"

defineSourceConformanceSuite({
  capabilities: filesSourceCapabilities,
  content: "# Start\n",
  key: "docs/start.md",
  name: "files",
  open: () => useSource(files({ "docs/start.md": "# Start\n" })),
})
