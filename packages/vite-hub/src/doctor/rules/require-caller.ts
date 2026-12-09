import { requireCallerRewrite } from "@vite-hub/internal/renames"
import type { RuleContext, ScriptVisitor } from "vite-doctor/extension"

import { isNodeType, readsAsTuple, semanticParent, unwrap } from "../ast.ts"
import type { Resolver } from "../ast.ts"
import { diagnostics } from "../diagnostics.ts"

function readsResultAsTuple(r: Resolver, awaited: unknown): boolean {
  const { parent, child } = semanticParent(awaited)
  if (parent?.type === "VariableDeclarator") return parent.init === child && (isNodeType(parent.id, "ArrayPattern") || readsAsTuple(r, parent.id))
  if (parent?.type === "AssignmentExpression") return parent.right === child && (isNodeType(parent.left, "ArrayPattern") || readsAsTuple(r, parent.left))
  return false
}

export function requireCallerVisitors(ctx: RuleContext, r: Resolver): ScriptVisitor {
  return {
    AwaitExpression(node) {
      const call = isNodeType(node, "AwaitExpression") ? unwrap(node.argument) : undefined
      const entry = r.callee(call)
      if (entry?.module !== requireCallerRewrite.module || entry.name !== requireCallerRewrite.from || entry.path.length > 0 || !readsResultAsTuple(r, node)) return
      ctx.report(diagnostics.VHUB0033({
        why: `\`${requireCallerRewrite.from}()\` of \`vite-hub/${requireCallerRewrite.module}\` returns the caller and throws a \`401\` \`HTTPError\`. It no longer returns \`[error, caller]\`, so this array read fails with "not iterable".`,
        fix: `Call \`${requireCallerRewrite.to}()\` for the \`[error, caller]\` tuple, or use \`const caller = await ${requireCallerRewrite.from}(event)\` and let the error throw.`,
      }), { range: ctx.range(node) })
    },
  }
}
