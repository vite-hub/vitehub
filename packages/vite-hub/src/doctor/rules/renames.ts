import { durationText, renames } from "@vite-hub/internal/renames"
import type { ContextField, NumberDuration, RemovedExport, RemovedMethod, RemovedOption, RenamedHandleField, RenamedMethod, RenamedOption, RenamedResultField, RenameRow, TupleResult } from "@vite-hub/internal/renames"
import type { RuleContext, ScriptVisitor } from "vite-doctor/extension"

import { callArguments, isIdentifier, isNode, isNodeType, memberPath, numberValue, objectPropertyPaths, parentOf, propertyName, readsAsTuple, semanticParent, unwrap } from "../ast.ts"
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
const methodRows = rowsOf("renamed-method")
const removedMethodRows = rowsOf("removed-method")
const contextFieldRows = rowsOf("context-field")
const tupleRows = rowsOf("tuple-result")
const handleFieldRows = rowsOf("renamed-handle-field")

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

function reportOption(ctx: RuleContext, row: RemovedOption | RenamedOption, property: unknown): void {
  if (row.kind === "renamed-option") {
    if (row.call === "workspace.tools.write") {
      ctx.report(diagnostics.VHUB0041({
        why: `\`${row.call}()\` uses \`${row.to}\` in place of the old \`${row.from}\` option.`,
        fix: `Use \`${row.to}\` only. If both options are present, keep the tool disabled if either option is false.`,
      }), { range: ctx.range(property) })
      return
    }
    ctx.report(diagnostics.VHUB0041({
      why: `\`${row.call}()\` no longer reads \`${row.from}\`. ViteHub ignores it.`,
      fix: `Rename \`${row.from}\` to \`${row.to}\`.`,
    }), { range: ctx.range(property) })
    return
  }
  ctx.report(diagnostics.VHUB0041({
    why: `\`${row.call}()\` no longer reads \`${row.name}\`. ViteHub ignores it.`,
    fix: row.fix,
  }), { range: ctx.range(property) })
}

export function checkOptions(ctx: RuleContext, module: string | ((module: string) => boolean), call: string, args: unknown[]): void {
  for (const row of optionRows) {
    if ((typeof module === "string" ? row.module !== module : !module(row.module)) || row.call !== call) continue
    const options = args[row.kind === "renamed-option" ? row.argument ?? 0 : 0]
    for (const property of objectPropertyPaths(options, row.kind === "renamed-option" ? row.from : row.name)) reportOption(ctx, row, property)
  }
}

function isWorkspaceHandle(resolver: Resolver, node: unknown): boolean {
  const target = unwrap(node)
  const declaration = resolver.binding(target)?.declaration
  const init = isNodeType(declaration, "VariableDeclarator") && isIdentifier(declaration.id) && parentOf(declaration)?.kind === "const"
    ? declaration.init
    : target
  const reference = resolver.callee(init)
  return reference?.module === "workspace" && reference.path.length === 0 && ["useWorkspace", "createWorkspace"].includes(reference.name)
}

