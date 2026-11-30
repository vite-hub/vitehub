import { defineComponent, h, isVNode, type VNode } from "vue"

function textOf(children: unknown): string {
  if (typeof children === "string") return children
  if (Array.isArray(children)) return children.map(textOf).join("")
  if (isVNode(children)) return textOf(children.children)
  return ""
}

function labelOf(nodes: unknown): string | undefined {
  if (!Array.isArray(nodes)) return undefined
  for (const node of nodes) {
    if (!isVNode(node)) continue
    if ((node as VNode).props?.["data-slot"] === "label") return textOf(node.children)
    const nested = labelOf(node.children)
    if (nested !== undefined) return nested
  }
  return undefined
}

export const ButtonStub = defineComponent({
  name: "Button",
  inheritAttrs: false,
  props: { disabled: Boolean },
  setup(props, { attrs, slots }) {
    return () => {
      const children = slots.default?.() ?? []
      return h("button", { type: "button", ...attrs, "data-label": labelOf(children), disabled: props.disabled }, children)
    }
  },
})

export function buttonLabel(button: { querySelector(selector: string): { textContent: string | null } | null }): string | null {
  return button.querySelector("[data-slot=label]")?.textContent ?? null
}
