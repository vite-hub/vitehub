import { markdownTemplateErrorDiagnostics as diagnostics } from "./error-diagnostics.ts"
import { resolveAttributes } from "comark/render"
import type { NodeRenderData } from "comark/render"

function pathValue(value: unknown, parts: string[]): { value: unknown } | undefined {
  if (!parts.length) return { value }
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined
  for (let length = parts.length; length > 0; length--) {
    const key = parts.slice(0, length).join(".")
    if (!Object.hasOwn(value, key)) continue
    const resolved = pathValue(Reflect.get(value, key), parts.slice(length))
    if (resolved !== undefined) return resolved
  }
  return undefined
}

const jsonLiteralStartPattern = /^\s*(?:["[{\d-]|(?:true|false|null)(?:\s|$))/

export function isJsonLiteral(value: string): boolean {
  if (value === "true" || value === "false" || value === "null") return true
  if (!jsonLiteralStartPattern.test(value)) return false
  try {
    JSON.parse(value)
    return true
  }
  catch {
    return false
  }
}

function bindingRoot(value: string): string | undefined {
  return isJsonLiteral(value) ? undefined : value.split(".", 1)[0]
}

const bindingRoots: ReadonlySet<string> = new Set(["data", "frontmatter", "meta", "props"])

/** Rejects a bound path that starts with no known name, such as `{{ name }}` from templates before `data.` paths. `inScope` accepts the item names of the enclosing `::each` blocks. */
export function assertBindingRoot(value: string, inScope: (root: string) => boolean = () => false): void {
  const root = bindingRoot(value)
  if (root !== undefined && !bindingRoots.has(root) && !inScope(root)) throw diagnostics.MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA({ path: value })
}

export function isBindingRoot(name: string): boolean {
  return bindingRoots.has(name)
}

export function renderDataScope(renderData: NodeRenderData): (root: string) => boolean {
  return root => Object.hasOwn(renderData, root)
}

export function resolveTemplateAttributes(
  attributes: Record<string, unknown>,
  renderData: NodeRenderData,
): Record<string, unknown> {
  const rewritten: Record<string, unknown> = {}
  const inScope = renderDataScope(renderData)
  for (const [key, value] of Object.entries(attributes)) {
    if (!key.startsWith(":") || typeof value !== "string") {
      rewritten[key] = value
      continue
    }
    if (isJsonLiteral(value)) {
      rewritten[key] = value
      continue
    }
    assertBindingRoot(value, inScope)
    const resolved = pathValue(renderData, value.split("."))?.value
    rewritten[key] = typeof resolved === "string" ? JSON.stringify(resolved) : resolved
  }
  return resolveAttributes(rewritten, renderData, { parseJson: true })
}

export function resolveTemplateBinding(attributes: Record<string, unknown>, renderData: NodeRenderData, prop = "value"): unknown {
  const boundKey = `:${prop}`
  const raw = attributes[boundKey]
  if ((prop === "value" || prop === "markdown") && typeof raw === "string" && !isJsonLiteral(raw)) {
    let hasOtherBinding = false
    for (const key in attributes) {
      if (key !== boundKey && key.charCodeAt(0) === 58) {
        hasOtherBinding = true
        break
      }
    }
    if (!hasOtherBinding) {
      assertBindingRoot(raw, renderDataScope(renderData))
      const resolved = pathValue(renderData, raw.split("."))?.value
      if (resolved === undefined || resolved === null) {
        throw diagnostics.MARKDOWN_TEMPLATE_R0017({ message: `[vitehub] Markdown template binding "${raw}" is not defined.` })
      }
      if (typeof resolved !== "object" && typeof resolved !== "function") return resolved
    }
  }
  const props = resolveTemplateAttributes(attributes, renderData)
  if (props[prop] === undefined || props[prop] === null) {
    throw diagnostics.MARKDOWN_TEMPLATE_R0017({ message: `[vitehub] Markdown template binding "${String(attributes[boundKey] ?? prop)}" is not defined.` })
  }
  return props[prop]
}

export function resolveScalarTemplateBinding(attributes: Record<string, unknown>, renderData: NodeRenderData, prop = "value"): string {
  return requireScalar(resolveTemplateBinding(attributes, renderData, prop), String(attributes[`:${prop}`] ?? prop))
}

function requireScalar(value: unknown, path: string): string {
  if (value === undefined || value === null) {
    throw diagnostics.MARKDOWN_TEMPLATE_R0017({ message: `[vitehub] Markdown template binding "${path}" is not defined.` })
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value)
  throw diagnostics.MARKDOWN_TEMPLATE_R0018({ message: `[vitehub] Markdown template binding "${path}" must resolve to a scalar value.` })
}

/** Resolves and validates bound scalar attributes before Comark serializes a tag. */
export function resolveScalarTemplateAttributes(attributes: Record<string, unknown>, renderData: NodeRenderData): Record<string, unknown> {
  const props = resolveTemplateAttributes(attributes, renderData)
  for (const key of Object.keys(attributes)) {
    if (key.startsWith(":")) requireScalar(props[key.slice(1)], String(attributes[key]))
  }
  return props
}

export function snapshotTemplateData<T>(value: T, seen = new WeakMap<object, object>()): T {
  if (!value || (typeof value !== "object" && typeof value !== "function")) return value
  // SAFETY: every value inserted into `seen` is the clone of the corresponding input object.
  if (seen.has(value)) return seen.get(value) as T
  if (Array.isArray(value)) {
    const copy: unknown[] = []
    copy.length = value.length
    seen.set(value, copy)
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor && "value" in descriptor) {
        const entry = descriptor.value
        const snapshot = !entry || (typeof entry !== "object" && typeof entry !== "function")
          ? entry
          : snapshotTemplateData(entry, seen)
        if (key === "__proto__") Object.defineProperty(copy, key, { configurable: true, enumerable: true, value: snapshot, writable: true })
        else Reflect.set(copy, key, snapshot)
        continue
      }
      let resolved: unknown
      let loaded = false
      Object.defineProperty(copy, key, {
        configurable: true,
        enumerable: true,
        get() {
          if (!loaded) {
            resolved = snapshotTemplateData(Reflect.get(value, key), seen)
            loaded = true
          }
          return resolved
        },
      })
    }
    // SAFETY: `copy` mirrors the input array's own enumerable elements and length and is returned as T.
    return copy as T
  }
  const copy: Record<PropertyKey, unknown> = Object.create(null)
  seen.set(value, copy)
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor && "value" in descriptor) {
      const entry = descriptor.value
      if (!entry || (typeof entry !== "object" && typeof entry !== "function")) {
        copy[key] = entry
        continue
      }
      let resolved: unknown
      let loaded = false
      Object.defineProperty(copy, key, {
        configurable: true,
        enumerable: true,
        get() {
          if (!loaded) {
            resolved = snapshotTemplateData(entry, seen)
            loaded = true
          }
          return resolved
        },
      })
      continue
    }
    let resolved: unknown
    let loaded = false
    Object.defineProperty(copy, key, {
      configurable: true,
      enumerable: true,
      get() {
        if (!loaded) {
          resolved = snapshotTemplateData(Reflect.get(value, key), seen)
          loaded = true
        }
        return resolved
      },
    })
  }
  // SAFETY: `copy` mirrors the input's enumerable data shape and is returned as the same generic type.
  return copy as T
}
