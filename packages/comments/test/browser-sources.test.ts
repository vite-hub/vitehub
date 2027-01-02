import { resolve } from "node:path"

import ts from "typescript"
import { expect, it } from "vitest"

it.each(["client", "testing"])("keeps server packages out of the %s source, type imports included", (entry) => {
  const root = resolve(import.meta.dirname, "..")
  const config = ts.readConfigFile(resolve(root, "tsconfig.json"), ts.sys.readFile)
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root)
  const program = ts.createProgram([resolve(root, `src/${entry}.ts`)], { ...options, types: [] })
  const packages = program.getSourceFiles()
    .filter(file => !file.isDeclarationFile)
    .flatMap(file => ts.preProcessFile(file.text).importedFiles.map(({ fileName }) => fileName))
    .filter(specifier => !specifier.startsWith("."))
  const browserPackages = ["nostics", "@vite-hub/internal/browser-environment", "@vite-hub/internal/object"]

  expect(packages).toContain("nostics")
  expect(packages.filter(specifier => !browserPackages.includes(specifier))).toEqual([])
}, 30_000)
