import type { NodeRenderData } from "comark/render"

import { isJsonLiteral, renderDataScope, resolveBoundValue } from "./bindings.ts"
import { markdownTemplateErrorDiagnostics } from "./error-diagnostics.ts"

type Ordered = number | string
type Comparison = (value: unknown, expected: unknown) => boolean
const ordered = (compare: (value: Ordered, expected: Ordered) => boolean): Comparison => (value, expected) =>
  (typeof value === "number" && typeof expected === "number" || typeof value === "string" && typeof expected === "string")
  && compare(value, expected)

const comparisons: Record<string, Comparison> = {
  eq: (value, expected) => value === expected,
  neq: (value, expected) => value !== expected,
  gt: ordered((value, expected) => value > expected),
  gte: ordered((value, expected) => value >= expected),
  lt: ordered((value, expected) => value < expected),
  lte: ordered((value, expected) => value <= expected),
}
const comparisonKeys = Object.keys(comparisons)
const allowedProps = new Set(["condition", "value", ...comparisonKeys])

export function matchesCondition(
  attributes: Record<string, unknown>,
  renderData: NodeRenderData,
  validatePath?: (path: string) => boolean,
): boolean {
  let hasCondition = false
  let hasOther = false
  for (const key in attributes) {
    if (!Object.hasOwn(attributes, key) || key === "$") continue
    const bound = key.charCodeAt(0) === 58
    const prop = bound ? key.slice(1) : key
    if (!allowedProps.has(prop)) {
      throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_R0024({ message: `[vitehub] Unsupported Markdown template condition prop "${key}". Use Comark-bound condition or value props.` })
    }
    const value = attributes[key]
    if (key === "condition" || key === "value") {
      throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_R0024({ message: `[vitehub] Markdown template ${key} prop must be bound. Write :${key}="data.path" instead of ${key}="${String(value)}".` })
    }
    if (validatePath && bound && typeof value === "string") {
      if (!isJsonLiteral(value) && (!value.startsWith("data.") || !validatePath(value.slice(5)))) {
        throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_R0002({ message: `[vitehub] Unsafe Markdown template condition "${value}".` })
      }
    }
    if (prop === "condition") hasCondition = true
    else hasOther = true
  }
  const inScope = renderDataScope(renderData)
  if (hasCondition) {
    const condition = resolveBoundValue(attributes[":condition"], renderData, inScope)
    if (!condition) return false
    if (!hasOther) return true
  }
  let hasValue = false
  let value: unknown
  let hasOperators = false
  let resolvedOperators: Record<string, unknown> | undefined
  for (const key in attributes) {
    if (!Object.hasOwn(attributes, key) || key === "$" || key === ":condition" || key === "condition") continue
    const bound = key.charCodeAt(0) === 58
    const prop = bound ? key.slice(1) : key
    const resolved = bound ? resolveBoundValue(attributes[key], renderData, inScope) : attributes[key]
    if (prop === "value") {
      hasValue = true
      value = resolved
    }
    else {
      hasOperators = true
      resolvedOperators ??= Object.create(null)
      resolvedOperators![prop] = resolved
    }
  }
  if (!hasCondition && !hasValue) {
    throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_R0024({ message: "[vitehub] Markdown template if block requires a condition or value prop." })
  }
  if (hasOperators) {
    if (!hasValue || value === undefined) return false
    for (const operator of comparisonKeys) {
      if (!Object.hasOwn(resolvedOperators!, operator)) continue
      const expected = resolvedOperators![operator]
      if (expected === undefined || !comparisons[operator]!(value, expected)) return false
    }
    return true
  }
  return !hasValue || Boolean(value)
}
