import { mcpResourcesSourceCapabilities } from "../../src/capabilities.ts"
import { useSource } from "../../src/index.ts"
import { mcpResources } from "../../src/mcp.ts"
import { defineSourceConformanceSuite } from "./spec.ts"

defineSourceConformanceSuite({
  capabilities: mcpResourcesSourceCapabilities,
  content: "# Start\n",
  key: "docs/start.md",
  name: "mcpResources",
  open: () => useSource(mcpResources({
    server: {
      async listResources() {
        return { resources: [{ name: "start.md", uri: "resource://docs/start.md" }] }
      },
      async readResource({ uri }) {
        return { contents: [{ text: "# Start\n", uri }] }
      },
    },
  })),
})
