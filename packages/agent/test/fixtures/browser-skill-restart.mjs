import { useWorkspaceFacade } from "@vite-hub/workspace/internal/workspace"
import { resolveAgentCapabilities } from "../../src/capability-runtime.ts"
import { browser } from "../../src/capabilities/browser.ts"

const [root, skillContent] = process.argv.slice(2)
const path = ".agents/skills/agent-browser/SKILL.md"
const definition = { name: "browser-skill-restart", store: { driver: "local", root }, sources: {} }
const workspace = useWorkspaceFacade(definition.name, { definition, mode: "write" })
const resolved = await resolveAgentCapabilities({
  capabilities: [browser({ runtime: "external", skillContent })],
}, { runtime: "unknown", runtimeConfig: {}, memo() {}, waitUntil() {} }, {}, workspace, "write", {
  driverKind: "provider",
  invocationKind: "run",
  workspaceDefinition: definition,
})

try {
  console.log(JSON.stringify({
    content: await workspace.fs.readFile(path),
    ownership: (await workspace.fs.stat(path)).metadata?.capabilityWorkspaceContribution,
  }))
}
finally {
  await resolved.close()
}
