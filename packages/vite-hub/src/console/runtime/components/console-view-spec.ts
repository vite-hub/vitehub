/*
 * The Console owns these components. A validated view can only read its state and render text.
 * Bindings and repeat paths use JSON Render's lookup rules. The inspector adds its own Tools component.
 */
import { getByPath } from "@json-render/core"
import { type ComponentRegistry, type ComponentRenderProps } from "@json-render/vue"
import { type Component, defineComponent, h, type PropType, type VNodeChild } from "vue"

import type { ConsoleViewSpec } from "@vite-hub/internal/console-view-spec"

export { capabilityInspectionSpecComponents, type ConsoleViewSpec, parseConsoleViewSpec } from "@vite-hub/internal/console-view-spec"
export { isRecord } from "@vite-hub/internal/object"

/** Limit the expanded view as well as the static tree. Repeat paths always start at the root of the state. */
export function fitsConsoleView(spec: ConsoleViewSpec, state: Record<string, unknown>): boolean {
  let remaining = 512
  function visit(id: string, copies: number): boolean {
    remaining -= copies
    if (remaining < 0) return false
    const { children, repeat } = spec.elements[id]!
    if (repeat) {
      const items = getByPath(state, repeat.statePath)
      if (!Array.isArray(items) || !items.length) return true
      copies *= items.length
      if (!children?.length) remaining -= copies
    }
    return remaining >= 0 && (children?.every(child => visit(child, copies)) ?? true)
  }
  return visit(spec.root, 1)
}

function display(value: unknown): string {
  if (value === undefined || value === null) return "Not recorded"
  return typeof value === "string" ? value : JSON.stringify(value, null, 2)
}

/** The renderer supplies read-only props and the rendered children of each element. */
export function catalogComponent(render: (props: Record<string, unknown>, children: VNodeChild) => VNodeChild): Component {
  return defineComponent({
    inheritAttrs: false,
    props: {
      // SAFETY: JSON Render supplies the validated element and resolves its read-only bindings.
      element: { type: Object as PropType<ComponentRenderProps["element"]>, required: true },
    },
    setup(props, { slots }) {
      return () => render(props.element.props, slots.default?.())
    },
  })
}

/** The components shared by operation details and capability inspections. */
export const consoleViewRegistry: ComponentRegistry = {
  Stack: catalogComponent((_props, children) => h("div", { class: "flex flex-col gap-2 wrap-anywhere" }, [children])),
  Section: catalogComponent((props, children) => h("section", { class: "wrap-anywhere not-first:mt-3 not-first:border-t not-first:border-default not-first:pt-3" }, [
    h("h3", { class: "mb-2 font-semibold text-highlighted" }, display(props.title)), children,
  ])),
  Text: catalogComponent(props => props.text == null ? null : h("p", { class: "wrap-anywhere whitespace-pre-wrap" }, display(props.text))),
  KeyValue: catalogComponent(props => h("dl", { class: "mb-1.5 grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] gap-x-3 gap-y-1 wrap-anywhere" }, [
    h("dt", { class: "text-muted" }, display(props.label)), h("dd", { class: "whitespace-pre-wrap" }, display(props.value)),
  ])),
}
