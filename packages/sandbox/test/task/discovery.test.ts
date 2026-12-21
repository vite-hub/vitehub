import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { createRuntimeRegistryContents } from "@vite-hub/internal/definition-catalog"
import { discoverSandboxTaskDefinitions, discoverServerSandboxTaskDefinitions } from "../../src/task/discovery.ts"
import { inspectSandboxTaskDefinitions } from "../../src/task/inspect.ts"
import { resolveSandboxTaskProject } from "../../src/task/project.ts"
import { writeFiles } from "../support/fs.ts"
import { tempRoot } from "../support/temp-root.ts"

describe("inspectSandboxTaskDefinitions", () => {
  it("shows the run timeout of each Sandbox Task, and the default when none is set", async () => {
    const rootDir = await tempRoot("vitehub-sandbox-task-inspect-timeout-")
    await writeFiles(rootDir, {
      "server/sandbox-tasks/optimizer/package.json": { private: true, vitehub: { sandboxTask: { timeout: "30s" } } },
      "server/sandbox-tasks/optimizer/index.ts": "export default () => null\n",
      "server/sandbox-tasks/plain/package.json": { private: true },
      "server/sandbox-tasks/plain/index.ts": "export default () => null\n",
      "src/resize.sandbox-task.ts": "import { defineSandboxTask } from 'vite-hub/sandbox/task'\nexport default defineSandboxTask({ timeout: '1500ms', run: () => null })\n",
    })

    const summaries = await inspectSandboxTaskDefinitions({ projectRoot: rootDir, rootDir })

    expect(summaries.map(summary => [summary.name, summary.fields.find(field => field.label === "Timeout")?.value])).toEqual([
      ["optimizer", "30 s"],
      ["plain", "300 s (default)"],
      ["resize", "1500 ms"],
    ])
  })
})

