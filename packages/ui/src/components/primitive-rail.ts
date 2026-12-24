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
  type ComputedRef,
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
  pinned?: boolean;
  collapsed?: boolean;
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
const railItem = ".vh-primitive-rail__item";

export interface PrimitiveRailExpansionOptions {
  /** CSS selector of one rail item. A click on an item closes the rail until the pointer leaves. */
  item: string;
  /** Return true while the rail must not expand, for example while it shows in a drawer. */
  disabled?: () => boolean;
}

export interface PrimitiveRailExpansion {
  /** True while the rail shows its labels over the page. */
  expanded: ComputedRef<boolean>;
  /** True after Escape or an open menu closed the rail. It clears when the pointer and the focus leave. */
  dismissed: ComputedRef<boolean>;
  /** Listeners for the element that holds the rail. */
  events: {
    onClick: (event: MouseEvent) => void;
    onFocusin: (event: FocusEvent) => void;
    onFocusout: (event: FocusEvent) => void;
    onKeydown: (event: KeyboardEvent) => void;
    onPointerdown: (event: Event) => void;
    onPointerenter: (event: PointerEvent) => void;
    onPointerleave: () => void;
  };
  /** Collapse the rail and forget the pointer and the focus, for example when the rail changes to a drawer. */
  reset: () => void;
}

/**
 * When a collapsed rail expands: the pointer stays on it for 200ms, or a key moves the focus into it.
 * A selected item, Escape, and a menu that opens from the rail close it. `PrimitiveRail` uses it.
 * A rail with its own markup, such as the Console sidebar, binds `events` to its root to behave the same way.
 * Call it in `setup`.
 */
export function usePrimitiveRailExpansion(options: PrimitiveRailExpansionOptions): PrimitiveRailExpansion {
  const hovered = ref(false);
  const focused = ref(false);
  const dismissed = ref(false);
  const selected = ref<Element>();
  const disabled = () => options.disabled?.() ?? false;
  const expanded = computed(() => !disabled() && (hovered.value || focused.value) && !dismissed.value && !selected.value);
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
    const item = event.target instanceof Element ? event.target.closest(options.item) : null;
    if (disabled() || !item || !(event.currentTarget instanceof Element) || !event.currentTarget.contains(item) || item.matches("[aria-haspopup]")) return;
    cancelIntent();
    selected.value = item;
  }

  function dismissForMenu(event: Event): void {
    if (!(event.target instanceof Element) || !event.target.closest("[aria-haspopup]")) return;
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
    if (event.key !== "Escape" || !expanded.value) return;
    cancelIntent();
    dismissed.value = true;
  }

  function onMenuKeydown(event: KeyboardEvent): void {
    if (["Enter", " ", "ArrowDown"].includes(event.key)) dismissForMenu(event);
  }

  onMounted(() => document.addEventListener("keydown", onKeydown));
  onBeforeUnmount(() => {
    cancelIntent();
    document.removeEventListener("keydown", onKeydown);
  });

  return {
    dismissed: computed(() => dismissed.value),
    events: { onClick, onFocusin, onFocusout, onKeydown: onMenuKeydown, onPointerdown: dismissForMenu, onPointerenter, onPointerleave },
    expanded,
    reset() {
      focused.value = false;
      onPointerleave();
    },
  };
}

/**
 * The narrow icon rail that ViteHub docs and the Console show at the left edge.
 * Inline, it takes 3.5rem of the layout. On hover or keyboard focus, its surface expands over the next element to show the labels.
 * The surface is a motion panel, so where the motion layer runs it springs to its new width, as the Console sidebar does.
 * A selected item closes it until the pointer leaves the rail, so the page that the item opens is not covered.
 * With `pinned`, the rail takes its expanded width in the layout and keeps its labels open.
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
    /** Keep the labels open in a column of their own. Hover and focus then change nothing. */
    pinned: Boolean,
    /** Keep the rail on its icons. Hover and keyboard focus do not expand it. */
    collapsed: Boolean,
  },
  // SAFETY: Vue uses Object as its runtime slots marker. Each slot receives the shared expanded boolean.
  slots: Object as SlotsType<PrimitiveRailSlots>,
  setup(props, { attrs, slots }) {
    const initialOpen = props.defaultOpen;
    const open = useModel(props, "open", { get: value => value ?? initialOpen });
    const expansion = usePrimitiveRailExpansion({ item: railItem, disabled: () => props.drawer || props.collapsed || props.pinned });
    const expanded = computed(() => props.drawer || props.pinned || expansion.expanded.value);

    function closeDrawer(event: MouseEvent): void {
      const item = event.target instanceof Element ? event.target.closest(railItem) : null;
      if (item && !item.matches("[aria-haspopup]")) open.value = false;
    }

    watch(() => props.drawer, drawer => {
      expansion.reset();
      if (!drawer) open.value = false;
    });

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
        "data-dismissed": expansion.dismissed.value ? "" : undefined,
        "data-expanded": expanded.value ? "" : undefined,
        "data-pinned": props.pinned && !props.drawer ? "" : undefined,
        ...(props.drawer ? { onClick: closeDrawer } : expansion.events),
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