export function workspaceOptionCall(resolver: Resolver, callee: unknown): string | undefined {
  if (!isNodeType(callee, "MemberExpression") || callee.computed || !isIdentifier(callee.property)) return
  if (isWorkspaceHandle(resolver, callee.object)) return `workspace.${callee.property.name}`
  if (isNodeType(callee.object, "MemberExpression") && !callee.object.computed && isIdentifier(callee.object.property)
    && callee.object.property.name === "tools" && isWorkspaceHandle(resolver, callee.object.object)) return `workspace.tools.${callee.property.name}`
  const receiver = unwrap(callee.object)
  const declaration = resolver.binding(receiver)?.declaration
  if (!isIdentifier(receiver) || !isNodeType(declaration, "VariableDeclarator") || parentOf(declaration)?.kind !== "const") return
  const { id } = declaration
  if (!isIdentifier(id) && (!isNodeType(id, "ArrayPattern") || !Array.isArray(id.elements) || !isIdentifier(id.elements[1]) || id.elements[1].name !== receiver.name)) return
  const init = unwrap(declaration.init)
  const call = isNodeType(init, "AwaitExpression") ? unwrap(init.argument) : undefined
  if (!isNodeType(call, "CallExpression") || !isNodeType(call.callee, "MemberExpression") || call.callee.computed
    || !isIdentifier(call.callee.property) || call.callee.property.name !== "startSession") return
  if (isWorkspaceHandle(resolver, call.callee.object)) return `session.${callee.property.name}`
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

function contextRows(resolver: Resolver, handler: unknown): ContextField[] {
  return contextFieldRows.filter((row) => {
    const keys = [row.option, ...optionRows.flatMap(entry => entry.kind === "renamed-option" && entry.module === row.module && entry.call === row.call && entry.to === row.option ? [entry.from] : [])]
    const entry = optionCall(resolver, handler, keys)
    return entry?.module === row.module && entry.name === row.call
  })
}

function reportContextField(ctx: RuleContext, row: ContextField, node: unknown): void {
  ctx.report(diagnostics.VHUB0033({
    why: `The context of \`${row.call}({ ${row.option} })\` in \`vite-hub/${row.module}\` no longer has \`${row.from}\`.`,
    fix: row.fix,
  }), { range: ctx.range(node) })
}

export function contextFieldVisitors(ctx: RuleContext, r: Resolver): ScriptVisitor {
  return {
    MemberExpression(node) {
      if (!isNodeType(node, "MemberExpression") || node.computed === true || !isIdentifier(node.object) || !isIdentifier(node.property)) return
      const binding = r.binding(node.object)
      const handler = binding?.declaration
      const parameter = Array.isArray(handler?.params) ? handler.params[0] : undefined
      if (!isIdentifier(parameter) || r.binding(parameter) !== binding) return
      const property = node.property.name
      const row = contextRows(r, handler).find(entry => entry.from === property)
      if (row) reportContextField(ctx, row, node.property)
    },
    Property(node) {
      const pattern = parentOf(node)
      const handler = parentOf(pattern)
      if (!isNodeType(pattern, "ObjectPattern") || !Array.isArray(handler?.params) || handler.params[0] !== pattern) return
      const row = contextRows(r, handler).find(entry => entry.from === propertyName(node))
      if (row && isNode(node)) reportContextField(ctx, row, node.key)
    },
  }
}

function checkDurationValues(ctx: RuleContext, row: NumberDuration, argument: unknown): void {
  const values = row.option ? objectPropertyPaths(unwrap(argument), row.option).map(property => property.value) : [argument]
  for (const value of values) {
    const number = numberValue(value)
    if (number !== undefined) reportDuration(ctx, row, row.option ? value : argument, number)
  }
}

function checkImportedFunctionDuration(ctx: RuleContext, resolver: Resolver, node: unknown): void {
  const entry = resolver.callee(node)
  if (!entry || entry.path.length > 0) return
  for (const row of durationRows) {
    if (row.module !== entry.module || row.call !== entry.name) continue
    const argument = callArguments(node)[row.argument]
    checkDurationValues(ctx, row, argument)
  }
}

export function checkNumberDurations(ctx: RuleContext, resolver: Resolver, imports: (module: string) => boolean, node: unknown): void {
  const callee = unwrap(isNodeType(node, "CallExpression") ? node.callee : undefined)
  if (isIdentifier(callee)) return checkImportedFunctionDuration(ctx, resolver, node)
  if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property) || !isIdentifier(callee.object)) return
  for (const row of durationRows) {
    const receiver = row.module === "workflow" && row.call.startsWith("step.")
      ? isWorkflowStep(resolver, callee.object) && "step"
      : imports(row.module) && callee.object.name
    if (!receiver || row.call !== `${receiver}.${callee.property.name}`) continue
    const argument = callArguments(node)[row.argument]
    checkDurationValues(ctx, row, argument)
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

function reportMethod(ctx: RuleContext, row: RenamedMethod, node: unknown): void {
  ctx.report(diagnostics.VHUB0033({
    why: `\`${row.receiver}.${row.from}()\` of \`vite-hub/${row.module}\` is now \`${row.receiver}.${row.to}()\`. ViteHub no longer calls \`${row.from}\`.`,
    fix: `Rename \`${row.receiver}.${row.from}\` to \`${row.receiver}.${row.to}\`.`,
  }), { range: ctx.range(node) })
}

function memberName(node: unknown): string | undefined {
  return isNodeType(node, "MemberExpression") && node.computed !== true && isIdentifier(node.property) ? node.property.name : undefined
}

function reportRemovedMethod(ctx: RuleContext, row: RemovedMethod, node: unknown): void {
  ctx.report(diagnostics.VHUB0033({
    why: `\`${row.receiver}.${row.name}()\` no longer exists in \`vite-hub/${row.module}\`.`,
    fix: row.fix,
  }), { range: ctx.range(node) })
}

function isDefinitionHandler(r: Resolver, handler: unknown, row: RemovedMethod): boolean {
  const property = parentOf(handler)
  if (!isNodeType(property, "Property") || property.value !== handler) return false
  const name = propertyName(property)
  if (name !== "handler" && name !== "run") return false
  const options = parentOf(property)
  const call = parentOf(options)
  if (!isNodeType(options, "ObjectExpression") || !isNodeType(call, "CallExpression") || !Array.isArray(call.arguments) || call.arguments[0] !== options) return false
  const entry = r.callee(call)
  return entry?.module === row.module && entry.name === row.definition && entry.path.length === 0
}

function isContextReceiver(r: Resolver, row: RemovedMethod, object: unknown): boolean {
  const member = isNodeType(object, "MemberExpression") && memberName(object) === row.receiver ? unwrap(object.object) : undefined
  const identifier = member ?? object
  if (!isIdentifier(identifier)) return false
  const handler = r.binding(identifier)?.declaration
  const context = isNode(handler) && Array.isArray(handler.params) ? handler.params[1] : undefined
  const bound = member
    ? isIdentifier(context, identifier.name)
    : isNodeType(context, "ObjectPattern") && Array.isArray(context.properties)
      && context.properties.some(property => propertyName(property) === row.receiver && isNode(property) && isIdentifier(property.value, identifier.name))
  return bound && isDefinitionHandler(r, handler, row)
}

export function renamedMethodVisitors(ctx: RuleContext, r: Resolver, imports: (module: string) => boolean): ScriptVisitor {
  const rows = methodRows.filter(row => imports(row.module))
  const removed = removedMethodRows.filter(row => imports(row.module))
  return {
    CallExpression(node) {
      const callee = unwrap(isNodeType(node, "CallExpression") ? node.callee : undefined)
      if (!isNodeType(callee, "MemberExpression")) return
      const method = memberName(callee)
      const row = rows.find(entry => entry.receiver === memberName(unwrap(callee.object)) && entry.from === method)
      if (row) reportMethod(ctx, row, callee.property)
      const gone = removed.find(entry => entry.name === method && isContextReceiver(r, entry, unwrap(callee.object)))
      if (gone) reportRemovedMethod(ctx, gone, callee.property)
    },
    Property(node) {
      const object = parentOf(node)
      const owner = parentOf(object)
      if (!isNodeType(object, "ObjectExpression") || owner?.type !== "Property" || propertyName(owner) === undefined) return
      const row = rows.find(entry => entry.receiver === propertyName(owner) && entry.from === propertyName(node))
      if (row && isNode(node)) reportMethod(ctx, row, node.key)
    },
  }
}

type TupleOwner = { module: string, use: string, path: string[] }

function extend(owner: TupleOwner | undefined, segment: string | undefined): TupleOwner | undefined {
  return owner && segment ? { ...owner, path: [...owner.path, segment] } : undefined
}

function tupleOwner(r: Resolver, node: unknown, seen: Set<unknown>): TupleOwner | undefined {
  const target = unwrap(node)
  if (seen.has(target)) return
  seen.add(target)
  if (isNodeType(target, "CallExpression")) {
    const entry = r.callee(target)
    if (entry) return entry.path.length === 0 ? { module: entry.module, use: entry.name, path: [] } : undefined
    const callee = unwrap(target.callee)
    const method = memberName(callee)
    return isNodeType(callee, "MemberExpression") && method ? extend(tupleOwner(r, callee.object, seen), `${method}()`) : undefined
  }
  if (isNodeType(target, "MemberExpression")) return extend(tupleOwner(r, target.object, seen), memberName(target))
  if (!isIdentifier(target)) return
  const declaration = r.binding(target)?.declaration
  if (!isNodeType(declaration, "VariableDeclarator") || parentOf(declaration)?.kind !== "const") return
  const { id } = declaration
  if (isIdentifier(id)) return tupleOwner(r, declaration.init, seen)
  if (isNodeType(id, "ObjectPattern") && Array.isArray(id.properties)) {
    const property = id.properties.find(entry => isNode(entry) && isIdentifier(entry.value, target.name))
    return extend(tupleOwner(r, declaration.init, seen), propertyName(property))
  }
  if (!isNodeType(id, "ArrayPattern") || !Array.isArray(id.elements) || !isIdentifier(id.elements[1], target.name)) return
  const awaited = unwrap(declaration.init)
  const call = unwrap(isNodeType(awaited, "AwaitExpression") ? awaited.argument : undefined)
  const callee = isNodeType(call, "CallExpression") ? unwrap(call.callee) : undefined
  const method = memberName(callee)
  return isNodeType(callee, "MemberExpression") && method ? extend(tupleOwner(r, callee.object, seen), `${method}()`) : undefined
}

function tupleCall(r: Resolver, call: unknown): { row: TupleResult, label: string } | undefined {
  if (!isNodeType(call, "CallExpression")) return
  const direct = r.callee(call)
  const own = direct && direct.path.length === 0 ? tupleRows.find(row => !row.methods && row.module === direct.module && row.use === direct.name) : undefined
  if (own) return { row: own, label: own.use }
  const callee = unwrap(call.callee)
  const method = memberName(callee)
  const owner = isNodeType(callee, "MemberExpression") && method ? tupleOwner(r, callee.object, new Set()) : undefined
  if (!owner || !method) return
  const receiver = owner.path.join(".")
  const row = tupleRows.find(entry => entry.module === owner.module && entry.use === owner.use && (entry.receiver ?? "") === receiver && entry.methods?.includes(method))
  return row && { row, label: (memberPath(callee) ?? [...owner.path, method]).join(".") }
}

function reportHandleField(ctx: RuleContext, row: RenamedHandleField, node: unknown): void {
  const owner = [`${row.use}()`, ...row.receiver ? [row.receiver] : []].join(".")
  ctx.report(diagnostics.VHUB0033({
    why: `The value of \`${owner}\` in \`vite-hub/${row.module}\` no longer has \`${row.from}\`. It is now \`${row.to}\`.`,
    fix: `Rename \`${row.from}\` to \`${row.to}\`, for example \`.${row.to}.readFile()\`.`,
  }), { range: ctx.range(node) })
}

function handleFieldRow(r: Resolver, owner: unknown, field: string | undefined): RenamedHandleField | undefined {
  if (!field) return
  const rows = handleFieldRows.filter(row => row.from === field)
  if (!rows.length) return
  const found = tupleOwner(r, owner, new Set())
  return found && rows.find(row => row.module === found.module && row.use === found.use && row.receiver === found.path.join("."))
}

export function handleFieldVisitors(ctx: RuleContext, r: Resolver): ScriptVisitor {
  return {
    MemberExpression(node) {
      if (!isNodeType(node, "MemberExpression")) return
      const row = handleFieldRow(r, node.object, memberName(node))
      if (row) reportHandleField(ctx, row, node.property)
    },
    VariableDeclarator(node) {
      if (!isNodeType(node, "VariableDeclarator") || !isNodeType(node.id, "ObjectPattern") || !Array.isArray(node.id.properties)) return
      for (const property of node.id.properties) {
        const row = handleFieldRow(r, node.init, propertyName(property))
        if (row && isNode(property)) reportHandleField(ctx, row, property.key)
      }
    },
  }
}

function usedAsValue(r: Resolver, node: unknown): boolean {
  const { parent, child } = semanticParent(node)
  if (!parent) return false
  switch (parent.type) {
    case "VariableDeclarator":
      return parent.init === child && !isNodeType(parent.id, "ArrayPattern") && !readsAsTuple(r, parent.id)
    case "AssignmentExpression":
      return parent.right === child && !isNodeType(parent.left, "ArrayPattern") && !readsAsTuple(r, parent.left)
    case "IfStatement":
    case "WhileStatement":
    case "DoWhileStatement":
    case "ForStatement":
    case "ConditionalExpression":
      return parent.test === child
    case "LogicalExpression":
      return parent.left === child || usedAsValue(r, parent)
    case "UnaryExpression":
      return parent.operator !== "void"
    case "BinaryExpression":
    case "TemplateLiteral":
      return true
    case "MemberExpression":
      return parent.object === child && !(parent.computed === true && numberValue(parent.property) !== undefined)
    default:
      return false
  }
}

export function tupleResultVisitors(ctx: RuleContext, r: Resolver): ScriptVisitor {
  return {
    AwaitExpression(node) {
      const found = isNodeType(node, "AwaitExpression") ? tupleCall(r, unwrap(node.argument)) : undefined
      if (!found || !usedAsValue(r, node)) return
      ctx.report(diagnostics.VHUB0033({
        why: `\`${found.label}()\` of \`vite-hub/${found.row.module}\` returns \`[error, data]\`. An array is always truthy, so a check on it always passes and its fields are undefined.`,
        fix: `Destructure the result: \`const [error, data] = await ${found.label}(...)\`. Check \`error\` first, then use \`data\`.`,
      }), { range: ctx.range(node) })
    },
  }
}
