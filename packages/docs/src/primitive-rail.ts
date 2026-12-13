import { PrimitiveRailItem as RailItem, type PrimitiveRailItemSlots } from "@vite-hub/ui/primitive-rail"
import { defineComponent, h, type Component, type PropType } from "vue"
import { PrimitiveIcon, type PrimitiveIconName } from "./components/primitive-icon.ts"

export { PrimitiveRail, PrimitiveRailGroup, type PrimitiveRailSlotProps } from "@vite-hub/ui/primitive-rail"
export { isPrimitiveIconName, PrimitiveIcon, primitiveIconNames, resolvePrimitiveIconName, type PrimitiveIconName } from "./components/primitive-icon.ts"

export const PrimitiveRailItem = defineComponent({
  name: "PrimitiveRailItem",
  props: {
    as: {
      default: "button",
      // SAFETY: Vue's runtime constructors are paired with the element name or component union.
      type: [String, Object, Function] as PropType<string | Component>,
    },
    /** Marks the item as the current page with `aria-current="page"`. */
    current: Boolean,
    icon: {
      required: false,
      // SAFETY: Vue's runtime String constructor is paired with the closed icon name union.
      type: String as PropType<PrimitiveIconName>,
    },
    label: { required: true, type: String },
  },
  setup(props, { slots }) {
    return () => h(RailItem, { current: props.current, label: props.label }, {
      default: () => slots.default?.() ?? (props.icon ? [h(PrimitiveIcon, { name: props.icon })] : []),
      ...(slots.label ? { label: slots.label } : {}),
      render: ({ props: attributes, children }) => [
        typeof props.as === "string"
          ? h(props.as, { type: props.as === "button" ? "button" : undefined, ...attributes }, children)
          : h(props.as, attributes, { default: () => children }),
      ],
    } satisfies PrimitiveRailItemSlots)
  },
})
