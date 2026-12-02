import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { contributeAgentPageRealtime } from "@vite-hub/agent/vite"
import ts from "typescript"
import { expect, it, onTestFinished } from "vitest"

it("types the Agent page Realtime Definition for a project that checks JavaScript imports", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-pages-"))
  onTestFinished(() => rm(directory, { force: true, recursive: true }))
  const { definitions } = await contributeAgentPageRealtime({ directory })
  const realtimeTypes = resolve(import.meta.dirname, "../../realtime/dist/index.js")
  const check = join(directory, "check.ts")
  await writeFile(check, [
    `import type { RealtimeDefinition } from ${JSON.stringify(realtimeTypes)}`,
    `import definition from ${JSON.stringify(`./${definitions[0]?.name}.mjs`)}`,
    "export const checked: RealtimeDefinition = definition",
    "",
  ].join("\n"))
  const options: ts.CompilerOptions = {
    allowJs: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    types: [],
  }
  const host = ts.createCompilerHost(options)
  const program = ts.createProgram([check], options, host)
  expect(ts.formatDiagnostics(program.getSemanticDiagnostics(program.getSourceFile(check)), host)).toBe("")
}, 30_000)
