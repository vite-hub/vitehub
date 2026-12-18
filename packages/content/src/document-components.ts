import { isRecord } from "@vite-hub/internal/object"
import * as v from "valibot"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { DocumentComponent, DocumentComponentMediaProp, DocumentComponentProp } from "./documents.ts"

const componentPattern = v.object({
  label: v.optional(v.string()),
  description: v.optional(v.string()),
  template: v.optional(v.string()),
  slots: v.optional(v.record(v.string(), v.string())),
  children: v.optional(v.record(v.string(), v.object({ required: v.optional(v.boolean()) }))),
  content: v.optional(v.record(v.string(), v.object({
    from: v.picklist(["heading", "paragraph", "list", "quote"]),
    index: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    required: v.optional(v.boolean()),
    unwrap: v.optional(v.boolean()),
  }))),
})

const propHints = v.object({
  description: v.optional(v.string()),
  options: v.optional(v.array(v.string())),
  format: v.optional(v.picklist(["url", "id", "reference"])),
})

const componentTag = /^[a-z][a-z0-9-]*$/
const componentPropTypes: ReadonlyArray<DocumentComponentProp["type"]> = ["string", "number", "boolean", "json", "image", "file"]

function isComponentPropType(value: unknown): value is DocumentComponentProp["type"] {
  return componentPropTypes.some(type => type === value)
}

export function documentComponents(helper: "documents" | "singleton", path: string, components: unknown): Record<string, DocumentComponent> {
  const where = `${helper}(${JSON.stringify(path)}) components`
  if (!isRecord(components)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where} must be a record of component definitions keyed by tag, such as { alert: {} }.` })
  const result: Record<string, DocumentComponent> = {}
  for (const [tag, value] of Object.entries(components)) {
    if (!componentTag.test(tag)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}: ${JSON.stringify(tag)} must be a lowercase Comark tag, such as alert or call-out.` })
    if (!isRecord(value)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag} must be an object, such as { kind: 'block' }.` })
    const { kind, props } = value
    if (kind !== undefined && kind !== "block" && kind !== "inline") throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.kind must be 'block' or 'inline'.` })
    const pattern = v.safeParse(componentPattern, value)
    if (!pattern.success) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.${v.getDotPath(pattern.issues[0])} ${pattern.issues[0].message}` })
    const component: DocumentComponent = { kind: kind === "inline" ? "inline" : "block", ...pattern.output }
    if (props !== undefined) {
      if (!isRecord(props)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props must be a record such as { type: { type: 'string' } }.` })
      component.props = {}
      for (const [name, prop] of Object.entries(props)) {
        if (!isRecord(prop) || !isComponentPropType(prop.type)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.type must be string, number, boolean, json, image, or file.` })
        const { type, default: fallback, store } = prop
        if (type === "image" || type === "file") {
          const entry: DocumentComponentMediaProp = { type }
          if (store !== undefined) {
            if (String(store) !== store || !store) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.store must be a Blob Store name, such as 'media'.` })
            entry.store = store
          }
          if (fallback !== undefined) {
            if (String(fallback) !== fallback) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.default must be a string, such as a Blob pathname.` })
            entry.default = fallback
          }
          component.props[name] = entry
          continue
        }
        if (store !== undefined) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.store needs type 'image' or 'file'.` })
        const hints = v.safeParse(propHints, prop)
        if (!hints.success) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.${v.getDotPath(hints.issues[0])} ${hints.issues[0].message}` })
        const entry: DocumentComponentProp = { type, ...hints.output }
        if (fallback !== undefined) entry.default = JSON.parse(JSON.stringify(fallback))
        component.props[name] = entry
      }
    }
    result[tag] = component
  }
  return result
}
