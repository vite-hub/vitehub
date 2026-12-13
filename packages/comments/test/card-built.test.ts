import { readFile } from "node:fs/promises"
import { gzipSync } from "node:zlib"
import { parseProgram, walk } from "@vite-hub/internal/ast"
import { expect, it } from "vitest"

import manifest from "../package.json" with { type: "json" }

it("ships the card as one browser module without imports", async () => {
  const code = await readFile(new URL(`../${manifest.exports["./card.js"].default}`, import.meta.url))
  const imports: string[] = []
  walk(parseProgram(code.toString(), { typescript: false }), (node) => {
    if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") {
      if (node.source) imports.push(node.source.value)
    }
    if (node.type === "Import" || node.type === "ImportExpression") imports.push("import()")
  })
  expect(imports).toEqual([])
  console.log(`card.js: ${code.length} bytes raw, ${gzipSync(code).length} bytes gzip`)
})
