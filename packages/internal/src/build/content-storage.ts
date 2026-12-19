/*
 * Reads the exported Content Definition without loading the app or any owner package.
 * CMS generation and package checks use the same storage selection rules.
 */

import { readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

interface AstNode {
  type: string
  [key: string]: unknown
}

export type ContentDefinitionParser = (source: string, options: { lang: "ts" | "tsx" | "js" | "jsx" }) => unknown

export function isNode(value: unknown): value is AstNode {
  return value !== null && typeof value === "object" && "type" in value && typeof value.type === "string"
}

export function unwrap(node: unknown): unknown {
  let current = node
  while (isNode(current) && ["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"].includes(current.type)) {
    current = current.expression
  }
  return current
}

export function propertyName(node: AstNode): string | undefined {
  if (node.type !== "Property" || node.computed === true) return
  const key = node.key
  if (!isNode(key)) return
  if (key.type === "Identifier") return String(key.name)
  if (key.type === "Literal" && typeof key.value === "string") return key.value
}

export function stringValue(node: unknown): string | undefined {
  const value = unwrap(node)
  if (!isNode(value)) return
  if (value.type === "Literal" && typeof value.value === "string") return value.value
  if (value.type === "TemplateLiteral" && Array.isArray(value.expressions) && !value.expressions.length && Array.isArray(value.quasis) && value.quasis.length === 1) {
    const quasi = value.quasis[0]
    const cooked: unknown = isNode(quasi) ? Reflect.get(Object(quasi.value), "cooked") : undefined
    if (typeof cooked === "string") return cooked
  }
}

function findContentOptions(source: string, file: string, parseAst: ContentDefinitionParser, seen: Set<string>, exportName: string): { file: string, options: AstNode } | undefined {
  const key = `${resolve(file)}:${exportName}`
  if (seen.has(key)) return
  seen.add(key)
  const lang = /\.[cm]?tsx$/.test(file) ? "tsx" : /\.[cm]?jsx$/.test(file) ? "jsx" : /\.[cm]?ts$/.test(file) ? "ts" : "js"
  const program = parseAst(source, { lang })
  if (!isNode(program)) return
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement) || statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type" || !isNode(statement.source)) continue
    let targetExport: string | undefined
    for (const specifier of Array.isArray(statement.specifiers) ? statement.specifiers : []) {
      if (!isNode(specifier) || specifier.type !== "ExportSpecifier" || !isNode(specifier.exported) || !isNode(specifier.local)) continue
      const name = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value
      if (name === exportName) targetExport = String(specifier.local.type === "Identifier" ? specifier.local.name : specifier.local.value)
    }
    const specifier = statement.source.value
    if (!targetExport || typeof specifier !== "string" || !specifier.startsWith(".")) continue
    const base = resolve(file, "..", specifier)
    const candidates = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"].map(ext => `${base}${ext}`), ...["index.ts", "index.tsx", "index.js", "index.jsx", "index.mts", "index.cts", "index.mjs", "index.cjs"].map(name => join(base, name))]
    const target = candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile())
    if (target) {
      const usage = findContentOptions(readFileSync(target, "utf8"), target, parseAst, seen, targetExport)
      if (usage) return usage
    }
  }
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (exportName === "default") break
    if (!isNode(statement) || statement.type !== "ExportAllDeclaration" || statement.exportKind === "type" || !isNode(statement.source)) continue
    const specifier = statement.source.value
    if (typeof specifier !== "string" || !specifier.startsWith(".")) continue
    const base = resolve(file, "..", specifier)
    const candidates = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"].map(ext => `${base}${ext}`), ...["index.ts", "index.tsx", "index.js", "index.jsx", "index.mts", "index.cts", "index.mjs", "index.cjs"].map(name => join(base, name))]
    const target = candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile())
    if (target) {
      const usage = findContentOptions(readFileSync(target, "utf8"), target, parseAst, seen, exportName)
      if (usage) return usage
    }
  }
  if (!source.includes("defineContent")) return

  const defineContentBindings = new Set<string>()
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement) || statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    const from = isNode(statement.source) ? statement.source.value : undefined
    if (from !== "vite-hub/content" && from !== "@vite-hub/content") continue
    for (const specifier of Array.isArray(statement.specifiers) ? statement.specifiers : []) {
      if (!isNode(specifier) || specifier.type !== "ImportSpecifier" || specifier.importKind === "type" || !isNode(specifier.local) || !isNode(specifier.imported)) continue
      const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (imported === "defineContent") defineContentBindings.add(String(specifier.local.name))
    }
  }

  const exportedContentBindings = new Set<string>()
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement)) continue
    if (statement.type === "ExportDefaultDeclaration") {
      const value = unwrap(statement.declaration)
      if (exportName === "default" && isNode(value) && value.type === "Identifier") exportedContentBindings.add(String(value.name))
      continue
    }
    if (statement.type !== "ExportNamedDeclaration" || isNode(statement.source)) continue
    const declaration = statement.declaration
    if (isNode(declaration) && declaration.type === "VariableDeclaration") {
      for (const declarator of Array.isArray(declaration.declarations) ? declaration.declarations : []) {
        if (isNode(declarator) && isNode(declarator.id) && declarator.id.type === "Identifier" && declarator.id.name === exportName) {
          exportedContentBindings.add(String(declarator.id.name))
        }
      }
    }
    for (const specifier of Array.isArray(statement.specifiers) ? statement.specifiers : []) {
      if (!isNode(specifier) || specifier.type !== "ExportSpecifier" || !isNode(specifier.local) || !isNode(specifier.exported)) continue
      const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value
      if (exported === exportName) exportedContentBindings.add(String(specifier.local.name))
    }
  }
  let contentOptions: AstNode | undefined
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement)) continue
    if (statement.type === "ExportDefaultDeclaration") {
      const init = unwrap(statement.declaration)
      if (exportName === "default" && isNode(init) && init.type === "CallExpression" && isNode(init.callee) && init.callee.type === "Identifier" && defineContentBindings.has(String(init.callee.name))) {
        const argument = unwrap(Array.isArray(init.arguments) ? init.arguments[0] : undefined)
        if (isNode(argument)) contentOptions = argument
      }
      continue
    }
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (!isNode(declaration) || declaration.type !== "VariableDeclaration") continue
    for (const declarator of Array.isArray(declaration.declarations) ? declaration.declarations : []) {
      if (!isNode(declarator) || !isNode(declarator.id) || declarator.id.type !== "Identifier" || !exportedContentBindings.has(String(declarator.id.name))) continue
      const init = unwrap(declarator.init)
      if (!isNode(init) || init.type !== "CallExpression" || !isNode(init.callee) || init.callee.type !== "Identifier" || !defineContentBindings.has(String(init.callee.name))) continue
      const argument = unwrap(Array.isArray(init.arguments) ? init.arguments[0] : undefined)
      if (isNode(argument)) contentOptions = argument
    }
  }
  if (contentOptions) return { file, options: contentOptions }
}

