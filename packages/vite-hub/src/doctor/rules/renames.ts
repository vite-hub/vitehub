import { durationText, renames } from "@vite-hub/internal/renames"
import type { NumberDuration, RemovedExport, RemovedOption, RenamedOption, RenamedResultField, RenameRow } from "@vite-hub/internal/renames"
import type { RuleContext, ScriptVisitor } from "vite-doctor/extension"

import { callArguments, isIdentifier, isNode, isNodeType, numberValue, objectProperty, unwrap } from "../ast.ts"
import type { Resolver } from "../ast.ts"
import { diagnostics } from "../diagnostics.ts"

function rowsOf<K extends RenameRow["kind"]>(kind: K): Extract<RenameRow, { kind: K }>[] {
  return renames.filter((row): row is Extract<RenameRow, { kind: K }> => row.kind === kind)
}

const removedExports = rowsOf("removed-export")
const optionRows = [...rowsOf("removed-option"), ...rowsOf("renamed-option")]
const durationRows = rowsOf("number-duration")
const resultFieldRows = rowsOf("renamed-result-field")
const errorCodeRows = new Map(rowsOf("renamed-error-code").map(row => [row.from, row]))

function importedName(specifier: unknown): string | undefined {
  return isNode(specifier) && isIdentifier(specifier.imported) ? specifier.imported.name : undefined
}

function reportRemovedExport(ctx: RuleContext, row: RemovedExport, node: unknown): void {
  ctx.report(diagnostics.VHUB0033({
    why: `\`${row.name}()\` no longer exists in \`vite-hub/${row.module}\`.`,
    fix: row.fix,
  }), { range: ctx.range(node) })
}

export function checkRemovedImports(ctx: RuleContext, module: string, specifiers: unknown[]): void {
  for (const specifier of specifiers) {
    const name = importedName(specifier)
    const row = removedExports.find(entry => entry.module === module && entry.name === name)
    if (row) reportRemovedExport(ctx, row, specifier)
  }
}

export function checkRemovedCall(ctx: RuleContext, r: Resolver, node: unknown): boolean {
  const callee = unwrap(isNodeType(node, "CallExpression") ? node.callee : undefined)
  if (!isIdentifier(callee) || r.binding(callee)) return false
  const row = removedExports.find(entry => entry.name === callee.name)
  if (!row) return false
  reportRemovedExport(ctx, row, node)
  return true
}

function reportOption(ctx: RuleContext, row: RemovedOption | RenamedOption, property: unknown): void {
  if (row.kind === "renamed-option") {
    ctx.report(diagnostics.VHUB0033({
      why: `\`${row.call}()\` no longer reads \`${row.from}\`. ViteHub ignores it.`,
      fix: `Rename \`${row.from}\` to \`${row.to}\`.`,
    }), { range: ctx.range(property) })
    return
  }
  ctx.report(diagnostics.VHUB0033({
    why: `\`${row.call}()\` no longer reads \`${row.name}\`. ViteHub ignores it.`,
    fix: row.fix,
  }), { range: ctx.range(property) })
}

export function checkOptions(ctx: RuleContext, module: string, call: string, options: unknown): void {
  for (const row of optionRows) {
    if (row.module !== module || row.call !== call) continue
    const property = objectProperty(options, row.kind === "renamed-option" ? row.from : row.name)
    if (property) reportOption(ctx, row, property)
  }
}

function reportDuration(ctx: RuleContext, row: NumberDuration, node: unknown, value: number): void {
  const text = durationText(value, row.unit)
  ctx.report(diagnostics.VHUB0033({
    why: `\`${row.call}()\` no longer takes the number ${value}. A duration is a string such as \`"30s"\`.`,
    fix: `Write \`"${text}"\` instead of \`${value}\`. The old unit was ${row.unit === "ms" ? "milliseconds" : "seconds"}.`,
  }), { range: ctx.range(node) })
}

export function checkNumberDurations(ctx: RuleContext, imports: (module: string) => boolean, node: unknown): void {
  const callee = unwrap(isNodeType(node, "CallExpression") ? node.callee : undefined)
  if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property) || !isIdentifier(callee.object)) return
  const path = `${callee.object.name}.${callee.property.name}`
  for (const row of durationRows) {
    if (row.call !== path || !imports(row.module)) continue
    const argument = callArguments(node)[row.argument]
    const value = row.option ? numberValue(objectProperty(unwrap(argument), row.option)?.value) : numberValue(argument)
    if (value !== undefined) reportDuration(ctx, row, argument, value)
  }
}

export function checkErrorCode(ctx: RuleContext, node: unknown): void {
  if (!isNodeType(node, "Literal") || typeof node.value !== "string") return
  const row = errorCodeRows.get(node.value)
  if (!row) return
  const codes = row.to.map(code => `\`${code}\``).join(", ")
  ctx.report(diagnostics.VHUB0033({
    why: `\`vite-hub/${row.module}\` no longer returns or throws \`${row.from}\`.`,
    fix: row.to.length === 1 ? `Compare with ${codes}.` : `Compare with the code for this case: ${codes}.`,
  }), { range: ctx.range(node) })
}

function resultRowOf(r: Resolver, init: unknown): RenamedResultField[] {
  const awaited = unwrap(init)
  const call = unwrap(isNodeType(awaited, "AwaitExpression") ? awaited.argument : awaited)
  if (!isNodeType(call, "CallExpression")) return []
  const callee = unwrap(call.callee)
  if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property)) return []
  const method = callee.property.name
  const entry = r.callee(callee.object)
  if (!entry || entry.path.length > 0) return []
  return resultFieldRows.filter(row => row.module === entry.module && row.use === entry.name && row.calls.includes(method))
}

export function resultFieldVisitors(ctx: RuleContext, r: Resolver): ScriptVisitor {
  const tracked = new Map<string, RenamedResultField[]>()
  return {
    VariableDeclarator(node) {
      if (!isNodeType(node, "VariableDeclarator") || !isNodeType(node.id, "ArrayPattern") || !Array.isArray(node.id.elements)) return
      const result = node.id.elements[1]
      const rows = resultRowOf(r, node.init)
      if (isIdentifier(result) && rows.length) tracked.set(result.name, rows)
    },
    MemberExpression(node) {
      if (!isNodeType(node, "MemberExpression") || node.computed === true || !isIdentifier(node.object) || !isIdentifier(node.property)) return
      const property = node.property.name
      const row = tracked.get(node.object.name)?.find(entry => entry.from === property)
      if (!row) return
      ctx.report(diagnostics.VHUB0033({
        why: `The result of \`${row.use}()\` (${row.calls.map(call => `\`${call}()\``).join(", ")}) no longer has \`${row.from}\`.`,
        fix: `Read \`${row.to}\` instead of \`${row.from}\`.`,
      }), { range: ctx.range(node.property) })
    },
  }
}
