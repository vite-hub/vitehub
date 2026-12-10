import { durationText, renames } from "@vite-hub/internal/renames"
import type { NumberDuration, RemovedExport, RemovedOption, RenamedResultField, RenameRow } from "@vite-hub/internal/renames"
import type { RuleContext, ScriptVisitor } from "vite-doctor/extension"

import { callArguments, isIdentifier, isNode, isNodeType, numberValue, objectPropertyPaths, parentOf, propertyName, unwrap } from "../ast.ts"
import type { Resolver } from "../ast.ts"
import { diagnostics } from "../diagnostics.ts"

function rowsOf<K extends RenameRow["kind"]>(kind: K): Extract<RenameRow, { kind: K }>[] {
  return renames.filter((row): row is Extract<RenameRow, { kind: K }> => row.module === "workflow" && row.kind === kind)
}

const removedExports = rowsOf("removed-export")
const optionRows = rowsOf("removed-option")
const durationRows = rowsOf("number-duration")
const resultFieldRows = rowsOf("renamed-result-field")

function importedName(specifier: unknown): string | undefined {
  return isNode(specifier) && isIdentifier(specifier.imported) ? specifier.imported.name : undefined
}

function reportRemovedExport(ctx: RuleContext, row: RemovedExport, node: unknown): void {
  ctx.report(diagnostics.VHUB0041({
    why: `\`${/^[A-Z]/.test(row.name) ? row.name : `${row.name}()`}\` no longer exists in \`vite-hub/${row.module}\`.`,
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
  const row = removedExports.find(entry => !entry.importOnly && entry.name === callee.name)
  if (!row) return false
  reportRemovedExport(ctx, row, node)
  return true
}

function reportOption(ctx: RuleContext, row: RemovedOption, property: unknown): void {
  ctx.report(diagnostics.VHUB0041({
    why: `\`${row.call}()\` no longer reads \`${row.name}\`. ViteHub ignores it.`,
    fix: row.fix,
  }), { range: ctx.range(property) })
}

export function checkOptions(ctx: RuleContext, call: string, args: unknown[]): void {
  for (const row of optionRows) {
    if (row.call !== call) continue
    for (const property of objectPropertyPaths(args[0], row.name)) reportOption(ctx, row, property)
  }
}

function reportDuration(ctx: RuleContext, row: NumberDuration, node: unknown, value: number): void {
  const text = durationText(value, row.unit)
  ctx.report(diagnostics.VHUB0041({
    why: `\`${row.call}()\` no longer takes the number ${value}. A duration is a string such as \`"30s"\`.`,
    fix: `Write \`${row.wrap ? `{ ${row.wrap}: "${text}" }` : `"${text}"`}\` instead of \`${value}\`. The old unit was ${row.unit === "ms" ? "milliseconds" : "seconds"}.`,
  }), { range: ctx.range(node) })
}

function optionCall(resolver: Resolver, handler: unknown, keys: readonly string[]): { module: string, name: string } | undefined {
  const property = parentOf(handler)
  if (property?.type !== "Property" || !keys.includes(propertyName(property) ?? "") || property.value !== handler) return undefined
  const options = parentOf(property)
  const call = parentOf(options)
  if (!isNodeType(options, "ObjectExpression") || callArguments(call)[0] !== options) return undefined
  const entry = resolver.callee(call)
  return entry && entry.path.length === 0 ? entry : undefined
}

function isWorkflowStep(resolver: Resolver, receiver: unknown): boolean {
  const binding = resolver.binding(receiver)
  const handler = binding?.declaration
  if (!handler || !Array.isArray(handler.params)) return false
  const parameter = handler.params[1]
  if (!isIdentifier(parameter) || resolver.binding(parameter) !== binding) return false
  const entry = optionCall(resolver, handler, ["run"])
  return entry?.module === "workflow" && entry.name === "defineWorkflow"
}

function checkDurationValues(ctx: RuleContext, row: NumberDuration, argument: unknown): void {
  const values = row.option ? objectPropertyPaths(unwrap(argument), row.option).map(property => property.value) : [argument]
  for (const value of values) {
    const number = numberValue(value)
    if (number !== undefined) reportDuration(ctx, row, row.option ? value : argument, number)
  }
}

export function checkNumberDurations(ctx: RuleContext, resolver: Resolver, node: unknown): void {
  const callee = unwrap(isNodeType(node, "CallExpression") ? node.callee : undefined)
  if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property) || !isIdentifier(callee.object)) return
  if (!isWorkflowStep(resolver, callee.object)) return
  for (const row of durationRows) {
    if (row.call !== `step.${callee.property.name}`) continue
    checkDurationValues(ctx, row, callArguments(node)[row.argument])
  }
}

function resultRowOf(r: Resolver, init: unknown): RenamedResultField[] {
  const awaited = unwrap(init)
  const call = unwrap(isNodeType(awaited, "AwaitExpression") ? awaited.argument : awaited)
  if (!isNodeType(call, "CallExpression")) return []
  const callee = unwrap(call.callee)
  if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property)) return []
  const method = callee.property.name
  const entry = isNodeType(unwrap(callee.object), "CallExpression") ? r.callee(callee.object) : r.reference(callee.object)
  if (!entry || entry.path.length > 0) return []
  return resultFieldRows.filter(row => row.module === entry.module && row.use === entry.name && row.calls.includes(method))
}

export function resultFieldVisitors(ctx: RuleContext, r: Resolver): ScriptVisitor {
  return {
    MemberExpression(node) {
      if (!isNodeType(node, "MemberExpression") || node.computed === true || !isIdentifier(node.object) || !isIdentifier(node.property)) return
      const binding = r.binding(node.object)
      const declaration = binding?.declaration
      if (!isNodeType(declaration, "VariableDeclarator") || !isNodeType(declaration.id, "ArrayPattern") || !Array.isArray(declaration.id.elements)) return
      const result = declaration.id.elements[1]
      if (!isIdentifier(result) || r.binding(result) !== binding) return
      const property = node.property.name
      const row = resultRowOf(r, declaration.init).find(entry => entry.from === property)
      if (!row) return
      ctx.report(diagnostics.VHUB0041({
        why: `The result of \`${row.use}()\` (${row.calls.map(call => `\`${call}()\``).join(", ")}) no longer has \`${row.from}\`.`,
        fix: row.fix ?? `Read \`${row.to}\` instead of \`${row.from}\`.`,
      }), { range: ctx.range(node.property) })
    },
  }
}
