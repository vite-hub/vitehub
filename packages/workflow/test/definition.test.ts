import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { setAgentProjectAliases } from "@vite-hub/internal/build/colocated-agent-files"
import { features } from "@vite-hub/internal/features"
import { describe, expect, it } from "vitest"

import { tempRoot } from "./support/temp-root.ts"
import { defineWorkflow } from "../src/definition.ts"
import { discoverWorkflowDefinitions } from "../src/discovery.ts"
import { checkWorkflowSource } from "../src/internal/workflow-rules.ts"

describe("workflow definitions", () => {
  it("takes one object with run() and no name", () => {
    expect(() => defineWorkflow((async () => ({ ok: true })) as never)).toThrow(expect.objectContaining({ code: "WORKFLOW_C0015" }))
    expect(() => defineWorkflow({ name: "onboard", run: async () => undefined } as never)).toThrow(/does not support the "name" option/)
    expect(() => defineWorkflow({} as never)).toThrow(expect.objectContaining({ code: "WORKFLOW_C0014" }))
    const run = async () => ({ ok: true })
    expect(defineWorkflow({ run })).toEqual({ run })
  })

  it.each<[string, Record<string, unknown>, string]>([
    ["handler", { handler: async () => undefined }, "renamed to `run(event, step)`"],
    ["native", { native: async () => undefined, run: async () => undefined }, "`native` was removed"],
    ["rootStep", { rootStep: true, run: async () => undefined }, "`rootStep` was removed"],
  ])("explains how to migrate the removed %s option", (_key, definition, message) => {
    expect(() => defineWorkflow(definition as never)).toThrow(expect.objectContaining({ code: "WORKFLOW_C0015", message: expect.stringContaining(message) }))
  })

  it("rejects a schema that is not a Standard Schema", () => {
    expect(() => defineWorkflow({ run: () => undefined, schema: { parse: () => undefined } } as never)).toThrow(/must be a Standard Schema/)
  })

  it("loads the starter that `vitehub add workflow` writes", async () => {
    const root = await tempRoot("vitehub-workflow-starter-", tmpdir())
    const file = join(root, "welcome.ts")
    const starterSource = features.workflow.definition!.template("welcome")
    expect(checkWorkflowSource(starterSource, file).steps.map(step => step.name)).toEqual(["load"])
    const source = starterSource
      .replace("\"vite-hub/workflow\"", JSON.stringify(fileURLToPath(new URL("../src/definition.ts", import.meta.url))))
    await writeFile(file, source)

    const { default: definition } = await import(pathToFileURL(file).href) as { default: ReturnType<typeof defineWorkflow<{ id: string }>> }
    const ranSteps: string[] = []
    const step = {
      do: async (name: string, run: (context: { attempt: number, signal: AbortSignal }) => unknown) => {
        ranSteps.push(name)
        return await run({ attempt: 1, signal: new AbortController().signal })
      },
    }

    await expect(definition.run({ id: "run-1", name: "welcome", payload: { id: "user-1" }, timestamp: new Date() }, step as never)).resolves.toEqual({ id: "user-1" })
    expect(ranSteps).toEqual(["load"])
  })

  it("lets an app Workflow share a name with a runner Agent", async () => {
    const rootDir = await tempRoot("vitehub-workflow-discovery-", tmpdir())
    await mkdir(join(rootDir, "src"))
    await writeFile(join(rootDir, "src", "daily.workflow.ts"), "export default null")
    await writeFile(join(rootDir, "src", "daily.agent.ts"), 'import daily from "./daily"; export { daily as default }')
    await writeFile(join(rootDir, "src", "daily.ts"), 'export default defineAgent({ runner: "home", driver: { run } })')
    await writeFile(join(rootDir, "src", "other.agent.ts"), 'export default defineAgent({ runtime: agentWorkflow("other"), runner: "home" })')
    await writeFile(join(rootDir, "src", "alias.agent.ts"), 'const settings = { runner: "home" }; const options = settings; export default defineAgent(options)')
    await writeFile(join(rootDir, "src", "named.agent.ts"), 'export { daily as default } from "./named"')
    await writeFile(join(rootDir, "src", "named.ts"), 'export const daily = defineAgent({ runner: "home" }); export default defineAgent({ driver })')
    await writeFile(join(rootDir, "src", "factory.agent.ts"), 'const make = defineAgent; const dailyAgent = make({ runner: "home", driver }); export default dailyAgent')
    await writeFile(join(rootDir, "src", "public.agent.ts"), 'import { defineAgent as make } from "vite-hub/agent"; const dailyAgent = make({ runner: "home" }); export default dailyAgent')
    await writeFile(join(rootDir, "src", "namespace.agent.ts"), 'import * as api from "vite-hub/agent"; const dailyAgent = api.defineAgent({ runner: "home" }); export default dailyAgent')
    setAgentProjectAliases(rootDir, { "@": join(rootDir, "src") })
    await writeFile(join(rootDir, "src", "project.agent.ts"), 'import selectedAgent from "@/daily"; export default selectedAgent')
    await writeFile(join(rootDir, "src", "options.agent.ts"), 'export default defineAgent(flag ? { runner: "home" } : { runner: "home" })')
    await writeFile(join(rootDir, "src", "conditional.agent.ts"), 'const selectedAgent = flag ? defineAgent({ runner: "home" }) : defineAgent({ runner: "home" }); export default selectedAgent')
    await writeFile(join(rootDir, "src", "selected.agent.ts"), 'const dailyAgent = defineAgent({ runner: "home" }); const selectedAgent = dailyAgent; export default selectedAgent')
    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([expect.objectContaining({ name: "daily", source: "vite-suffix" })])
  })

  it("discovers Vite suffix and server workflow definitions", async () => {
    const rootDir = await tempRoot("vitehub-workflow-discovery-", tmpdir())
    await mkdir(join(rootDir, "src"), { recursive: true })
    await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
    await writeFile(join(rootDir, "src", "daily.workflow.ts"), "export default null\n", "utf8")
    await writeFile(join(rootDir, "server", "workflows", "welcome.ts"), "export default null\n", "utf8")

    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([
      expect.objectContaining({ name: "daily", source: "vite-suffix" }),
      expect.objectContaining({ name: "welcome", source: "server-workflows" }),
    ])
  })

  it("fails with WORKFLOW_STEP_FILES_REMOVED for a folder with numbered step files", async () => {
    const rootDir = await tempRoot("vitehub-workflow-folder-discovery-", tmpdir())
    await mkdir(join(rootDir, "server", "workflows", "import-products"), { recursive: true })
    await writeFile(join(rootDir, "server", "workflows", "import-products", "02.load.ts"), "export default null\n", "utf8")
    await writeFile(join(rootDir, "server", "workflows", "import-products", "01.extract.ts"), "export default null\n", "utf8")
    await writeFile(join(rootDir, "server", "workflows", "import-products", "01.extract.test.ts"), "export {}\n", "utf8")

    expect(() => discoverWorkflowDefinitions({ mode: "server-workflows", scanDirs: [join(rootDir, "server")] })).toThrow(expect.objectContaining({
      code: "WORKFLOW_STEP_FILES_REMOVED",
      message: expect.stringContaining("01.extract.ts, 02.load.ts"),
    }))
  })

  it("does not discover Workflow or Agent Workflow definitions from nested Git worktrees", async () => {
    const rootDir = await tempRoot("vitehub-workflow-nested-worktree-", tmpdir())
    const workflowDir = join(rootDir, "server", "workflows", "daily")
    const workflowWorktree = join(rootDir, "server", "workflows", "unrelated-worktree")
    const agentDir = join(rootDir, "server", "agents", "support")
    const agentWorktree = join(rootDir, "server", "agents", "unrelated-worktree")
    await Promise.all([
      mkdir(workflowDir, { recursive: true }),
      mkdir(workflowWorktree, { recursive: true }),
      mkdir(agentDir, { recursive: true }),
      mkdir(agentWorktree, { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(workflowDir, "index.ts"), "export default null\n", "utf8"),
      writeFile(join(workflowWorktree, ".git"), "gitdir: /tmp/workflow.git\n", "utf8"),
      writeFile(join(workflowWorktree, "index.ts"), "export default null\n", "utf8"),
      writeFile(join(agentDir, "agent.ts"), "export default defineAgent({ runtime: agentWorkflow() })\n", "utf8"),
      writeFile(join(agentWorktree, ".git"), "gitdir: /tmp/agent.git\n", "utf8"),
      writeFile(join(agentWorktree, "agent.ts"), "export default defineAgent({ runtime: agentWorkflow() })\n", "utf8"),
    ])

    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([
      expect.objectContaining({ name: "daily", source: "server-workflows" }),
      expect.objectContaining({ name: "support", source: "agent-workflow" }),
    ])
  })

  it("fails when flat and folder workflows use the same name", async () => {
    const rootDir = await tempRoot("vitehub-workflow-folder-duplicate-", tmpdir())
    await mkdir(join(rootDir, "server", "workflows", "welcome"), { recursive: true })
    await writeFile(join(rootDir, "server", "workflows", "welcome.ts"), "export default null\n", "utf8")
    await writeFile(join(rootDir, "server", "workflows", "welcome", "index.ts"), "export default null\n", "utf8")

    expect(() => discoverWorkflowDefinitions({ mode: "server-workflows", scanDirs: [join(rootDir, "server")] })).toThrow(/Duplicate workflow name "welcome"/)
  })

  it("does not discover defineWorkflow calls outside workflow definition locations", async () => {
    const rootDir = await tempRoot("vitehub-workflow-runtime-helper-", tmpdir())
    await mkdir(join(rootDir, "server"), { recursive: true })
    await writeFile(join(rootDir, "server", "chat.ts"), [
      `import { defineWorkflow } from "@vite-hub/workflow"`,
      `export const chatReply = defineWorkflow({`,
      `  run: async () => ({ ok: true }),`,
      `})`,
    ].join("\n"), "utf8")

    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([])
  })

  it("discovers nested file Agent workflows inside folder Agents without discovering helpers", async () => {
    const rootDir = await tempRoot("vitehub-agent-workflow-nested-file-", tmpdir())
    const agentDir = join(rootDir, "server", "agents", "team")
    await mkdir(agentDir, { recursive: true })
    await writeFile(join(agentDir, "agent.ts"), "export default defineAgent({ runtime: agentWorkflow() })\n", "utf8")
    await writeFile(join(agentDir, "review.ts"), "export default defineAgent({ runtime: agentWorkflow() })\n", "utf8")
    await writeFile(join(agentDir, "config.ts"), "export default defineAgent({ runtime: agentWorkflow() })\n", "utf8")
    await writeFile(join(agentDir, "helper.ts"), "export const helper = true\n", "utf8")

    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([
      expect.objectContaining({ name: "team", source: "agent-workflow" }),
      expect.objectContaining({ name: "team/config", source: "agent-workflow" }),
      expect.objectContaining({ name: "team/review", source: "agent-workflow" }),
    ])
  })

  it("discovers Agent Definitions as workflows by default and honors runtime overrides", async () => {
    const rootDir = await tempRoot("vitehub-agent-workflow-discovery-", tmpdir())
    await mkdir(join(rootDir, "src"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "inline"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "inline", "workspace"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "inline", "workspace", "src"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "named"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "mentioned"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "typed-inline"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "typed-named"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "wrapped"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "wrapped-index", "definition"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "dynamic"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "imported"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "imported-comment"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "wrapped-inline"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "index-folder", "workspace", "src"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "team"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "team", "skills", "helper"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "variable-inline"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "variable-typed"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "variable-function-typed"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "aliased"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "options-inline"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "block-comment"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "shorthand-inline"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "shorthand-named"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "js-wrapper"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "trailing-comment"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "workspace"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "external-wrapper"), { recursive: true })
    await writeFile(join(rootDir, "src", "support.agent.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "src", "named-worker.agent.ts"), "export default defineAgent({ runtime: agentWorkflow('suffix-custom'), driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "inline", "agent.ts"), "export default defineAgent({ runtime: false, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "inline", "workspace", "source.ts"), "export const runtime = false\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "inline", "workspace", "src", "agent.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "named", "agent.ts"), "const helper = defineAgent({ runtime: false, driver: { run } })\nexport default defineAgent({ runtime: agentWorkflow('custom-name'), driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "mentioned", "agent.ts"), "export default defineAgent({ driver: { run: () => 'runtime: false' }, metadata: { runtime: false } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "typed-inline", "agent.ts"), "export default defineAgent<Runtime>({ runtime: /* inline */ false as const, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "typed-named", "agent.ts"), "import { defineAgent } from '@vite-hub/agent'\nexport default defineAgent<{ handler: () => string }, Options>({ runtime: /* provider */ agentWorkflow(/* stable */ 'typed-custom'), driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "wrapped", "agent.ts"), "export { default } from './definition'\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "wrapped", "definition.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "wrapped-index", "agent.ts"), "export { default } from './definition'\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "wrapped-index", "definition", "index.ts"), "export default defineAgent({ runtime: agentWorkflow('wrapped-custom'), driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "dynamic", "agent.ts"), "export default defineAgent(createOptions())\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "imported", "agent.ts"), "import reviewAgent from './definition'\nexport default reviewAgent\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "imported", "definition.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "imported-comment", "agent.ts"), "// import reviewAgent from './old'\nimport reviewAgent from './definition'\nexport default reviewAgent\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "imported-comment", "old.ts"), "export default defineAgent({ runtime: false, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "imported-comment", "definition.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "wrapped-inline", "agent.ts"), "export { default } from './definition'\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "wrapped-inline", "definition.ts"), "export default defineAgent({ runtime: false, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "index-folder", "index.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "index-folder", "workspace", "src", "agent.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "team", "agent.ts"), "export { default } from './review'\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "team", "index.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "team", "review.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "team", "helper.ts"), "export default { driver: { run } }\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "team", "commented-wrapper.ts"), "// export { default } from './agent'\nexport const example = true\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "team", "skills", "helper", "agent.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "variable-inline", "agent.ts"), "const supportAgent = defineAgent({ runtime: false, driver: { run } })\nexport default supportAgent\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "variable-typed", "agent.ts"), "const jobsAgent: AgentDefinition<{ region: string; token: string }> = defineAgent({ runtime: agentWorkflow('typed-variable'), driver: { run } })\nexport default jobsAgent\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "variable-function-typed", "agent.ts"), "const jobsAgent: AgentDefinition<{ handler: () => string }> = defineAgent({ runtime: false, driver: { run } })\nexport default jobsAgent\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "aliased", "agent.ts"), "import { defineAgent as agent } from '@vite-hub/agent'\nexport default agent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "options-inline", "agent.ts"), "const options = { runtime: false, driver: { run } }\nexport default defineAgent(options)\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "block-comment", "agent.ts"), "export default defineAgent({ runtime: agentWorkflow('billing') /* hosted */, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "shorthand-inline", "agent.ts"), "const runtime = false as const\nexport default defineAgent({ runtime, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "shorthand-named", "agent.ts"), "const runtime = agentWorkflow('shorthand-custom')\nexport default defineAgent({ runtime, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "js-wrapper", "agent.ts"), "export { default } from './definition.js'\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "js-wrapper", "definition.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "trailing-comment", "agent.ts"), "export default defineAgent({ runtime: agentWorkflow('commented-name') // hosted workflow\n, driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "workspace", "foo.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "external.ts"), "export default defineAgent({ driver: { run } })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "external-wrapper", "agent.ts"), "export { default } from '../external'\n", "utf8")

    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([
      expect.objectContaining({ name: "aliased", source: "agent-workflow" }),
      expect.objectContaining({ agentIdentity: "block-comment", name: "billing", source: "agent-workflow" }),
      expect.objectContaining({ agentIdentity: "trailing-comment", name: "commented-name", source: "agent-workflow" }),
      expect.objectContaining({ agentIdentity: "named", name: "custom-name", source: "agent-workflow" }),
      expect.objectContaining({ name: "dynamic", source: "agent-workflow" }),
      expect.objectContaining({ name: "external", source: "agent-workflow" }),
      expect.objectContaining({ name: "external-wrapper", source: "agent-workflow" }),
      expect.objectContaining({ name: "imported", source: "agent-workflow" }),
      expect.objectContaining({ name: "imported-comment", source: "agent-workflow" }),
      expect.objectContaining({ name: "index-folder", source: "agent-workflow" }),
      expect.objectContaining({ name: "js-wrapper", source: "agent-workflow" }),
      expect.objectContaining({ name: "mentioned", source: "agent-workflow" }),
      expect.objectContaining({ agentIdentity: "shorthand-named", name: "shorthand-custom", source: "agent-workflow" }),
      expect.objectContaining({ agentIdentity: "named-worker", name: "suffix-custom", source: "agent-workflow" }),
      expect.objectContaining({ name: "support", source: "agent-workflow" }),
      expect.objectContaining({ name: "team", source: "agent-workflow" }),
      expect.objectContaining({ name: "team/review", source: "agent-workflow" }),
      expect.objectContaining({ name: "typed-custom", source: "agent-workflow" }),
      expect.objectContaining({ name: "typed-variable", source: "agent-workflow" }),
      expect.objectContaining({ name: "workspace/foo", source: "agent-workflow" }),
      expect.objectContaining({ name: "wrapped", source: "agent-workflow" }),
      expect.objectContaining({ agentIdentity: "wrapped-index", name: "wrapped-custom", source: "agent-workflow" }),
    ])
  })

  it("keeps an Agent with the external Driver out of Workflow discovery", async () => {
    const rootDir = await tempRoot("vitehub-agent-workflow-external-", tmpdir())
    await mkdir(join(rootDir, "server", "agents"), { recursive: true })
    await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
    await writeFile(join(rootDir, "server", "agents", "coding-agent.ts"), "export default defineAgent({\n  description: 'Codex or Claude Code.',\n  driver: 'external',\n  workspace: 'meetups',\n})\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "quoted.ts"), "export default defineAgent({ \"driver\": \"external\" })\n", "utf8")
    await writeFile(join(rootDir, "server", "agents", "nested.ts"), "export default defineAgent({ driver: { run }, metadata: { driver: 'external' } })\n", "utf8")
    await writeFile(join(rootDir, "server", "workflows", "coding-agent.ts"), "export default defineWorkflow({ run: async () => 'built' })\n", "utf8")

    const discovered = discoverWorkflowDefinitions({ rootDir })
    expect(discovered.filter(definition => definition.source === "agent-workflow").map(definition => definition.name)).toEqual(["nested"])
    expect(discovered).toContainEqual(expect.objectContaining({ name: "coding-agent", handler: join(rootDir, "server", "workflows", "coding-agent.ts") }))
  })

  it("honors quoted Agent runtime properties", async () => {
    const rootDir = await tempRoot("vitehub-agent-workflow-quoted-runtime-", tmpdir())
    await mkdir(join(rootDir, "server", "agents"), { recursive: true })
    await writeFile(join(rootDir, "server", "agents", "inline.ts"), `export default defineAgent({ "runtime": false, driver: { run } })\n`, "utf8")
    await writeFile(join(rootDir, "server", "agents", "named.ts"), `export default defineAgent({ 'runtime': agentWorkflow('quoted-name'), driver: { run } })\n`, "utf8")
    await writeFile(join(rootDir, "server", "agents", "described.ts"), `export default defineAgent({ description: 'use runtime: false', runtime: false, driver: { run } })\n`, "utf8")

    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([
      expect.objectContaining({ name: "quoted-name", source: "agent-workflow" }),
    ])
  })

  it("honors runtime opt-outs after regexp literals", async () => {
    const rootDir = await tempRoot("vitehub-agent-workflow-regexp-runtime-", tmpdir())
    await mkdir(join(rootDir, "server", "agents"), { recursive: true })
    await writeFile(join(rootDir, "server", "agents", "inline.ts"), "export default defineAgent({ pattern: /[{}]/, runtime: false, driver: { run } })\n", "utf8")

    expect(discoverWorkflowDefinitions({ rootDir })).toEqual([])
  })

  it("extracts Agent runtime across comments, strings, templates, nested braces, and Unicode whitespace", async () => {
    const rootDir = await tempRoot("vitehub-agent-workflow-runtime-edges-", tmpdir())
    await mkdir(join(rootDir, "server", "agents"), { recursive: true })
    await Promise.all([
      writeFile(join(rootDir, "server", "agents", "unicode-driver.ts"), "export default defineAgent({\u00A0\u2003\uFEFFdriver: 'external' })\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "unicode-quoted-runtime.ts"), "export default defineAgent({ a: 1,\u00A0\u2028\u3000\"runtime\": agentWorkflow('unicode-quoted') })\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "unicode-shorthand.ts"), "const runtime = agentWorkflow('unicode-shorthand')\nexport default defineAgent({\uFEFF\u2000runtime\u2009})\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "backtick-external.ts"), "export default defineAgent({ a: 1, /* note */ \"driver\": `external` })\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "template-decoys.ts"), "export default defineAgent({\n  instructions: `\n    runtime: false,\n    \"runtime\": false,\n    driver: 'external',\n  `,\n  runtime: agentWorkflow('template-real'),\n})\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "nested-and-comments.ts"), "export default defineAgent({\n  nested: { a: { b: 1 }, runtime: false, driver: 'external' },\n  /* runtime: false */\n  // driver: 'external',\n  runtime: agentWorkflow('nested-real'),\n})\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "argument.ts"), "export default defineAgent({ instructions: choose(a, `driver: 'external',`), runtime: agentWorkflow('argument-real') })\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "multiline.ts"), "const runtime = agentWorkflow /* a\nb */ ('multiline-real')\nexport default defineAgent({ runtime })\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "quoted-comment.ts"), "export default defineAgent({ /* \"runtime\": false, */ runtime: agentWorkflow('quoted-real') })\n", "utf8"),
      writeFile(join(rootDir, "server", "agents", "many-comments.ts"), `export default defineAgent({ runtime: ${"/* note */".repeat(100)}false })\n`, "utf8"),
      writeFile(join(rootDir, "server", "agents", "shorthand-closing.ts"), "const runtime = false\nexport default defineAgent({ a: 1, runtime })\n", "utf8"),
    ])

    expect(discoverWorkflowDefinitions({ rootDir }).map(definition => definition.name)).toEqual([
      "argument-real",
      "multiline-real",
      "nested-real",
      "quoted-real",
      "template-real",
      "unicode-quoted",
      "unicode-shorthand",
    ])
  })

  it("scans large Agent definitions in linear time", async () => {
    const rootDir = await tempRoot("vitehub-agent-workflow-large-linear-", tmpdir())
    await mkdir(join(rootDir, "server", "agents"), { recursive: true })
    const largePrompt = "Follow every rule carefully and explain your reasoning step by step.\n".repeat(1500)
    await writeFile(
      join(rootDir, "server", "agents", "large-named.ts"),
      `export default defineAgent({\n  instructions: \`${largePrompt}\`,\n  runtime: agentWorkflow("large-linear"),\n})\n`,
      "utf8",
    )
    await writeFile(
      join(rootDir, "server", "agents", "large-external.ts"),
      `export default defineAgent({\n  instructions: \`${largePrompt}\`,\n  driver: "external",\n})\n`,
      "utf8",
    )

    expect(discoverWorkflowDefinitions({ rootDir }).map(definition => definition.name)).toEqual(["large-linear"])
    const startedAt = performance.now()
    for (let index = 0; index < 10; index++) {
      expect(discoverWorkflowDefinitions({ rootDir }).map(definition => definition.name)).toEqual(["large-linear"])
    }
    expect(performance.now() - startedAt).toBeLessThan(1500)
  })

  it("keeps root workflow files when the workflows directory has folder markers", async () => {
    const rootDir = await tempRoot("vitehub-workflow-root-flat-", tmpdir())
    await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
    await writeFile(join(rootDir, "server", "workflows", "index.ts"), "export default null\n", "utf8")
    await writeFile(join(rootDir, "server", "workflows", "welcome.ts"), "export default null\n", "utf8")

    expect(discoverWorkflowDefinitions({ mode: "server-workflows", scanDirs: [join(rootDir, "server")] })).toContainEqual(
      expect.objectContaining({ name: "welcome", source: "server-workflows" }),
    )
  })
})
