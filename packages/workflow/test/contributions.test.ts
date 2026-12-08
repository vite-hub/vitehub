import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { collectViteHubDefinitionInspectors, collectViteHubResourceSummaries } from "@vite-hub/internal/inspect"
import { afterEach, describe, expect, it } from "vitest"
import { resolveConfig } from "vite"

import { collectWorkflowContributions } from "../src/contributions.ts"
import { discoverWorkflowDefinitions } from "../src/discovery.ts"
import { getCloudflareWorkflowBindingName } from "../src/integrations/cloudflare.ts"
import { inspectWorkflowDefinitions } from "../src/inspect.ts"
import { hubWorkflow } from "../src/vite.ts"

import type { Plugin } from "vite"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createProject() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-contributions-"))
  roots.push(root)
  const app = join(root, "app")
  const packageDir = join(root, "fixture-package")
  await mkdir(join(app, "server", "workflows"), { recursive: true })
  await mkdir(packageDir, { recursive: true })
  await writeFile(join(app, "server", "workflows", "welcome.ts"), "export default { run: async () => 'welcome' }\n")
  const module = join(packageDir, "tick.mjs")
  await writeFile(module, "export default { run: async () => 'tick' }\n")
  return { app, module }
}

function contributor(entries: readonly unknown[], name = "fixture-package"): Plugin & { vitehub: { workflows: readonly unknown[] } } {
  return { name, vitehub: { workflows: entries } }
}

describe("collectWorkflowContributions", () => {
  it("reads arrays and factories, and keeps the plugin name and reason", async () => {
    const { app, module } = await createProject()
    const contributions = await collectWorkflowContributions([
      contributor([{ definition: { module: pathToFileURL(module).href }, name: "fixture/tick", reason: "Runs fixture timers." }]),
      { name: "factory-package", vitehub: { workflows: ({ root }: { root: string }) => root === app ? [{ definition: { module }, name: "fixture/tock" }] : [] } },
    ], { projectRoot: app, root: app })

    expect(contributions).toEqual([
      { definition: { export: "default", module }, name: "fixture/tick", plugin: "fixture-package", reason: "Runs fixture timers." },
      { definition: { export: "default", module }, name: "fixture/tock", plugin: "factory-package" },
    ])
  })

  it.each([
    [{ definition: { module: "./tick.mjs" }, name: "tick" }, "is relative"],
    [{ definition: { module: "fixture-package/tick" }, name: "tick" }, "must be an absolute file path"],
    [{ definition: { export: "tick" }, name: "tick" }, "must be a non-empty string"],
    [{ definition: { module: "/missing/tick.mjs" }, name: "tick" }, "is not a file"],
    [{ definition: { module: "/missing/tick.mjs" }, name: "bad name" }, "`name` must be letters"],
  ])("rejects %j", async (entry, problem) => {
    const { app } = await createProject()
    await expect(collectWorkflowContributions([contributor([entry])], { projectRoot: app, root: app }))
      .rejects.toMatchObject({ code: "WORKFLOW_CONTRIBUTION_INVALID", message: expect.stringContaining(problem) })
  })

  it("rejects a named export", async () => {
    const { app, module } = await createProject()
    await expect(collectWorkflowContributions([contributor([{ definition: { export: "tick", module }, name: "tick" }])], { projectRoot: app, root: app }))
      .rejects.toMatchObject({ code: "WORKFLOW_CONTRIBUTION_INVALID", message: expect.stringContaining("must be the default export") })
  })

  it("fails when two plugins contribute one name", async () => {
    const { app, module } = await createProject()
    await expect(collectWorkflowContributions([
      contributor([{ definition: { module }, name: "tick" }]),
      contributor([{ definition: { module: join(app, "server", "workflows", "welcome.ts") }, name: "tick" }], "other-package"),
    ], { projectRoot: app, root: app })).rejects.toMatchObject({ code: "WORKFLOW_DEFINITION_DUPLICATE", message: expect.stringContaining("other-package") })
  })
})

describe("contributed Workflow Definitions", () => {
  it("join the discovered files", async () => {
    const { app, module } = await createProject()
    const contributions = await collectWorkflowContributions([contributor([{ definition: { module }, name: "fixture/tick", reason: "Runs fixture timers." }])], { projectRoot: app, root: app })

    expect(discoverWorkflowDefinitions({ contributions, rootDir: app })).toEqual([
      { contributor: "fixture-package", handler: module, name: "fixture/tick", reason: "Runs fixture timers.", source: "vite-plugin-contribution" },
      { handler: join(app, "server", "workflows", "welcome.ts"), name: "welcome", source: "server-workflows" },
    ])
    expect(inspectWorkflowDefinitions({ contributions, projectRoot: app, rootDir: app })[0]).toMatchObject({
      fields: [{ label: "Contributed by", value: "fixture-package" }, { label: "Reason", value: "Runs fixture timers." }],
      name: "fixture/tick",
      source: "vite-plugin-contribution",
    })
  })

  it("fail the build when a discovered file has the same name", async () => {
    const { app, module } = await createProject()
    const contributions = await collectWorkflowContributions([contributor([{ definition: { module }, name: "welcome" }])], { projectRoot: app, root: app })

    expect(() => discoverWorkflowDefinitions({ contributions, rootDir: app })).toThrow(expect.objectContaining({
      code: "WORKFLOW_DEFINITION_DUPLICATE",
      message: expect.stringContaining(`${join(app, "server", "workflows", "welcome.ts")}\n  - ${module} from plugin "fixture-package"`),
    }))
  })

  it("show in the plugin's definition and resource inspection", async () => {
    const { app, module } = await createProject()
    const plugin = hubWorkflow({ driver: "cloudflare" })
    await resolveConfig({ configFile: false, logLevel: "silent", plugins: [plugin, contributor([{ definition: { module }, name: "fixture/tick" }])], root: app }, "build")

    const [inspector] = await collectViteHubDefinitionInspectors([plugin])
    expect((await inspector!.list()).map(summary => summary.name)).toEqual(["fixture/tick", "welcome"])
    expect((await collectViteHubResourceSummaries([plugin])).map(resource => resource.binding))
      .toEqual([getCloudflareWorkflowBindingName("fixture/tick"), getCloudflareWorkflowBindingName("welcome")])
  })
})
