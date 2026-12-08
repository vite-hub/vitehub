import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import ts from "typescript"
import { expect, it } from "vitest"

import { writeRealtimeTypes } from "../src/registry-types.ts"

it("types rooms from TypeScript Definitions and keeps JavaScript Definitions untyped", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-types-"))
  try {
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    const tabs = join(root, "tabs.ts")
    await writeFile(tabs, [
      'import type { StandardSchemaV1 } from "@standard-schema/spec"',
      'import { defineRealtime } from "@vite-hub/realtime"',
      'declare const notice: StandardSchemaV1<{ path: string }>',
      'export default defineRealtime({ access: "public", document: false, schema: { notice } })',
    ].join("\n"))
    const live = join(root, "live.mjs")
    await writeFile(live, 'export default { access: "public", document: false }\n')
    await writeRealtimeTypes(root, [{ handler: tabs, name: "tabs", source: "server-realtime" }, { handler: live, name: "live", source: "contributed" }], "@vite-hub/realtime")
    const consumer = join(root, "consumer.ts")
    await writeFile(consumer, [
      'import { useRealtime } from "@vite-hub/realtime/server"',
      'await useRealtime("tabs").room("a").notify({ path: "/a" })',
      '// @ts-expect-error The notice schema needs `path`.',
      'await useRealtime("tabs").room("a").notify({ title: "a" })',
      'await useRealtime("live").room("a").notify(42)',
    ].join("\n"))
    const program = ts.createProgram([consumer, join(root, ".vitehub/realtime.d.ts")], {
      allowImportingTsExtensions: true,
      module: ts.ModuleKind.NodeNext,
      noEmit: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
      types: [],
      paths: {
        "@vite-hub/realtime": [resolve(import.meta.dirname, "../src/index.ts")],
        "@vite-hub/realtime/server": [resolve(import.meta.dirname, "../src/server.ts")],
      },
    })
    const diagnostics = ts.getPreEmitDiagnostics(program).filter(diagnostic => diagnostic.file && !diagnostic.file.fileName.includes("/src/") && !diagnostic.file.fileName.includes("node_modules"))
    expect(diagnostics.map(diagnostic => `${diagnostic.file?.fileName}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`)).toEqual([])
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}, 60_000)
