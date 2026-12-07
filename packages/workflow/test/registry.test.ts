import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { afterEach, describe, expect, it } from "vitest"

import { discoverWorkflowDefinitions } from "../src/discovery.ts"
import { createWorkflowRegistryContents } from "../src/internal/vite-build.ts"
import { executeWorkflow } from "../src/runtime/execute.ts"

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

describe("Workflow registry", () => {
  it("loads a discovered index-only folder as an orchestrator", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-registry-index-"))
    directories.push(root)
    const server = join(root, "server")
    const folder = join(server, "workflows", "approval")
    const registryFile = join(root, "registry.mjs")
    await mkdir(folder, { recursive: true })
    await mkdir(join(root, "node_modules", "@vite-hub"), { recursive: true })
    await symlink(packageRoot, join(root, "node_modules", "@vite-hub", "workflow"), "dir")
    await writeFile(join(folder, "index.ts"), [
      'import { defineWorkflow } from "@vite-hub/workflow"',
      "export default defineWorkflow({ run: async (event, step) => await step.do(\"approve\", () => `approved:${event.payload}`) })",
      "",
    ].join("\n"))
    await writeFile(registryFile, createWorkflowRegistryContents(registryFile, discoverWorkflowDefinitions({ mode: "server-workflows", scanDirs: [server] })))

    const { default: registry } = await import(pathToFileURL(registryFile).href)
    const { default: definition } = await registry.approval()
    await expect(executeWorkflow({ id: "run-1", name: "approval", payload: "ada", provider: "vercel" }, definition)).resolves.toBe("approved:ada")
  })

  it.each(["plain", "agent"] as const)("preserves prototype-like names for %s definitions", async (kind) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-registry-name-"))
    directories.push(root)
    const registryFile = join(root, "registry.mjs")
    const handler = join(root, "definition.mjs")
    await mkdir(join(root, "node_modules", "@vite-hub"), { recursive: true })
    await symlink(packageRoot, join(root, "node_modules", "@vite-hub", "workflow"), "dir")
    await symlink(resolve(packageRoot, "../agent"), join(root, "node_modules", "@vite-hub", "agent"), "dir")
    await writeFile(handler, "export default { run: async () => 'ok' }\n", "utf8")
    await writeFile(registryFile, createWorkflowRegistryContents(registryFile, [{
      handler,
      name: "__proto__",
      source: kind === "agent" ? "agent-workflow" : "server-workflows",
    }], {
      agent: {
        index: resolve(packageRoot, "../agent/dist/index.js"),
        runtimeWorkflow: resolve(packageRoot, "../agent/dist/runtime/workflow.js"),
        serverInternal: resolve(packageRoot, "../agent/dist/server/internal.js"),
      },
    }), "utf8")

    const generated = await import(pathToFileURL(registryFile).href)
    expect(Object.keys(generated.default)).toEqual(["__proto__"])
    expect(Object.hasOwn(generated.default, "__proto__")).toBe(true)
  }, 15_000)

  it("imports the Workspace runtime only for the Shell loader", () => {
    const definitions = [{ handler: "/app/server/workflows/hello.ts", name: "hello", source: "server-workflows" as const }]
    const workspaceRuntime = "vite-hub/workspace/runtime"

    const withoutLoaders = createWorkflowRegistryContents("/app/.vitehub/workflow/registry.mjs", definitions, {
      workspaceDependencies: {},
      workspaceRuntime,
    })
    const withShell = createWorkflowRegistryContents("/app/.vitehub/workflow/registry.mjs", definitions, {
      workspaceDependencies: { shellWorkspace: "vite-hub/shell/workspace" },
      workspaceRuntime,
    })
    const frameworkLoaders: { sandboxTask: string, sandboxTaskRuntimeState: string, shellWorkspace?: string } = {
      sandboxTask: "vite-hub/sandbox/task",
      sandboxTaskRuntimeState: "/sandbox/dist/task/runtime/state.js",
    }
    const withSandboxTask = createWorkflowRegistryContents("/app/.vitehub/workflow/registry.mjs", definitions, {
      workspaceDependencies: frameworkLoaders,
      workspaceRuntime,
    })

    expect(withoutLoaders).not.toContain(workspaceRuntime)
    expect(withoutLoaders).not.toContain("setWorkspaceDependencyRuntimeLoaders")
    expect(withSandboxTask).not.toContain(workspaceRuntime)
    expect(withSandboxTask).not.toContain("sandbox")
    expect(withShell).toContain(`import { setWorkspaceDependencyRuntimeLoaders } from ${JSON.stringify(workspaceRuntime)}`)
    expect(withShell).toContain("  shellWorkspace: () => import(\"vite-hub/shell/workspace\"),")
  })
})
