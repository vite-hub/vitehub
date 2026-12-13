import { isRecord } from "./object.ts"

/** A package subpath the Console host can include in its build, never a URL or a file path. */
export function isConsoleComponentEntry(value: unknown): value is string {
  return typeof value === "string" && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+$/.test(value)
}

/** A component of the read-only subset. `Tools` is only for Agent capability inspection. */
export type ConsoleViewSpecComponent = "KeyValue" | "Section" | "Stack" | "Text" | "Tools"

/** One element of a checked spec. It is a JSON Render `UIElement`. */
export interface ConsoleViewSpecElement {
  type: ConsoleViewSpecComponent
  props: Record<string, unknown>
  children?: string[]
  repeat?: { statePath: string, key?: string }
}

/** A checked spec. It is a JSON Render `Spec`. */
export interface ConsoleViewSpec {
  root: string
  elements: Record<string, ConsoleViewSpecElement>
}

/** The props that each component reads. A spec that sets another prop is refused. */
export const consoleViewSpecProps: Readonly<Record<ConsoleViewSpecComponent, readonly string[]>> = {
  KeyValue: ["label", "value"],
  Section: ["title"],
  Stack: [],
  Text: ["text"],
  Tools: ["names", "mcpServer"],
}

/** The components of a row detail that a Vite plugin declares. */
export const consoleDetailSpecComponents: readonly ConsoleViewSpecComponent[] = ["Stack", "Section", "Text", "KeyValue"]

/** The components of an Agent capability inspection view. */
export const capabilityInspectionSpecComponents: readonly ConsoleViewSpecComponent[] = [...consoleDetailSpecComponents, "Tools"]

export type ConsoleViewSpecCheck = { ok: true, spec: ConsoleViewSpec } | { ok: false, reason: string }

const maxElements = 128
const maxDepth = 20
const maxNodes = 512
const unsafeKeys: ReadonlySet<string> = new Set(["__proto__", "prototype", "constructor"])

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? { ...value } : undefined
}

function isPointer(value: unknown): value is string {
  return typeof value === "string" && (value === "" || value.startsWith("/"))
}

function readOnlyValue(value: unknown, depth = 0): boolean {
  if (depth > maxDepth) return false
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(item => readOnlyValue(item, depth + 1))
  const fields = record(value)
  if (!fields) return false
  return Object.entries(fields).every(([key, child]) => key.startsWith("$")
    ? (key === "$state" || key === "$item") && isPointer(child)
    : readOnlyValue(child, depth + 1))
}

function checkElement(id: string, value: unknown, elements: Record<string, unknown>, components: readonly ConsoleViewSpecComponent[]): ConsoleViewSpecElement | string {
  const name = JSON.stringify(id)
  if (unsafeKeys.has(id)) return `the element id ${name} is not allowed.`
  const element = record(value)
  const props = record(element?.props)
  if (!element || !props) return `the element ${name} needs \`type\` and \`props\`.`
  const type = components.find(component => component === element.type)
  if (!type) return `the element ${name} has the type ${JSON.stringify(element.type)}. Use ${components.join(", ")}.`
  const extra = Object.keys(element).find(key => !["type", "props", "children", "repeat"].includes(key))
  if (extra) return `the element ${name} sets \`${extra}\`. An element has only \`type\`, \`props\`, \`children\`, and \`repeat\`.`
  const allowed = consoleViewSpecProps[type]
  const prop = Object.keys(props).find(key => !allowed.includes(key))
  if (prop) return `the ${type} element ${name} sets the prop \`${prop}\`. ${allowed.length ? `It reads ${allowed.map(key => `\`${key}\``).join(", ")}.` : "It reads no props."}`
  if (!readOnlyValue(props)) return `the props of ${name} must be JSON, and a binding must be \`{ $state }\` or \`{ $item }\` with a JSON Pointer such as "/title".`
  const { children } = element
  if (children !== undefined && (!Array.isArray(children) || !children.every(child => typeof child === "string" && Object.hasOwn(elements, child)))) {
    return `the children of ${name} must be ids of elements in the spec.`
  }
  const repeat = record(element.repeat)
  if (element.repeat !== undefined && (!repeat || typeof repeat.statePath !== "string" || !repeat.statePath.startsWith("/") || (repeat.key !== undefined && typeof repeat.key !== "string") || Object.keys(repeat).some(key => key !== "statePath" && key !== "key"))) {
    return `the repeat of ${name} must be \`{ statePath, key? }\` with a JSON Pointer such as "/items".`
  }
  return {
    type,
    props,
    ...(Array.isArray(children) ? { children: children.filter((child): child is string => typeof child === "string") } : {}),
    ...(repeat && typeof repeat.statePath === "string" ? { repeat: { statePath: repeat.statePath, ...(typeof repeat.key === "string" ? { key: repeat.key } : {}) } } : {}),
  }
}

