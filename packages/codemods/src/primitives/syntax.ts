import type { NodePath } from "@babel/traverse"
import type { Node } from "@vite-hub/internal/ast"

import type { FollowUp } from "../types.ts"

export interface Planned {
  after: string | undefined
  followUps: Omit<FollowUp, "file">[]
}

export function propertyKey(node: Node): string | undefined {
  if (node.type !== "ObjectProperty" && node.type !== "ObjectMethod") return undefined
  if (node.key.type === "Identifier" && !node.computed) return node.key.name
  if (node.key.type === "StringLiteral") return node.key.value
  return undefined
}

export function findOption(node: Node | undefined, path: string): Node | undefined {
  const [head = "", ...rest] = path.split(".")
  if (node?.type !== "ObjectExpression") return undefined
  const property = node.properties.findLast(entry => propertyKey(entry) === head)
  if (!rest.length) return property
  return property?.type === "ObjectProperty" ? findOption(property.value, rest.join(".")) : undefined
}

export function importedFunction(path: NodePath, callee: Node, module: string, name: string): boolean {
  const [exported, member] = name.split(".")
  if (member !== undefined) {
    return callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && callee.property.name === member
      && importedFunction(path, callee.object, module, exported!)
  }
  return importedNamedFunction(path, callee, module ? [`vite-hub/${module}`, `@vite-hub/${module}`] : ["vite-hub"], name)
}

export function importedNamedFunction(path: NodePath, callee: Node, sources: string[], name: string): boolean {
  if (callee.type !== "Identifier") return false
  const binding = path.scope.getBinding(callee.name)?.path
  if (!binding?.isImportSpecifier() || binding.node.importKind === "type") return false
  const { imported } = binding.node
  const declaration = binding.parentPath
  return imported.type === "Identifier" && imported.name === name && declaration.isImportDeclaration()
    && declaration.node.importKind !== "type" && sources.includes(declaration.node.source.value)
}