describe("discoverServerSandboxTaskDefinitions", () => {
  it("discovers sandbox names for Vite suffix and server entrypoints", async () => {
    const rootDir = await tempRoot("vitehub-sandbox-task-vite-discovery-")
    await writeFiles(rootDir, {
      "src/release-notes.sandbox-task.ts": "export default null\n",
      "src/content/summary.sandbox-task.ts": "export default null\n",
      "server/sandbox-tasks/billing/package.json": { private: true },
      "server/sandbox-tasks/billing/index.ts": "export default null\n",
    })

    expect(discoverSandboxTaskDefinitions({ rootDir }).map(definition => ({
      name: definition.name,
      kind: definition.kind,
      source: definition.source,
    }))).toEqual([
      { kind: "package-entry", name: "billing", source: "server-sandbox-tasks" },
      { kind: "definition", name: "content/summary", source: "vite-suffix" },
      { kind: "definition", name: "release-notes", source: "vite-suffix" },
    ])
  })

  it("does not discover free-form files inside server/sandbox-tasks", async () => {
    const rootDir = await tempRoot("vitehub-sandbox-task-vite-server-suffix-")
    await writeFiles(rootDir, {
      "server/sandbox-tasks/release-notes.sandbox-task.ts": "export default null\n",
      "src/server/sandbox-tasks/ignored.sandbox-task.ts": "export default null\n",
    })

    expect(discoverSandboxTaskDefinitions({ rootDir })).toEqual([])
  })

  it("discovers package entrypoints without registering package helpers", async () => {
    const scanDir = await tempRoot("vitehub-sandbox-task-server-discovery-")
    await writeFiles(scanDir, {
      "sandbox-tasks/content/package.json": { private: true },
      "sandbox-tasks/content/index.ts": "export default null\n",
      "sandbox-tasks/content/summary.ts": "export const summary = true\n",
      "sandbox-tasks/billing/package.json": { private: true },
      "sandbox-tasks/billing/index.ts": "export default null\n",
      "sandbox-tasks/ignored.ts": "export default null\n",
    })

    expect(discoverServerSandboxTaskDefinitions([scanDir]).map(definition => definition.name)).toEqual([
      "billing",
      "content",
    ])
  })

  it("treats workspace roots and nested packages as project internals", async () => {
    const scanDir = await tempRoot("vitehub-sandbox-task-server-workspace-")
    await writeFiles(scanDir, {
      "sandbox-tasks/package.json": { packageManager: "pnpm@10", private: true },
      "sandbox-tasks/pnpm-workspace.yaml": "packages:\n  - image\n  - image/packages/*\n",
      "sandbox-tasks/pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "sandbox-tasks/image/package.json": { dependencies: { "@fixture/helper": "workspace:*" }, private: true },
      "sandbox-tasks/image/index.ts": "export default { ok: true }\n",
      "sandbox-tasks/image/packages/helper/package.json": { name: "@fixture/helper", private: true },
      "sandbox-tasks/image/packages/helper/index.ts": "export const helper = true\n",
    })

    const definitions = discoverServerSandboxTaskDefinitions([scanDir])
    expect(definitions.map(definition => definition.name)).toEqual(["image"])

    const project = await resolveSandboxTaskProject(definitions[0]!.handler, scanDir)
    expect(project.install).toMatchObject({ command: "pnpm", cwd: "." })
    expect(project.packagePath).toBe("image")
    expect(project.files).toHaveProperty("image/packages/helper/package.json")
    expect(project.files).toHaveProperty("image/packages/helper/index.ts")
  })

  it("rejects manifest-declared packages without one ESM entrypoint", async () => {
    const scanDir = await tempRoot("vitehub-sandbox-task-server-shape-")
    await writeFiles(scanDir, {
      "sandbox-tasks/content/package.json": { private: true },
    })

    expect(() => discoverServerSandboxTaskDefinitions([scanDir])).toThrow("requires one ESM entrypoint")

    await writeFiles(scanDir, {
      "sandbox-tasks/content/index.ts": "export default null\n",
      "sandbox-tasks/content/index.mjs": "export default null\n",
    })

    expect(() => discoverServerSandboxTaskDefinitions([scanDir])).toThrow("has multiple entrypoints")
  })

  it("uses a nested package folder for the Definition name and project root", async () => {
    const rootDir = await tempRoot("vitehub-sandbox-task-package-discovery-")
    await writeFiles(rootDir, {
      "package.json": { packageManager: "yarn@1.22.22", private: true },
      "server/sandbox-tasks/tools/image-optimizer/package.json": { packageManager: "npm@11", private: true },
      "server/sandbox-tasks/tools/image-optimizer/index.ts": "export default null\n",
    })

    const definitions = discoverSandboxTaskDefinitions({ rootDir })
    expect(definitions).toHaveLength(1)
    expect(definitions[0]?.name).toBe("tools/image-optimizer")

    const project = await resolveSandboxTaskProject(definitions[0]!.handler, rootDir)
    expect(project.packagePath).toBe(".")
    expect(project.install.command).toBe("npm")
  })

  it("rejects duplicate sandbox names across server scan dirs", async () => {
    const firstScanDir = await tempRoot("vitehub-sandbox-task-server-first-")
    const secondScanDir = await tempRoot("vitehub-sandbox-task-server-second-")
    const duplicate = {
      "sandbox-tasks/release-notes/package.json": { private: true },
      "sandbox-tasks/release-notes/index.ts": "export default null\n",
    }
    await writeFiles(firstScanDir, duplicate)
    await writeFiles(secondScanDir, duplicate)

    expect(() => discoverServerSandboxTaskDefinitions([firstScanDir, secondScanDir])).toThrow(/Duplicate Sandbox Task name/)
  })

  it("creates a runtime registry file", async () => {
    const rootDir = await tempRoot("vitehub-sandbox-task-registry-")
    const registryFile = join(rootDir, ".vitehub", "sandbox-task", "registry.mjs")
    const sourceFile = join(rootDir, "definition.mjs")
    await writeFiles(rootDir, { "definition.mjs": "export default null\n" })

    expect(createRuntimeRegistryContents(registryFile, [{
      handler: sourceFile,
      name: "release-notes",
    }])).toContain('["release-notes"]: async () => import(')
  })
})
