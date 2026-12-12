import { cloneVNode, computed, defineComponent, h, type PropType, ref, Teleport, useId, watch } from "vue";
import type { CommentThreadMenuItem } from "../components/comment-thread.ts";
import { icons } from "virtual:vitehub-ui-icons";


/** The icons of the parts, as SVG elements built from path data. An icon runtime would weigh more. */
export const ViteHubIcon = defineComponent({
  name: "ViteHubIcon",
  inheritAttrs: false,
  props: { name: { default: "", type: String } },
  setup(props, { attrs }) {
    return () => {
      const parts = icons[props.name];
      if (!parts) return h("span", { ...attrs, "aria-hidden": "true", "data-slot": "standalone-icon" });
      return h("svg", { ...attrs, "aria-hidden": "true", "data-slot": "standalone-icon", fill: "none", viewBox: "0 0 24 24" }, parts.map(([tag, shape]) => h(tag, shape)));
    };
  },
});

/** The button of the parts, with the props that the comment parts use: a label, an icon, a link, a color, a variant, a size, and a loading state. */
export const ViteHubButton = defineComponent({
  name: "ViteHubButton",
  inheritAttrs: false,
  props: {
    color: { default: "primary", type: String },
    disabled: { default: false, type: Boolean },
    icon: { type: String },
    label: { type: String },
    loading: { default: false, type: Boolean },
    size: { default: "md", type: String },
    square: { default: false, type: Boolean },
    to: { type: String },
    type: { default: "button", type: String },
    variant: { default: "solid", type: String },
  },
  setup(props, { attrs, slots }) {
    return () => {
      const shared = {
        ...attrs,
        "aria-busy": props.loading ? "true" : undefined,
        "data-color": props.color,
        "data-size": props.size,
        "data-square": props.square || (!props.label && !slots.default) ? "true" : undefined,
        "data-variant": props.variant,
        "data-standalone-button": "",
      };
      const content = [props.icon ? h(ViteHubIcon, { name: props.icon }) : null, props.label ? h("span", props.label) : null, slots.default?.()];
      if (props.to) return h("a", { ...shared, href: props.to }, content);
      return h("button", { ...shared, disabled: props.disabled || props.loading, type: props.type }, content);
    };
  },
});

