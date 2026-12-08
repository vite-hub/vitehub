import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"

import type { Expression, ObjectExpression, ScannedModule, StaticProperty } from "@vite-hub/internal/build/scan-module"

type Scanner = typeof import("@vite-hub/internal/build/scan-module")

/** An expression with the module that it was written in, so identifiers in it resolve in the right file. */
export interface Located<T = Expression> {
  module: ScannedModule
  node: T
}

/** One member of an object literal, after spreads of constants are expanded. */
export interface LocatedProperty {
  key: string
  node: StaticProperty["node"]
  value: Located | undefined
}

const sourceExtensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]

function resolveRelativeFile(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier)
  const stem = base.replace(/\.(?:c|m)?js$/, "")
  const candidates = [base, ...sourceExtensions.map(extension => `${stem}${extension}`), ...sourceExtensions.map(extension => `${base}${extension}`), ...sourceExtensions.map(extension => resolve(base, `index${extension}`))]
  return candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile())
}

function declaredInit(module: ScannedModule, name: string): Expression | undefined {
  for (const statement of module.program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === "Identifier" && declarator.id.name === name && declarator.init) return declarator.init
    }
  }
}

/**
 * Follows a name to the expression that defines it: a top-level `const` of the module, or an export of a module that
 * it imports with a relative path. Returns undefined when the name is not a constant that the build can read without
 * running code, such as a package import, a `let`, or a function parameter.
 */
export function resolveBinding(scanner: Scanner, module: ScannedModule, name: string, seen = new Set<string>()): Located | undefined {
  const key = `${module.file}\0${name}`
  if (seen.has(key)) return undefined
  seen.add(key)
  const init = declaredInit(module, name)
  if (init) return resolveExpression(scanner, { module, node: init }, seen)
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration" || typeof statement.source.value !== "string" || !statement.source.value.startsWith(".")) continue
    for (const specifier of statement.specifiers) {
      if (specifier.local.name !== name) continue
      const imported = specifier.type === "ImportDefaultSpecifier" ? "default" : specifier.type === "ImportSpecifier" ? (specifier.imported.type === "Identifier" ? specifier.imported.name : String(specifier.imported.value)) : undefined
      return imported === undefined ? undefined : resolveExport(scanner, module.file, statement.source.value, imported, seen)
    }
  }
}

function resolveExport(scanner: Scanner, from: string, specifier: string, exported: string, seen: Set<string>): Located | undefined {
  const file = resolveRelativeFile(from, specifier)
  if (!file) return undefined
  const module = scanner.scanModule(readFileSync(file, "utf8"), file)
  for (const statement of module.program.body) {
    if (exported === "default" && statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration
      if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration" || declaration.type === "TSInterfaceDeclaration") return undefined
      return resolveExpression(scanner, { module, node: declaration }, seen)
    }
    if (statement.type !== "ExportNamedDeclaration") continue
    for (const specifierNode of statement.specifiers) {
      const name = specifierNode.exported.type === "Identifier" ? specifierNode.exported.name : String(specifierNode.exported.value)
      if (name !== exported) continue
      const local = specifierNode.local.type === "Identifier" ? specifierNode.local.name : String(specifierNode.local.value)
      if (typeof statement.source?.value === "string") return resolveExport(scanner, file, statement.source.value, local, seen)
      return resolveBinding(scanner, module, local, seen)
    }
  }
  return resolveBinding(scanner, module, exported, seen)
}

/** Follows an identifier to the expression that holds its value. Other expressions stay as they are. */
export function resolveExpression(scanner: Scanner, located: Located, seen = new Set<string>()): Located | undefined {
  const node = scanner.unwrapExpression(located.node)
  if (node.type !== "Identifier" || node.name === "undefined") return { module: located.module, node }
  return resolveBinding(scanner, located.module, node.name, seen)
}

/**
 * The members of an object literal in order, with each spread of a constant object replaced by its members. Returns
 * undefined when a spread is not a constant object or a key is computed, because the last member of a name wins and
 * the build cannot tell which one that is.
 */
export function locatedProperties(scanner: Scanner, object: Located<ObjectExpression>, seen = new Set<string>()): LocatedProperty[] | undefined {
  const properties: LocatedProperty[] = []
  for (const property of scanner.objectProperties(object.node)) {
    if (property.node.type === "SpreadElement") {
      const spread = resolveExpression(scanner, { module: object.module, node: property.node.argument }, seen)
      if (spread?.node.type !== "ObjectExpression") return undefined
      const inner = locatedProperties(scanner, { module: spread.module, node: spread.node }, seen)
      if (!inner) return undefined
      properties.push(...inner)
      continue
    }
    if (property.key === undefined || property.computed) return undefined
    properties.push({ key: property.key, node: property.node, value: property.value && { module: object.module, node: property.value } })
  }
  return properties
}
