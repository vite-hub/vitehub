import { defineComponent, h, type SlotsType, type VNode } from "vue";

export type PrimitiveRailLayoutProps = Record<never, never>;
export interface PrimitiveRailLayoutSlots {
  rail?: () => VNode[];
  sidebar?: () => VNode[];
  default?: () => VNode[];
}

/** Keep the app rail and the section sidebar in place while the page scrolls. */
export const PrimitiveRailLayout = defineComponent({
  name: "PrimitiveRailLayout",
  // SAFETY: Vue uses Object as the runtime slots marker.
  slots: Object as SlotsType<PrimitiveRailLayoutSlots>,
  setup(_props, { slots }) {
    return () => h("div", { "data-slot": "primitive-rail-layout", class: "vh-rail-layout" }, [
      slots.rail?.(),
      slots.sidebar ? h("div", { "data-slot": "primitive-rail-layout-sidebar", class: "vh-rail-layout__sidebar" }, slots.sidebar()) : null,
      h("div", { "data-slot": "primitive-rail-layout-content", class: "vh-rail-layout__content" }, slots.default?.()),
    ]);
  },
});
