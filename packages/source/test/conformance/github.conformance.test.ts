import { vi } from "vitest"

import { githubSourceCapabilities } from "../../src/capabilities.ts"
import { github, useSource } from "../../src/index.ts"
import { stubGitHubSource } from "../sources/fixtures/github.ts"
import { defineSourceConformanceSuite } from "./spec.ts"

defineSourceConformanceSuite({
  after: () => vi.unstubAllGlobals(),
  before: () => stubGitHubSource({ "docs/start.md": "# Start\n" }),
  capabilities: githubSourceCapabilities,
  content: "# Start\n",
  key: "docs/start.md",
  name: "github",
  open: () => useSource(github({ auth: false, repo: "acme/app" })),
})
