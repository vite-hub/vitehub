import { globSourceCapabilities } from "../../src/capabilities.ts"
import { glob, useSource } from "../../src/index.ts"
import { defineSourceConformanceSuite } from "./spec.ts"

defineSourceConformanceSuite({
  capabilities: globSourceCapabilities,
  content: "# Start\n",
  key: "docs/start.md",
  name: "glob",
  open: rootDir => useSource(glob({ include: "docs/*.md" }), { rootDir }),
})
