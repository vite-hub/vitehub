import traverse from "@babel/traverse"
import type { NodePath } from "@babel/traverse"
import { end, line, listItemRemoval, parseProgram, start } from "@vite-hub/internal/ast"
import type { Node } from "@vite-hub/internal/ast"
import { requireCallerRewrite } from "@vite-hub/internal/renames"
import MagicString from "magic-string"

import type { File } from "@babel/types"
import type { Planned } from "./syntax.ts"

const authModules = [`vite-hub/${requireCallerRewrite.module}`, `@vite-hub/${requireCallerRewrite.module}`]

function valueImports(declaration: Node, name: string) {
  if (declaration.type !== "ImportDeclaration" || declaration.importKind === "type" || !authModules.includes(declaration.source.value)) return []
  return declaration.specifiers.filter(specifier => specifier.type === "ImportSpecifier" && specifier.importKind !== "type"
    && specifier.imported.type === "Identifier" && specifier.imported.name === name)
}

function isTupleRead(path: NodePath): boolean {
  const awaited = path.parentPath?.parentPath
  if (!path.parentPath?.isCallExpression() || path.parentPath.node.callee !== path.node || !awaited?.isAwaitExpression()) return false
  const owner = awaited.parentPath
  if (owner?.isVariableDeclarator()) return owner.node.init === awaited.node && owner.node.id.type === "ArrayPattern"
  return owner?.isAssignmentExpression() === true && owner.node.right === awaited.node && owner.node.left.type === "ArrayPattern"
}

export function planRequireCaller(file: string, code: string, parse?: () => File): Planned | undefined {
  if (!code.includes(requireCallerRewrite.from)) return undefined
  const program = parse ? parse() : parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const output = new MagicString(code)
  const followUps: Planned["followUps"] = []
  let changed = false
  let addedImport = false
  const { from, to } = requireCallerRewrite
  const existingImports = program.program.body.flatMap(declaration => valueImports(declaration, to))

  traverse(program, {
    ImportDeclaration(path) {
      const removable = []
      for (const specifier of valueImports(path.node, from)) {
        const binding = path.scope.getBinding(specifier.local.name)
        if (!binding) continue
        let rewritten = 0
        let needsImport = false
        for (const reference of binding.referencePaths.filter(isTupleRead)) {
          const existing = existingImports.find(candidate => reference.scope.getBinding(candidate.local.name)?.path.node === candidate)
          if (!existing && (reference.scope.getBinding(to) || path.scope.hasGlobal(to))) {
            followUps.push({ line: line(reference.node), message: `\`${from}()\` returns the caller and throws. Use \`${to}()\` for the \`[error, caller]\` tuple. No Auth \`${to}\` binding is available here without a name collision, so change it by hand.` })
            continue
          }
          output.overwrite(start(reference.node), end(reference.node), existing?.local.name ?? to)
          needsImport ||= !existing
          rewritten++
          changed = true
        }
        if (!rewritten) continue
        const usedOnlyForTuples = rewritten === binding.referencePaths.length && binding.constant
        if (needsImport && !addedImport) {
          if (usedOnlyForTuples) output.overwrite(start(specifier), end(specifier), to)
          else output.appendRight(end(specifier), `, ${to}`)
          addedImport = true
        }
        else if (usedOnlyForTuples) removable.push(specifier)
      }
      if (removable.length && removable.length === path.node.specifiers.length) {
        const newline = /^(?:\r?\n)/.exec(code.slice(end(path.node)))?.[0].length ?? 0
        output.remove(start(path.node), end(path.node) + newline)
      }
      else {
        for (const specifier of removable) output.remove(...listItemRemoval(code, specifier))
      }
    },
  })
  return changed || followUps.length ? { after: changed ? output.toString() : undefined, followUps } : undefined
}
