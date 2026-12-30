import traverse from "@babel/traverse"
import type { NodePath } from "@babel/traverse"
import { detectStyle, end, line, parseProgram, quoteString, start } from "@vite-hub/internal/ast"
import type { Node } from "@vite-hub/internal/ast"
import { durationText, renames } from "@vite-hub/internal/renames"
import type { NumberDuration, RenamedOption } from "@vite-hub/internal/renames"
import MagicString from "magic-string"

import { findOption, importedFunction, importedNamedFunction, propertyKey } from "./syntax.ts"
import type { File } from "@babel/types"
import type { Planned } from "./syntax.ts"

const cachedWildcardRows: { renamed: RenamedOption[], durations: NumberDuration[] } = {
  renamed: renames.filter((row): row is RenamedOption => row.kind === "renamed-option" && row.module === "blob/vite" && row.from.includes("*")),
  durations: renames.filter((row): row is NumberDuration => row.kind === "number-duration" && row.module === "blob/vite" && row.option?.includes("*") === true),
}

function propertiesAt(node: Node | undefined, path: string): { property: Node, owner: Node }[] {
  const [head = "", ...rest] = path.split(".")
  if (node?.type !== "ObjectExpression") return []
  const matches = node.properties.filter(entry => entry.type === "ObjectProperty" && (head === "*" || propertyKey(entry) === head))
  if (!rest.length) return matches.map(property => ({ property, owner: node }))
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
  const nuxtGlobal = node.callee.type === "Identifier" && node.callee.name === "defineNuxtConfig" && !path.scope.getBinding("defineNuxtConfig")
  if (nuxtGlobal || importedNamedFunction(path, node.callee, ["nuxt/config"], "defineNuxtConfig")) {
    const blob = findOption(argument, "vitehub.blob")
    return blob?.type === "ObjectProperty" ? [blob.value] : []
  }
  return []
}

export function planBlobStores(file: string, code: string, parse?: () => File): Planned | undefined {
  if (!code.includes("downloadTimeout")) return undefined
  const program = parse ? parse() : parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const style = detectStyle(code, program)
  const output = new MagicString(code)
  const followUps: Planned["followUps"] = []
  const rows = cachedWildcardRows
  let changed = false

  function plan(path: NodePath, node: Node) {
    for (const options of blobOptionObjects(path, node)) {
      const conflicts = new Set<Node>()
      for (const row of rows.renamed) {
        const replacement = row.to.split(".").at(-1) ?? row.to
        for (const { property, owner } of propertiesAt(options, row.from)) {
          if (property.type !== "ObjectProperty" || property.shorthand || property.computed) continue
          const existing = findOption(owner, replacement)
          if (existing) {
            conflicts.add(property)
            conflicts.add(existing)
            followUps.push({ line: line(property), message: `This store already has \`${replacement}\`. Reconcile it with \`${propertyKey(property)}\` by hand.` })
            continue
          }
          const { value } = property
          if (value.type === "NumericLiteral" || value.type === "StringLiteral") {
            output.overwrite(start(property.key), end(property.key), replacement)
            changed = true
          }
          else followUps.push({ line: line(property), message: `\`${row.from}\` is now \`${row.to}\`, and a duration is a string such as \`"30s"\`. This value is not a literal, so change the name and the unit (it was milliseconds) by hand.` })
        }
      }
      for (const row of rows.durations) {
        const paths = [row.option ?? "", ...rows.renamed.filter(entry => entry.to === row.option).map(entry => entry.from)]
        for (const { property } of paths.flatMap(option => propertiesAt(options, option))) {
          if (conflicts.has(property) || property.type !== "ObjectProperty" || property.value.type !== "NumericLiteral") continue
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
