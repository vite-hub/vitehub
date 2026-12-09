import traverse from "@babel/traverse"
import type { NodePath } from "@babel/traverse"
import { end, line, parseProgram, start } from "@vite-hub/internal/ast"
import type { Node } from "@vite-hub/internal/ast"
import { requireCallerRewrite } from "@vite-hub/internal/renames"
import MagicString from "magic-string"

import type { Planned } from "./syntax.ts"

const authModules = [`vite-hub/${requireCallerRewrite.module}`, `@vite-hub/${requireCallerRewrite.module}`]

function isTupleRead(path: NodePath): boolean {
  const awaited = path.parentPath?.parentPath
  if (!path.parentPath?.isCallExpression() || path.parentPath.node.callee !== path.node || !awaited?.isAwaitExpression()) return false
  const owner = awaited.parentPath
  if (owner?.isVariableDeclarator()) return owner.node.init === awaited.node && owner.node.id.type === "ArrayPattern"
  return owner?.isAssignmentExpression() === true && owner.node.right === awaited.node && owner.node.left.type === "ArrayPattern"
}

export function planRequireCaller(file: string, code: string): Planned | undefined {
  if (!code.includes(requireCallerRewrite.from)) return undefined
  const program = parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const output = new MagicString(code)
  const followUps: Planned["followUps"] = []
  let changed = false

  function plan(declaration: NodePath, specifier: Node) {
    if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") return
    const local = declaration.scope.getBinding(specifier.local.name)
    if (!local) return
    const tuples = local.referencePaths.filter(isTupleRead)
    if (!tuples.length) return
    const imported = program.program.body.flatMap(statement => statement.type === "ImportDeclaration" && authModules.includes(statement.source.value) ? statement.specifiers : [])
      .find(entry => entry.type === "ImportSpecifier" && entry.imported.type === "Identifier" && entry.imported.name === requireCallerRewrite.to)
    const target = imported?.local.name ?? requireCallerRewrite.to
    if (!imported && declaration.scope.getBinding(target)) {
      for (const reference of tuples) followUps.push({ line: line(reference.node), message: `\`${requireCallerRewrite.from}()\` returns the caller and throws. Use \`${requireCallerRewrite.to}()\` for the \`[error, caller]\` tuple. This file already has another \`${target}\`, so change it by hand.` })
      return
    }
    for (const reference of tuples) output.overwrite(start(reference.node), end(reference.node), target)
    changed = true
    if (imported) return
    if (tuples.length === local.referencePaths.length) output.overwrite(start(specifier), end(specifier), requireCallerRewrite.to)
    else output.appendRight(end(specifier), `, ${requireCallerRewrite.to}`)
  }

  traverse(program, {
    ImportDeclaration(path) {
      if (!authModules.includes(path.node.source.value) || path.node.importKind === "type") return
      for (const specifier of path.node.specifiers) {
        if (specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier" && specifier.imported.name === requireCallerRewrite.from) plan(path, specifier)
      }
    },
  })
  return changed || followUps.length ? { after: changed ? output.toString() : undefined, followUps } : undefined
}
