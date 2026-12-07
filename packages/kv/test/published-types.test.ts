import { readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

import ts from "typescript"
import { expect, it } from "vitest"

it("typechecks published KV declarations without unrelated driver SDKs", () => {
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: false,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    types: ["node"],
  }
  const host = ts.createCompilerHost(options)
  const program = ts.createProgram([
    resolve(import.meta.dirname, "../dist/index.d.ts"),
    resolve(import.meta.dirname, "../dist/vite.d.ts"),
  ], options, host)

  expect(ts.formatDiagnostics(ts.getPreEmitDiagnostics(program), host)).toBe("")
}, 30_000)

it("does not import unstorage types in the published declarations", () => {
  const dist = resolve(import.meta.dirname, "../dist")
  const declarations = readdirSync(dist).filter(name => name.endsWith(".d.ts"))
  expect(declarations.length).toBeGreaterThan(0)
  for (const name of declarations) expect(readFileSync(resolve(dist, name), "utf8"), name).not.toMatch(/from ["']unstorage/)
})
