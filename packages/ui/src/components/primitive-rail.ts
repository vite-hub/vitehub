import {
  computed,
  defineAsyncComponent,
  defineComponent,
  getCurrentInstance,
  h,
  mergeProps,
  onBeforeUnmount,
  onMounted,
  ref,
  useModel,
  watch,
  type SlotsType,
  type VNode,
} from "vue";


/** Props of every rail slot. `expanded` is true while the rail shows its labels, for example to turn off tooltips. */
export interface PrimitiveRailSlotProps {
  expanded: boolean;
}

export interface PrimitiveRailProps {
  label: string;
  drawer?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  closeLabel?: string;
}
export interface PrimitiveRailEmits { "update:open": [open: boolean] }
export interface PrimitiveRailItemProps { label: string; current?: boolean }
export type PrimitiveRailGroupProps = Record<never, never>;
export interface PrimitiveRailGroupSlots { default?: () => VNode[] }
export interface PrimitiveRailItemSlots {
  default?: () => VNode[];
  label?: () => VNode[];
  render?: (scope: { props: Record<string, unknown>; children: VNode[] }) => VNode[];
}
type PrimitiveRailSlot = (props: PrimitiveRailSlotProps) => VNode[];

export interface PrimitiveRailSlots {
  default?: PrimitiveRailSlot;
  footer?: PrimitiveRailSlot;
  header?: PrimitiveRailSlot;
}

const RailDrawer = defineAsyncComponent(() => import("./primitive-rail-drawer.ts"));
const hoverIntentDelay = 200;

/**
 * The narrow icon rail that ViteHub docs and the Console show at the left edge.
 * Inline, it takes 3.5rem of the layout. On hover or keyboard focus, its surface expands over the next element to show the labels.
 * The surface is a motion panel, so where the motion layer runs it springs to its new width, as the Console sidebar does.
 * A selected item closes it until the pointer leaves the rail, so the page that the item opens is not covered.
 */
export const PrimitiveRail = defineComponent({
  name: "PrimitiveRail",
  inheritAttrs: false,
  emits: { "update:open": (open: boolean) => typeof open === "boolean" },
  props: {
    /** Show the rail in a modal drawer at the app's chosen breakpoint. */
    drawer: Boolean,
    /** Start with the drawer open when the app does not control it. */
    defaultOpen: Boolean,
    /** Bind with v-model:open to control the drawer from a menu button. */
    open: { type: Boolean, default: undefined },
    /** Accessible name for the drawer close button. */
    closeLabel: { type: String, default: "Close" },
    /** Accessible name of the navigation landmark. */
    label: { required: true, type: String },
  },
  // SAFETY: Vue uses Object as its runtime slots marker. Each slot receives the shared expanded boolean.
  slots: Object as SlotsType<PrimitiveRailSlots>,
  setup(props, { attrs, slots }) {
    const initialOpen = props.defaultOpen;
    const open = useModel(props, "open", { get: value => value ?? initialOpen });
    const hovered = ref(false);
    const focused = ref(false);
    const dismissed = ref(false);
    const selected = ref<Element>();
    const root = ref<HTMLElement>();
    const expanded = computed(() => props.drawer || ((hovered.value || focused.value) && !dismissed.value && !selected.value));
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
      if (props.drawer) {
        open.value = false;
        return;
      }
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
      if (props.drawer) return;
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

    watch(() => props.drawer, drawer => {
      focused.value = false;
      onPointerleave();
      if (!drawer) open.value = false;
    });

    const inlineEvents = { onFocusin, onFocusout, onPointerdown: dismissForMenu, onPointerenter, onPointerleave };
    function surface() {
      const slotProps = { expanded: expanded.value };
      return h("div", {
        class: "vh-primitive-rail__surface",
        "data-motion-panel": props.drawer ? undefined : "",
        "data-open": expanded.value ? "" : undefined,
      }, [
        slots.header ? h("div", { class: "vh-primitive-rail__header" }, slots.header(slotProps)) : null,
        h("div", { class: "vh-primitive-rail__body" }, slots.default?.(slotProps)),
        slots.footer ? h("div", { class: "vh-primitive-rail__footer" }, slots.footer(slotProps)) : null,
      ]);
    }

    return () => {
      const navigation = mergeProps({
        "data-slot": "primitive-rail",
        "aria-label": props.label,
        class: "vh-primitive-rail",
        "data-dismissed": dismissed.value ? "" : undefined,
        "data-expanded": expanded.value ? "" : undefined,
        onClick,
        ...(props.drawer ? {} : inlineEvents),
        ref: root,
      }, attrs);
      if (!props.drawer) return h("nav", navigation, surface());
      return h(RailDrawer, {
        closeLabel: props.closeLabel,
        label: props.label,
        open: open.value,
        "onUpdate:open": (value: boolean) => { open.value = value; },
      }, () => h("nav", navigation, surface()));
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
  // SAFETY: Vue uses Object as the runtime slots marker.
  slots: Object as SlotsType<PrimitiveRailGroupSlots>,
  setup(_props, { slots }) {
    return () => h("div", { "data-slot": "primitive-rail-group", class: "vh-primitive-rail__group" }, slots.default?.());
  },
});

/**
 * One rail target: a square icon that becomes a labeled row when the rail expands. It renders a button by default.
 * The render slot receives the root attributes and children for a custom link.
 * The default slot provides the decorative icon.
 * The `label` slot replaces the visible label, for example to add a badge. `label` stays the accessible name.
 */
export const PrimitiveRailItem = defineComponent({
  name: "PrimitiveRailItem",
  inheritAttrs: false,
  // SAFETY: Vue uses Object to type the icon, label and custom render slots.
  slots: Object as SlotsType<PrimitiveRailItemSlots>,
  props: {
    /** Marks the item as the current page with `aria-current="page"`. */
    current: Boolean,
    /** Visible label and accessible name. The label shows when the rail expands. */
    label: { required: true, type: String },
  },
  setup(props, { attrs, slots }) {
    const instance = getCurrentInstance();
    const revealIfCurrent = () => {
      const element: unknown = instance?.proxy?.$el;
      if (props.current && typeof globalThis.Element === "function" && element instanceof Element) revealInRail(element);
    };
    onMounted(revealIfCurrent);
    watch(() => props.current, revealIfCurrent, { flush: "post" });

    const content = () => [
      h("span", { "aria-hidden": "true", class: "vh-primitive-rail__icon" }, slots.default?.()),
      h("span", { class: "vh-primitive-rail__label" }, slots.label?.() ?? props.label),
    ];
    return () => {
      const attributes = mergeProps({
        "data-slot": "primitive-rail-item",
        "aria-current": props.current ? "page" : undefined,
        "aria-label": props.label,
        class: "vh-primitive-rail__item",
      }, attrs);
      const children = content();
      if (slots.render) return slots.render({ props: attributes, children })[0];
      return h("button", { type: "button", ...attributes }, children);
    };
  },
});