/**
 * Checks a spec against the read-only JSON Render subset that the Console renders from data it does not own: the
 * inspection view of an Agent capability, and the row detail of a plugin section. The build checks a detail, and the
 * browser checks every spec again before it renders one. Returns a copy with only the checked fields, or the first
 * reason that the spec is refused. `components` defaults to the components of a row detail.
 *
 * - A spec is `{ root, elements }`, with at most 128 elements, 20 levels, and 512 rendered nodes, and no cycle.
 * - An element has a `type` from `components`, `props` with only that component's keys, and optional `children` and
 *   `repeat: { statePath, key? }`. Event handlers, visibility conditions, and actions are refused.
 * - A prop value is JSON. An object key that starts with `$` is a binding: `$state` or `$item`, with a JSON Pointer.
 */
export function checkConsoleViewSpec(value: unknown, components: readonly ConsoleViewSpecComponent[] = consoleDetailSpecComponents): ConsoleViewSpecCheck {
  const view = record(value)
  const elements = record(view?.elements)
  if (!view || !elements || typeof view.root !== "string" || !view.root) return { ok: false, reason: "a spec is `{ root, elements }`." }
  const key = Object.keys(view).find(key => key !== "root" && key !== "elements")
  if (key) return { ok: false, reason: `a spec has only \`root\` and \`elements\`, not \`${key}\`.` }
  if (!Object.hasOwn(elements, view.root)) return { ok: false, reason: `the root ${JSON.stringify(view.root)} is not an element of the spec.` }
  if (Object.keys(elements).length > maxElements) return { ok: false, reason: `a spec has at most ${maxElements} elements.` }
  const parsed = new Map<string, ConsoleViewSpecElement>()
  for (const [id, element] of Object.entries(elements)) {
    const checked = checkElement(id, element, elements, components)
    if (typeof checked === "string") return { ok: false, reason: checked }
    parsed.set(id, checked)
  }
  let remaining = maxNodes
  const visit = (id: string, ancestors: Set<string>): boolean => {
    if (--remaining < 0 || ancestors.size >= maxDepth || ancestors.has(id)) return false
    const element = parsed.get(id)
    if (!element) return false
    const next = new Set([...ancestors, id])
    return element.children?.every(child => visit(child, next)) ?? true
  }
  if (!visit(view.root, new Set())) return { ok: false, reason: `a spec has no cycle, at most ${maxDepth} levels, and at most ${maxNodes} rendered elements.` }
  return { ok: true, spec: { root: view.root, elements: Object.fromEntries(parsed) } }
}

/** Returns the checked copy of a spec, or `undefined` when {@link checkConsoleViewSpec} refuses it. */
export function parseConsoleViewSpec(value: unknown, components?: readonly ConsoleViewSpecComponent[]): ConsoleViewSpec | undefined {
  const checked = checkConsoleViewSpec(value, components)
  return checked.ok ? checked.spec : undefined
}
