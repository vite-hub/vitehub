import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { describe, expect, it } from "vitest"

import { tempRoot } from "./support/temp-root.ts"
import { discoverWorkflowDefinitions } from "../src/discovery.ts"
import { discoverWorkflowDevDefinitions } from "../src/internal/dev-registry.ts"

async function createRoot() {
  const root = await tempRoot("vitehub-workflow-dev-discovery-", tmpdir())
  return root
}

async function writeSource(file: string, source = "export default async () => 42\n") {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, source)
}

function agentSource(workflowName: string) {
  return `export default defineAgent({ runtime: agentWorkflow(${JSON.stringify(workflowName)}) })\n`
}

describe("Workflow development discovery", () => {
  it("uses the project root for a flat application Agent Workflow", async () => {
    const root = await createRoot()
    const serverDir = join(root, "src/backend")
    const layerDir = join(root, "layer/server")
    await writeSource(join(serverDir, "agents/assistant.ts"), agentSource("assistant"))
    await writeSource(join(serverDir, "agents/support/agent.ts"), agentSource("support"))
    await writeSource(join(layerDir, "agents/triage.ts"), agentSource("triage"))

    const definitions = discoverWorkflowDevDefinitions(root, [serverDir, layerDir], true)
    expect(definitions.find(definition => definition.name === "assistant")).toMatchObject({ sourceRootDir: root })
    expect(definitions.find(definition => definition.name === "support")?.sourceRootDir).toBeUndefined()
    expect(definitions.find(definition => definition.name === "triage")?.sourceRootDir).toBeUndefined()
  })

  it("ignores Agent Workflows that share a name with a standalone Workflow", async () => {
    const root = await createRoot()
    const handler = join(root, "server/workflows/welcome.ts")
    await writeSource(handler)
    await writeSource(join(root, "server/agents/assistant/agent.ts"), agentSource("welcome"))

    expect(discoverWorkflowDevDefinitions(root)).toEqual([
      { handler, name: "welcome", source: "server-workflows" },
    ])
    expect(() => discoverWorkflowDefinitions({ rootDir: root })).toThrow('Duplicate workflow name "welcome"')
  })

  it("ignores colliding Agent Workflow names when no standalone Workflows exist", async () => {
    const root = await createRoot()
    await writeSource(join(root, "server/agents/first/agent.ts"), agentSource("shared"))
    await writeSource(join(root, "server/agents/second/agent.ts"), agentSource("shared"))

    expect(discoverWorkflowDevDefinitions(root)).toEqual([])
    expect(() => discoverWorkflowDefinitions({ rootDir: root })).toThrow('Duplicate agent workflow name "shared"')
  })
})

describe("suffix files of a framework", () => {
  it("leaves a route file that ends in .workflow.ts to its framework", async () => {
    const root = await createRoot()
    await writeSource(join(root, "app/routes/runs.workflow.ts"), "export async function action() {\n  return Response.json({ ok: true })\n}\n")
    await writeSource(join(root, "src/welcome.workflow.ts"))

    expect(discoverWorkflowDefinitions({ rootDir: root }).map(definition => definition.name)).toEqual(["welcome"])
  })
})
