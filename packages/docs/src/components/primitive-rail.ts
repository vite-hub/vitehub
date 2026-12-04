import {
  computed,
  defineComponent,
  getCurrentInstance,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type Component,
  type PropType,
  type SlotsType,
  type VNode,
} from "vue";
import { PrimitiveIcon, type PrimitiveIconName } from "./primitive-icon.ts";

/** Props of every rail slot. `expanded` is true while the rail shows its labels, for example to turn off tooltips. */
export interface PrimitiveRailSlotProps {
  expanded: boolean;
}

type PrimitiveRailSlot = (props: PrimitiveRailSlotProps) => VNode[];

const hoverIntentDelay = 200;

/**
 * The narrow icon rail that ViteHub docs and the Console show at the left edge.
 * It always takes 3.5rem of the layout. On hover or keyboard focus, its surface expands over the next element to show the labels.
 * A selected item closes it until the pointer leaves the rail, so the page that the item opens is not covered.
 */
export const PrimitiveRail = defineComponent({
  name: "PrimitiveRail",
  props: {
    /** Accessible name of the navigation landmark. */
    label: { required: true, type: String },
  },
  // SAFETY: Vue uses Object as its runtime slots marker. Each slot receives the shared expanded boolean.
  slots: Object as SlotsType<{ default?: PrimitiveRailSlot; footer?: PrimitiveRailSlot; header?: PrimitiveRailSlot }>,
  setup(props, { slots }) {
    const hovered = ref(false);
    const focused = ref(false);
    const dismissed = ref(false);
    const selected = ref<Element>();
    const root = ref<HTMLElement>();
    const expanded = computed(() => (hovered.value || focused.value) && !dismissed.value && !selected.value);
    let intent: ReturnType<typeof setTimeout> | undefined;

    const cancelIntent = () => {
      clearTimeout(intent);
      intent = undefined;
    };
    const release = () => {
      if (!hovered.value && !focused.value) dismissed.value = false;
    };

    function onPointerenter(event: PointerEvent): void {
      if (event.pointerType === "touch" || !globalThis.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return;
      cancelIntent();
      intent = setTimeout(() => {
        intent = undefined;
        hovered.value = true;
      }, hoverIntentDelay);
    }

    function onPointerleave(): void {
      cancelIntent();
      hovered.value = false;
      selected.value = undefined;
      release();
    }

    function onClick(event: MouseEvent): void {
      const item = event.target instanceof Element ? event.target.closest(".vh-primitive-rail__item") : null;
      if (!item || !root.value?.contains(item) || item.matches("[aria-haspopup]")) return;
      cancelIntent();
      selected.value = item;
    }

    function dismissForMenu(event: Event): void {
      if (!(event.target instanceof Element) || !root.value?.contains(event.target) || !event.target.closest("[aria-haspopup]")) return;
      cancelIntent();
      dismissed.value = true;
    }

    function onFocusin(event: FocusEvent): void {
      focused.value = event.target instanceof Element && event.target.matches(":focus-visible");
      if (focused.value && event.target !== selected.value) selected.value = undefined;
    }

    function onFocusout(event: FocusEvent): void {
      const rail = event.currentTarget;
      if (rail instanceof Element && event.relatedTarget instanceof Node && rail.contains(event.relatedTarget)) return;
      focused.value = false;
      if (!hovered.value) selected.value = undefined;
      release();
    }

    function onKeydown(event: KeyboardEvent): void {
      if (["Enter", " ", "ArrowDown"].includes(event.key)) dismissForMenu(event);
      else if (event.key === "Escape" && expanded.value) {
        cancelIntent();
        dismissed.value = true;
      }
    }

    onMounted(() => document.addEventListener("keydown", onKeydown));
    onBeforeUnmount(() => {
      cancelIntent();
      document.removeEventListener("keydown", onKeydown);
    });

    return () => {
      const slotProps: PrimitiveRailSlotProps = { expanded: expanded.value };
      return h(
        "nav",
        {
          "aria-label": props.label,
          class: "vh-primitive-rail",
          "data-dismissed": dismissed.value ? "" : undefined,
          "data-expanded": expanded.value ? "" : undefined,
          onClick,
          onFocusin,
          onFocusout,
          onPointerdown: dismissForMenu,
          onPointerenter,
          onPointerleave,
          ref: root,
        },
        h("div", { class: "vh-primitive-rail__surface" }, [
          slots.header ? h("div", { class: "vh-primitive-rail__header" }, slots.header(slotProps)) : null,
          h("div", { class: "vh-primitive-rail__body" }, slots.default?.(slotProps)),
          slots.footer ? h("div", { class: "vh-primitive-rail__footer" }, slots.footer(slotProps)) : null,
        ]),
      );
    };
  },
});

function revealInRail(item: Element): void {
  const body = item.closest(".vh-primitive-rail__body");
  if (!body) return;
  const itemBox = item.getBoundingClientRect();
  const bodyBox = body.getBoundingClientRect();
  if (itemBox.top < bodyBox.top) body.scrollTop -= bodyBox.top - itemBox.top;
  else if (itemBox.bottom > bodyBox.bottom) body.scrollTop += itemBox.bottom - bodyBox.bottom;
}

/** A group of rail items. A short rule separates consecutive groups. */
export const PrimitiveRailGroup = defineComponent({
  name: "PrimitiveRailGroup",
  setup(_props, { slots }) {
    return () => h("div", { class: "vh-primitive-rail__group" }, slots.default?.());
  },
});

/**
 * One rail target: a square icon that becomes a labeled row when the rail expands. It renders a button by default.
 * Pass a link component in `as` and its props, such as `to`, as attributes.
 * The default slot replaces the primitive icon, for example with a host icon component. The icon is decorative.
 * The `label` slot replaces the visible label, for example to add a badge. `label` stays the accessible name.
 */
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
    /** Visible label and accessible name. The label shows when the rail expands. */
    label: { required: true, type: String },
  },
  setup(props, { slots }) {
    const instance = getCurrentInstance();
    const revealIfCurrent = () => {
      const element: unknown = instance?.proxy?.$el;
      if (props.current && typeof globalThis.Element === "function" && element instanceof Element) revealInRail(element);
    };
    onMounted(revealIfCurrent);
    watch(() => props.current, revealIfCurrent, { flush: "post" });

    const content = () => [
      h("span", { "aria-hidden": "true", class: "vh-primitive-rail__icon" }, slots.default?.() ?? (props.icon ? [h(PrimitiveIcon, { name: props.icon })] : [])),
      h("span", { class: "vh-primitive-rail__label" }, slots.label?.() ?? props.label),
    ];
    return () => {
      const attributes = {
        "aria-current": props.current ? "page" : undefined,
        "aria-label": props.label,
        class: "vh-primitive-rail__item",
      };
      return typeof props.as === "string"
        ? h(props.as, { ...attributes, type: props.as === "button" ? "button" : undefined }, content())
        : h(props.as, attributes, { default: content });
    };
  },
});
