import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createOperationRegistry, operationResultOf } from "@vite-hub/internal/operations"
import { afterEach, describe, expect, it } from "vitest"

import { collectEnvironmentReport } from "../src/collect.ts"
import { writeEnvironmentReport } from "../src/files.ts"
import { bundleOperations } from "../src/operations.ts"
import { hubBundle } from "../src/vite.ts"

import type { OperationApp } from "@vite-hub/internal/operations"
import type { OutputChunkLike } from "../src/collect.ts"

const registry = createOperationRegistry([{ operations: bundleOperations }])
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "vitehub-bundle-operations-"))
  roots.push(root)
  return root
}

function chunk(fileName: string, modules: Record<string, number>, entry?: string): OutputChunkLike {
  return {
    type: "chunk", fileName, code: "x".repeat(Object.values(modules).reduce((sum, bytes) => sum + bytes, 0)), isEntry: Boolean(entry), facadeModuleId: entry ?? null, imports: [],
    modules: Object.fromEntries(Object.entries(modules).map(([id, renderedLength]) => [id, { renderedLength }])),
  }
}

function build(root: string): void {
  const entry = join(root, "server/index.ts")
  const libsql = join(root, "node_modules/@libsql/client/web.js")
  writeEnvironmentReport(root, collectEnvironmentReport({ "index.mjs": chunk("index.mjs", { [entry]: 100, [libsql]: 400 }, entry) }, {
    build: "2026-11-17T10:00:00.000Z-test", environment: "nitro", side: "server", root, outDir: join(root, ".output/server"),
    getModuleInfo: id => ({ importedIds: id === entry ? [libsql] : [], dynamicallyImportedIds: [], isEntry: id === entry }),
  }))
}

function context(projectRoot?: string): OperationApp {
  return { access: { mode: "local", sections: "all" }, development: projectRoot !== undefined, ...(projectRoot ? { projectRoot } : {}), user: null }
}

describe("bundle operations", () => {
  it("are the read-only MCP tools bundle_report and bundle_why", () => {
    expect(registry.operations.map(operation => [operation.name, operation.kind, operation.section])).toEqual([
      ["bundle.report", "read", "bundle"],
      ["bundle.why", "read", "bundle"],
    ])
  })

  it("read the report in .vitehub/bundle/ of the dev server's project and explain one module", async () => {
    const root = project()
    build(root)
    expect(await registry.call("bundle.report", {}, { app: context(root), caller: "http" }).then(operationResultOf)).toMatchObject({
      ok: true,
      value: { build: "2026-11-17T10:00:00.000Z-test", server: { bytes: 500, startup: { bytes: 500 }, groups: [{ name: "@libsql/client", bytes: 400, startupBytes: 400 }, { name: "server", bytes: 100 }] } },
    })
    expect(await registry.call("bundle.why", { target: " @libsql/client " }, { app: context(root), caller: "http" }).then(operationResultOf)).toEqual({
      ok: true,
      value: {
        target: "@libsql/client",
        explanations: [{
          bytes: 400,
          chain: [{ environment: "nitro", id: "server/index.ts" }, { environment: "nitro", id: "node_modules/@libsql/client/web.js" }],
          group: "@libsql/client",
          side: "server",
          startup: true,
          target: "node_modules/@libsql/client/web.js",
        }],
      },
    })
    expect(await registry.call("bundle.why", { target: "zod" }, { app: context(root), caller: "http" }).then(operationResultOf)).toEqual({ ok: true, value: { target: "zod", explanations: [] } })
  })

  it("say how to write a report when the project has none", async () => {
    const root = project()
    for (const name of ["bundle.report", "bundle.why"]) {
      expect(await registry.call(name, name === "bundle.why" ? { target: "zod" } : {}, { app: context(root), caller: "mcp" }).then(operationResultOf)).toMatchObject({
        ok: false, code: "BUNDLE_REPORT_MISSING", status: 404, fix: expect.stringContaining("bundle: true"),
      })
    }
  })

  it("refuse on a server that is not a dev server, even when the files exist", async () => {
    const root = project()
    build(root)
    expect(await registry.call("bundle.report", {}, { app: context(), caller: "http" }).then(operationResultOf)).toMatchObject({ ok: false, code: "BUNDLE_DEV_SERVER_REQUIRED", status: 409, fix: expect.stringContaining("vitehub bundle") })
    expect(await registry.call("bundle.report", {}, { app: { ...context(root), development: false }, caller: "http" }).then(operationResultOf)).toMatchObject({ ok: false, code: "BUNDLE_DEV_SERVER_REQUIRED" })
  })

  it("reject an empty target", async () => {
    expect(await registry.call("bundle.why", { target: " " }, { app: context(project()), caller: "http" }).then(operationResultOf)).toMatchObject({ ok: false, status: 400 })
  })
})

describe("bundle plugin", () => {
  it("contributes the operations", async () => {
    const [entry] = hubBundle().vitehub.operations
    expect(entry).toMatchObject({ export: "bundleOperations", module: expect.stringMatching(/packages\/bundle\/(src|dist)\/operations\.(ts|js)$/) })
    expect(await entry!.load!()).toBe(bundleOperations)
  })
})