export function isUndefinedExpression(value: unknown): boolean {
  return isNode(value) && ((value.type === "Identifier" && value.name === "undefined") || (value.type === "UnaryExpression" && value.operator === "void"))
}

type StorageSelection = { file: string } & (
  | { kind: "none" | "extends" | "ambiguous" | "conflict" }
  | { kind: "default", store: unknown, authorize: true | "unknown" | undefined, tenants: ContentTenantsUsage | undefined }
)

/** How `defineContent({ tenants })` picks a tenant: only by `content.tenant(id)`, also from each request, or unknown. */
export type ContentTenantsUsage = "id" | "request" | "unknown"

function tenantsUsage(value: unknown): ContentTenantsUsage | undefined {
  if (value === undefined) return
  if (!isNode(value) || value.type !== "ObjectExpression") return isNode(value) && value.type === "Literal" && value.value === true ? "id" : "unknown"
  let usage: ContentTenantsUsage = "id"
  for (const property of contentProperties(value)) {
    if (property.type === "SpreadElement" || property.computed === true) usage = "unknown"
    else if (propertyName(property) === "resolve") usage = isUndefinedExpression(unwrap(property.value)) ? "id" : "request"
  }
  return usage
}

export const ambiguousContentStorage = "The build cannot read the Content store choice. After the last spread or computed key, set store: { ... } with literal options or workspace: 'name'. To use the default store without options, set store: {}."

function* contentProperties(options: AstNode): Generator<AstNode> {
  for (const property of Array.isArray(options.properties) ? options.properties : []) {
    if (!isNode(property)) continue
    const spread = property.type === "SpreadElement" ? unwrap(property.argument) : undefined
    if (isNode(spread) && spread.type === "ObjectExpression") yield* contentProperties(spread)
    else yield property
  }
}

const unknownProperty = Symbol("unknown Content property")

/** Read the storage choice of the exported Definition. An explicit choice wins unless a later spread can replace it. */
export function selectContentStorage(source: string, entry: string, parseAst: ContentDefinitionParser): StorageSelection {
  const selected = findContentOptions(source, entry, parseAst, new Set(), "default")
  if (!selected) return { file: entry, kind: "none" }
  const { file, options } = selected
  if (options.type !== "ObjectExpression") return { file, kind: "ambiguous" }
  let collections: unknown
  let store: unknown
  let workspace: unknown
  let authorize: true | "unknown" | undefined
  let tenants: ContentTenantsUsage | undefined
  for (const property of contentProperties(options)) {
    const name = propertyName(property)
    if (property.type === "SpreadElement" || property.computed === true) {
      collections = store = workspace = unknownProperty
      authorize = tenants = "unknown"
      continue
    }
    if (name === "extends") return { file, kind: "extends" }
    const value = unwrap(property.value)
    const selectedValue = isUndefinedExpression(value) ? undefined : value
    if (name === "collections") collections = selectedValue
    if (name === "store") store = selectedValue
    if (name === "workspace") workspace = selectedValue
    if (name === "authorize") authorize = selectedValue === undefined ? undefined : true
    if (name === "tenants") tenants = tenantsUsage(selectedValue)
  }

  const explicitStore = store !== undefined && store !== unknownProperty
  if (workspace !== undefined && workspace !== unknownProperty) {
    if (stringValue(workspace) === undefined) return { file, kind: "ambiguous" }
    return { file, kind: explicitStore ? "conflict" : "none" }
  }
  if (explicitStore) return { file, kind: "default", store, authorize, tenants }
  if (collections === undefined && store === undefined) return { file, kind: "none" }
  if (collections === unknownProperty || store === unknownProperty || workspace === unknownProperty) return { file, kind: "ambiguous" }
  return { file, kind: "default", store, authorize, tenants }
}
