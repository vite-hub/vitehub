import {
  computed,
  defineComponent,
  h,
  inject,
  nextTick,
  onBeforeUnmount,
  onBeforeUpdate,
  onMounted,
  provide,
  ref,
  shallowRef,
  Teleport,
  useModel,
  watch,
  type ComputedRef,
  type InjectionKey,
  type Ref,
  type SlotsType,
  type VNode,
} from "vue";

export interface PrimitiveRailLayoutProps {
  drawer?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  closeLabel?: string;
}
export interface PrimitiveRailLayoutEmits { "update:open": [open: boolean] }
export interface PrimitiveRailLayoutSlots {
  rail?: () => VNode[];
  sidebar?: () => VNode[];
  default?: () => VNode[];
}
export type PrimitiveRailSidebarProps = Record<never, never>;
export interface PrimitiveRailSidebarSlots { default?: () => VNode[] }

/** What a rail layout shares with the rail and the pages in it. */
export interface PrimitiveRailLayoutContext {
  /** True while the layout has a sidebar. A rail that can stay open reads it to go back to its icons. */
  sidebar: ComputedRef<boolean>;
  /** True while the sidebar shows over the page and not in a column. */
  drawer: ComputedRef<boolean>;
  /** The drawer is open. Set it from the button that opens the sidebar. */
  open: Ref<boolean>;
}

interface PrimitiveRailLayoutState extends PrimitiveRailLayoutContext {
  hold: () => () => void;
  region: Ref<HTMLElement | undefined>;
}

const layoutKey: InjectionKey<PrimitiveRailLayoutState> = Symbol("PrimitiveRailLayout");
const current = "[aria-current='page'], [aria-current='true']";
const focusable = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** The rail layout around the caller, or `undefined` outside one. Call it in `setup`. */
export function usePrimitiveRailLayout(): PrimitiveRailLayoutContext | undefined {
  return inject(layoutKey, undefined);
}

/**
 * The layout of an app with two rails: the app rail, the sidebar of the current section, and the page.
 * The rail and the sidebar stay in place while the page scrolls.
 * The sidebar comes from the `sidebar` slot, or from a `PrimitiveRailSidebar` in the page.
 * With `drawer`, the sidebar leaves its column. When `open` is true it shows over the page, beside the rail.
 */
export const PrimitiveRailLayout = defineComponent({
  name: "PrimitiveRailLayout",
  emits: { "update:open": (open: boolean) => typeof open === "boolean" },
  props: {
    /** Show the sidebar over the page and not in a column. Bind it to the breakpoint of the app. */
    drawer: Boolean,
    /** Bind with v-model:open to open the sidebar of a drawer layout from a button. */
    open: { type: Boolean, default: undefined },
    /** Open the sidebar of a drawer layout at the start when `open` is not bound. */
    defaultOpen: Boolean,
    /** Accessible name of the control over the page that closes the sidebar of a drawer layout. */
    closeLabel: { type: String, default: "Close" },
  },
  // SAFETY: Vue uses Object as the runtime slots marker.
  slots: Object as SlotsType<PrimitiveRailLayoutSlots>,
  setup(props, { slots }) {
    const initialOpen = props.defaultOpen;
    const open = useModel(props, "open", { get: value => value ?? initialOpen });
    const held = ref(0);
    const region = shallowRef<HTMLElement>();
    const slotted = ref(Boolean(slots.sidebar));
    onBeforeUpdate(() => { slotted.value = Boolean(slots.sidebar); });
    const sidebar = computed(() => slotted.value || held.value > 0);
    const drawer = computed(() => props.drawer);
    const shown = computed(() => drawer.value && open.value && sidebar.value);
    let opener: Element | null = null;

    provide(layoutKey, {
      drawer,
      hold() {
        held.value++;
        return () => { held.value--; };
      },
      open,
      region,
      sidebar,
    });

    function onKeydown(event: KeyboardEvent): void {
      if (event.key === "Escape" && shown.value && !event.defaultPrevented) open.value = false;
    }
    onMounted(() => window.addEventListener("keydown", onKeydown));
    onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));

    watch(shown, async (value) => {
      if (value) {
        opener = document.activeElement;
        await nextTick();
        (region.value?.querySelector<HTMLElement>(current) ?? region.value?.querySelector<HTMLElement>(focusable))?.focus();
        return;
      }
      const active = document.activeElement;
      if (opener instanceof HTMLElement && opener.isConnected && (!active || active === document.body || region.value?.contains(active))) opener.focus();
      opener = null;
    }, { flush: "post" });

    return () => h("div", {
      "data-slot": "primitive-rail-layout",
      class: "vh-rail-layout",
      "data-drawer": drawer.value ? "" : undefined,
      "data-open": shown.value ? "" : undefined,
      "data-sidebar": sidebar.value ? "" : undefined,
    }, [
      slots.rail?.(),
      sidebar.value
        ? h("div", { "data-slot": "primitive-rail-layout-sidebar", class: "vh-rail-layout__sidebar", ref: region }, slots.sidebar?.())
        : null,
      shown.value ? h("button", { "data-slot": "primitive-rail-layout-scrim", class: "vh-rail-layout__scrim", type: "button", "aria-label": props.closeLabel, onClick: () => { open.value = false; } }) : null,
      h("div", { "data-slot": "primitive-rail-layout-content", class: "vh-rail-layout__content", inert: shown.value || undefined }, slots.default?.()),
    ]);
  },
});

/**
 * The sidebar of one page of a rail layout. Put it in the page: its content shows in the sidebar of the layout,
 * and the layout has a sidebar while it is mounted. Outside a layout, the content stays where the component is.
 * The root takes no space in the page.
 */
export const PrimitiveRailSidebar = defineComponent({
  name: "PrimitiveRailSidebar",
  // SAFETY: Vue reads Object as a slots marker. The type names only the default slot that moves to the layout.
  slots: Object as SlotsType<PrimitiveRailSidebarSlots>,
  setup(_props, { slots }) {
    const layout = inject(layoutKey, undefined);
    if (layout) onBeforeUnmount(layout.hold());
    return () => h("div", { "data-slot": "primitive-rail-sidebar" }, [
      h(Teleport, { to: layout?.region.value ?? "body", disabled: !layout?.region.value }, slots.default?.() ?? []),
    ]);
  },
});