/** The grouped actions of a comment thread. The popover stays in the trigger's shadow root. */
export const ViteHubDropdownMenu = defineComponent({
  name: "ViteHubDropdownMenu",
  inheritAttrs: false,
  props: {
    items: { required: true, type: Array as PropType<CommentThreadMenuItem[][]> },
    ui: { required: true, type: Object as PropType<{ content: string }> },
  },
  setup(props, { slots }) {
    const id = useId();
    const menu = ref<HTMLElement>();
    const open = ref(false);
    let last = false;
    const buttons = () => Array.from(menu.value!.querySelectorAll("button"));
    const trigger = () => menu.value!.previousElementSibling!;
    function close() {
      menu.value!.hidePopover();
      const button = trigger();
      if (button instanceof HTMLElement) button.focus({ preventScroll: true });
    }
    function onToggle(event: ToggleEvent) {
      open.value = event.newState === "open";
      if (!open.value) return;
      const panel = menu.value!;
      const rect = trigger().getBoundingClientRect();
      const below = rect.bottom + 8;
      const above = rect.top - panel.offsetHeight - 8;
      const limit = innerHeight - panel.offsetHeight - 8;
      panel.style.top = `${below > limit && above >= 8 ? above : Math.min(below, limit)}px`;
      panel.style.left = `${Math.max(8, rect.right - panel.offsetWidth)}px`;
      buttons().at(last ? -1 : 0)?.focus();
      last = false;
    }
    function onKeydown(event: KeyboardEvent) {
      const entries = buttons();
      const index = entries.findIndex(item => item === event.target);
      switch (event.key) {
        case "ArrowDown": entries[(index + 1) % entries.length]?.focus(); break;
        case "ArrowUp": entries.at(index - 1)?.focus(); break;
        case "Home": entries[0]?.focus(); break;
        case "End": entries.at(-1)?.focus(); break;
        case "Escape": close(); break;
        case "Tab": close(); return;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    }
    function entry(item: CommentThreadMenuItem) {
      return h("button", {
        role: "menuitem",
        tabindex: -1,
        type: "button",
        onClick() {
          close();
          return item.onSelect();
        },
      }, [item.icon ? h(ViteHubIcon, { name: item.icon }) : null, item.label]);
    }
    return () => [
      cloneVNode(slots.default!()[0]!, {
        "aria-expanded": open.value,
        "aria-haspopup": "menu",
        popovertarget: id,
        onKeydown(event: KeyboardEvent) {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          last = event.key === "ArrowUp";
          menu.value!.showPopover();
        },
      }),
      h("div", { class: props.ui.content, id, onKeydown, onToggle, popover: "auto", ref: menu, role: "menu" },
        props.items.map(group => h("div", { role: "group" }, group.map(entry))),
      ),
    ];
  },
});

function modalRoot(trigger: HTMLElement): HTMLElement {
  const root = trigger.getRootNode();
  // SAFETY: Teleport inserts with `insertBefore`, which a shadow root has like an element.
  return root instanceof ShadowRoot ? root as unknown as HTMLElement : trigger.ownerDocument.body;
}

/**
 * A dialog opened by `open` or the default slot. It stays in the same root to keep shadow styles.
 * Escape, a click on the backdrop, and the `content` slot's `close` request dismissal.
 */
export const ViteHubModal = defineComponent({
  name: "ViteHubModal",
  inheritAttrs: false,
  props: {
    open: { default: undefined, type: Boolean },
    title: { type: String },
    ui: { default: () => ({}), type: Object as PropType<{ overlay?: string, content?: string }> },
  },
  emits: { "update:open": (_open: boolean) => true },
  setup(props, { emit, slots }) {
    const inner = ref(false);
    const open = computed(() => props.open ?? inner.value);
    const anchor = ref<HTMLElement | null>(null);
    const dialog = ref<HTMLElement | null>(null);
    let returnFocus: HTMLElement | undefined;
    const setOpen = (value: boolean) => {
      inner.value = value;
      emit("update:open", value);
    };
    const close = () => setOpen(false);
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !open.value) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    watch(dialog, (element) => {
      if (element) {
        const root = element.getRootNode();
        const active = root instanceof ShadowRoot ? root.activeElement : element.ownerDocument.activeElement;
        returnFocus = anchor.value?.querySelector<HTMLElement>("button, a") ?? (active instanceof HTMLElement ? active : undefined);
        (element.querySelector<HTMLElement>("a[href], button:not([disabled])") ?? element).focus();
      } else {
        returnFocus?.focus({ preventScroll: true });
        returnFocus = undefined;
      }
    }, { flush: "post" });
    return () => {
      const ui = props.ui;
      return [
        h("span", { "data-slot": slots.default ? "standalone-modal-trigger" : undefined, hidden: !slots.default, onClick: () => setOpen(true), ref: anchor }, slots.default?.()),
        open.value && anchor.value
          ? h(Teleport, { to: modalRoot(anchor.value) },
              h("div", { class: ui.overlay, "data-slot": "standalone-modal", onClick: (event: MouseEvent) => event.target === event.currentTarget && close() },
                h("div", { "aria-label": props.title, "aria-modal": "true", class: ui.content, onKeydown, ref: dialog, role: "dialog", tabindex: -1 }, slots.content?.({ close }))))
          : null,
      ];
    };
  },
});

export const ViteHubTooltip = defineComponent({
  name: "ViteHubTooltip",
  inheritAttrs: false,
  props: { text: String },
  setup(props, { slots }) {
    return () => (slots.default?.() ?? []).map(trigger => cloneVNode(trigger, { title: props.text }));
  },
});
