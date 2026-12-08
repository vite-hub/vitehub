/**
 * Reads local and relative-import constants for Queue build options without running app code.
 * Object spreads preserve member order. Ambiguous source files and circular references are not readable.
 */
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

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile()
}

function resolveRelativeFile(from: string, specifier: string): string | undefined {
  if (!/^\.\.?\//.test(specifier)) return undefined
  const base = resolve(dirname(from), specifier)
  if (isFile(base)) return base
  const stem = base.replace(/\.(?:c|m)?js$/, "")
  const direct = new Set([...sourceExtensions.map(extension => `${stem}${extension}`), ...sourceExtensions.map(extension => `${base}${extension}`)].filter(isFile))
  const matches = direct.size > 0 ? direct : new Set(sourceExtensions.map(extension => resolve(base, `index${extension}`)).filter(isFile))
  return matches.size === 1 ? [...matches][0] : undefined
}

const mutatingObjectCalls = new Set(["assign", "defineProperty", "defineProperties", "setPrototypeOf"])

function rootName(scanner: Scanner, expression: Expression): string | undefined {
  let node = scanner.unwrapExpression(expression)
  while (node.type === "MemberExpression") node = scanner.unwrapExpression(node.object)
  return node.type === "Identifier" ? node.name : undefined
}

function isMutated(scanner: Scanner, module: ScannedModule, name: string): boolean {
  const aliases = new Map<string, Set<string>>()
  const writes = new Set<string>()
  scanner.walk(module.program, (node) => {
    let target: string | undefined
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.init) {
      const init = scanner.unwrapExpression(node.init)
      if (init.type !== "Identifier") return
      const names = aliases.get(init.name) ?? new Set<string>()
      names.add(node.id.name)
      aliases.set(init.name, names)
    }
    else if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression") target = rootName(scanner, node.left)
    else if (node.type === "UpdateExpression" && node.argument.type === "MemberExpression") target = rootName(scanner, node.argument)
    else if (node.type === "UnaryExpression" && node.operator === "delete") target = rootName(scanner, node.argument)
    else if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && node.callee.object.type === "Identifier" && node.callee.object.name === "Object" && node.callee.property.type === "Identifier" && mutatingObjectCalls.has(node.callee.property.name)) {
      const argument = scanner.argumentExpression(node.arguments[0])
      if (argument) target = rootName(scanner, argument)
    }
    if (target !== undefined) writes.add(target)
  })
  const names = new Set([name])
  for (const alias of names) {
    if (writes.has(alias)) return true
    for (const next of aliases.get(alias) ?? []) names.add(next)
  }
  return false
}

function rejectMutatedObject(scanner: Scanner, module: ScannedModule, name: string, value: Located | undefined): Located | undefined {
  if ((value?.node.type === "ObjectExpression" || value?.node.type === "ArrayExpression") && isMutated(scanner, module, name)) return undefined
  return value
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
  const key = `binding\0${module.file}\0${name}`
  if (seen.has(key)) return undefined
  const path = new Set(seen).add(key)
  const init = declaredInit(module, name)
  if (init) return rejectMutatedObject(scanner, module, name, resolveExpression(scanner, { module, node: init }, path))
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration" || typeof statement.source.value !== "string" || !statement.source.value.startsWith(".")) continue
    for (const specifier of statement.specifiers) {
      if (specifier.local.name !== name) continue
      const imported = specifier.type === "ImportDefaultSpecifier" ? "default" : specifier.type === "ImportSpecifier" ? (specifier.imported.type === "Identifier" ? specifier.imported.name : String(specifier.imported.value)) : undefined
      return imported === undefined ? undefined : rejectMutatedObject(scanner, module, name, resolveExport(scanner, module.file, statement.source.value, imported, path))
    }
  }
}

function resolveExport(scanner: Scanner, from: string, specifier: string, exported: string, seen: Set<string>): Located | undefined {
  const file = resolveRelativeFile(from, specifier)
  if (!file) return undefined
  const key = `export\0${file}\0${exported}`
  if (seen.has(key)) return undefined
  const path = new Set(seen).add(key)
  const module = scanner.scanModule(readFileSync(file, "utf8"), file)
  for (const statement of module.program.body) {
    if (exported === "default" && statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration
      if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration" || declaration.type === "TSInterfaceDeclaration") return undefined
      return resolveExpression(scanner, { module, node: declaration }, path)
    }
    if (statement.type !== "ExportNamedDeclaration") continue
    for (const specifierNode of statement.specifiers) {
      const name = specifierNode.exported.type === "Identifier" ? specifierNode.exported.name : String(specifierNode.exported.value)
      if (name !== exported) continue
      const local = specifierNode.local.type === "Identifier" ? specifierNode.local.name : String(specifierNode.local.value)
      if (typeof statement.source?.value === "string") return resolveExport(scanner, file, statement.source.value, local, path)
      return resolveBinding(scanner, module, local, path)
    }
  }
  return resolveBinding(scanner, module, exported, path)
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
export function locatedProperties(scanner: Scanner, object: Located<ObjectExpression>, active = new Set<string>()): LocatedProperty[] | undefined {
  const key = `${object.module.file}\0${object.node.start}`
  if (active.has(key)) return undefined
  const path = new Set(active).add(key)
  const properties: LocatedProperty[] = []
  for (const property of scanner.objectProperties(object.node)) {
    if (property.node.type === "SpreadElement") {
      const spread = resolveExpression(scanner, { module: object.module, node: property.node.argument })
      if (spread?.node.type !== "ObjectExpression") return undefined
      const inner = locatedProperties(scanner, { module: spread.module, node: spread.node }, path)
      if (!inner) return undefined
      properties.push(...inner)
      continue
    }
    if (property.key === undefined || property.computed) return undefined
    properties.push({ key: property.key, node: property.node, value: property.value && { module: object.module, node: property.value } })
  }
  return properties
}
