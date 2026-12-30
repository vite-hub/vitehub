/**
 * PagePill groups page actions and keeps the optional tab attached to the bar.
 * The app owns the active tool and can position the bar in its own dock.
 */
import { defineComponent, h, type SlotsType, type VNode } from "vue";

export interface PagePillProps {
  label: string;
}

export interface PagePillSlots {
  default?: () => VNode[];
  tab?: () => VNode[];
}

export const PagePill = defineComponent({
  name: "PagePill",
  props: { label: { type: String, required: true } },
  // SAFETY: Vue uses Object as the runtime marker for the two action slots.
  slots: Object as SlotsType<PagePillSlots>,
  setup(props, { slots }) {
    return () => h("div", { "data-slot": "page-pill", role: "group", "aria-label": props.label }, [
      slots.default?.(),
      slots.tab && h("div", { "data-slot": "page-pill-tab" }, slots.tab()),
    ]);
  },
});
