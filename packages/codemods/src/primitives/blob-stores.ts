import traverse from "@babel/traverse"
import type { NodePath } from "@babel/traverse"
import { detectStyle, end, line, parseProgram, quoteString, start } from "@vite-hub/internal/ast"
import type { Node } from "@vite-hub/internal/ast"
import { durationText, renames } from "@vite-hub/internal/renames"
import type { NumberDuration, RenamedOption } from "@vite-hub/internal/renames"
import MagicString from "magic-string"

import { findOption, importedFunction, propertyKey } from "./syntax.ts"
import type { Planned } from "./syntax.ts"

function wildcardRows(): { renamed: RenamedOption[], durations: NumberDuration[] } {
  return {
    renamed: renames.filter((row): row is RenamedOption => row.kind === "renamed-option" && row.module === "blob/vite" && row.from.includes("*")),
    durations: renames.filter((row): row is NumberDuration => row.kind === "number-duration" && row.module === "blob/vite" && row.option?.includes("*") === true),
  }
}

function propertiesAt(node: Node | undefined, path: string): Node[] {
  const [head = "", ...rest] = path.split(".")
  if (node?.type !== "ObjectExpression") return []
  const matches = node.properties.filter(entry => entry.type === "ObjectProperty" && (head === "*" || propertyKey(entry) === head))
  if (!rest.length) return matches
  return matches.flatMap(entry => entry.type === "ObjectProperty" ? propertiesAt(entry.value, rest.join(".")) : [])
}

function blobOptionObjects(path: NodePath, node: Node): Node[] {
  if (node.type !== "CallExpression") return []
  const argument = node.arguments[0]
  if (importedFunction(path, node.callee, "blob/vite", "hubBlob")) return argument ? [argument] : []
  if (importedFunction(path, node.callee, "", "vitehub")) {
    const blob = findOption(argument, "blob")
    return blob?.type === "ObjectProperty" ? [blob.value] : []
  }
  if (node.callee.type === "Identifier" && node.callee.name === "defineNuxtConfig" && !path.scope.getBinding("defineNuxtConfig")) {
    const blob = findOption(argument, "vitehub.blob")
    return blob?.type === "ObjectProperty" ? [blob.value] : []
  }
  return []
}

export function planBlobStores(file: string, code: string): Planned | undefined {
  if (!code.includes("downloadTimeout")) return undefined
  const program = parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const style = detectStyle(code, program)
  const output = new MagicString(code)
  const followUps: Planned["followUps"] = []
  const rows = wildcardRows()
  let changed = false

  function plan(path: NodePath, node: Node) {
    for (const options of blobOptionObjects(path, node)) {
      for (const row of rows.renamed) {
        for (const property of propertiesAt(options, row.from)) {
          if (property.type !== "ObjectProperty" || property.shorthand || property.computed) continue
          const { value } = property
          if (value.type === "NumericLiteral" || value.type === "StringLiteral") {
            output.overwrite(start(property.key), end(property.key), row.to.split(".").at(-1) ?? row.to)
            changed = true
          }
          else followUps.push({ line: line(property), message: `\`${row.from}\` is now \`${row.to}\`, and a duration is a string such as \`"30s"\`. This value is not a literal, so change the name and the unit (it was milliseconds) by hand.` })
        }
      }
      for (const row of rows.durations) {
        const paths = [row.option ?? "", ...rows.renamed.filter(entry => entry.to === row.option).map(entry => entry.from)]
        for (const property of paths.flatMap(option => propertiesAt(options, option))) {
          if (property.type !== "ObjectProperty" || property.value.type !== "NumericLiteral") continue
          output.overwrite(start(property.value), end(property.value), quoteString(durationText(property.value.value, row.unit), style))
          changed = true
        }
      }
    }
  }

  traverse(program, {
    CallExpression(path) {
      plan(path, path.node)
    },
  })
  return changed || followUps.length ? { after: changed ? output.toString() : undefined, followUps } : undefined
}
