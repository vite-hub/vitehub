import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { fileSourceCapabilities, filesSourceCapabilities, githubSourceCapabilities, globSourceCapabilities, mcpResourcesSourceCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the loaders", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/source/hosts.md", import.meta.url), {
    "file()": fileSourceCapabilities,
    "files()": filesSourceCapabilities,
    "github()": githubSourceCapabilities,
    "glob()": globSourceCapabilities,
    "mcpResources()": mcpResourcesSourceCapabilities,
  })
})
