import { end, isReference, keyName, line, listItemRemoval, quoteString, start, walk } from "@vite-hub/internal/ast"

import type { File, ImportDeclaration, ImportSpecifier } from "@babel/types"
import type { CodeStyle } from "@vite-hub/internal/ast"
import type MagicString from "magic-string"

export type HubCasing = "camelCase" | "snake_case"

const casingMembers: Record<string, string> = {
  pgMaterializedView: "materializedView",
  pgSchema: "schema",
  pgTable: "table",
  pgView: "view",
  sqliteTable: "table",
  sqliteView: "view",
}
const tableCreators = new Set(["pgTableCreator", "sqliteTableCreator"])
const drizzleCoreModules = new Set(["drizzle-orm/pg-core", "drizzle-orm/sqlite-core"])

export function isHubCasing(value: string | undefined): value is HubCasing {
  return value === "snake_case" || value === "camelCase"
}

/**
 * Drizzle 1.0 sets casing per table, so NuxtHub's `hub.db.casing` becomes `snakeCase.table()` and the other
 * `snakeCase` builders, and a `casing` argument on `pgTableCreator()` and `sqliteTableCreator()`. Returns the lines of
 * the references that it cannot rewrite.
 */
export function rewriteTableCasing(code: string, program: File, output: MagicString, casing: HubCasing, style: CodeStyle): number[] {
  const helper = casing === "camelCase" ? "camelCase" : "snakeCase"
  const replacements = new Map<string, string>()
  const creators = new Set<string>()
  const namespaces = new Set<string>()
  const specifierOf = new Map<string, { declaration: ImportDeclaration, specifier: ImportSpecifier }>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !drizzleCoreModules.has(statement.source.value)) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name)
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
      const imported = keyName(specifier.imported)
      const member = imported === undefined ? undefined : casingMembers[imported]
      if (member) {
        replacements.set(specifier.local.name, `${helper}.${member}`)
        specifierOf.set(specifier.local.name, { declaration: statement, specifier })
      }
      if (imported !== undefined && tableCreators.has(imported)) creators.add(specifier.local.name)
    }
  }

  const unhandled: number[] = []
  const keptImports = new Set<string>()
  walk(program, (node, ancestors) => {
    const parent = ancestors.at(-1)
    if (node.type === "CallExpression" && node.arguments.length === 1) {
      const callee = node.callee
      const isCreator = (callee.type === "Identifier" && creators.has(callee.name))
        || (callee.type === "MemberExpression" && callee.object.type === "Identifier" && namespaces.has(callee.object.name) && callee.property.type === "Identifier" && tableCreators.has(callee.property.name))
      if (isCreator) output.appendLeft(end(node.arguments[0]!), `, ${quoteString(casing, style)}`)
      return
    }
    if (node.type === "MemberExpression" && !node.computed && node.object.type === "Identifier" && namespaces.has(node.object.name) && node.property.type === "Identifier") {
      const member = casingMembers[node.property.name]
      if (member) output.overwrite(start(node.property), end(node.property), `${helper}.${member}`)
      return
    }
    if (!isReference(node, parent)) return
    const replacement = replacements.get(node.name)
    if (!replacement) return
    if (parent?.type === "ExportSpecifier") {
      unhandled.push(line(node))
      keptImports.add(node.name)
      return
    }
    const shorthand = parent?.type === "ObjectProperty" && parent.shorthand
    output.overwrite(start(node), end(node), shorthand ? `${node.name}: ${replacement}` : replacement)
  })

  const removed = [...specifierOf].filter(([local]) => !keptImports.has(local))
  for (const declaration of new Set(removed.map(([, { declaration }]) => declaration))) {
    const specifiers = removed.filter(([, entry]) => entry.declaration === declaration).map(([, { specifier }]) => specifier)
    const imported = declaration.specifiers.some(specifier => specifier.type === "ImportSpecifier" && keyName(specifier.imported) === helper && specifier.local.name === helper)
    const [first, ...rest] = specifiers
    if (imported) output.remove(...listItemRemoval(code, first!))
    else output.overwrite(start(first!), end(first!), helper)
    for (const specifier of rest) output.remove(...listItemRemoval(code, specifier))
  }
  return unhandled
}
