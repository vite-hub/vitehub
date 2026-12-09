import { fileSourceCapabilities } from "../../src/capabilities.ts"
import { file, useSource } from "../../src/index.ts"
import { defineSourceConformanceSuite } from "./spec.ts"

defineSourceConformanceSuite({
  capabilities: fileSourceCapabilities,
  content: "# Start\n",
  key: "docs/start.md",
  name: "file",
  open: rootDir => useSource(file({ path: "docs/start.md" }), { rootDir }),
})
