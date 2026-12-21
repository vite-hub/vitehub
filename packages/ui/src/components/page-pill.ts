/**
 * PagePill puts Vue actions in the page tools bar and its optional tab.
 * The page pill owns docking and folding. A shadow root keeps the page's button styles out of both rows.
 */
import { mountViteHubPagePill, viteHubPageMarkPath, viteHubPageSvgIcon } from "@vite-hub/internal/runtime/page-pill";
import { viteHubPillButtonStyles } from "@vite-hub/internal/runtime/page-tools-shared";
import { defineComponent, h, onMounted, shallowRef, type SlotsType, Teleport, useId, type VNode, watch } from "vue";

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
    const host = shallowRef<HTMLElement>();
    const pill = shallowRef<HTMLElement>();
    const name = `vitehub-page-pill-${useId()}`;

    onMounted(() => {
      const parent = host.value!.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = `${viteHubPillButtonStyles}button:disabled{opacity:.4;cursor:default}`;
      parent.append(style);
      watch(() => props.label, (label, _, cleanup) => {
        const controller = new AbortController();
        const key = `vitehub:page-pill:${label}`;
        pill.value = mountViteHubPagePill({
          name,
          parent,
          label,
          mark: viteHubPageSvgIcon("0 0 20 18", viteHubPageMarkPath, { fill: "currentColor" }),
          slots: ["actions"],
          storage: { collapsed: `${key}:collapsed`, dock: `${key}:dock` },
          signal: controller.signal,
        });
        cleanup(() => controller.abort());
      }, { immediate: true });
    });

    return () => h("div", { ref: host, "data-slot": "page-pill", style: { display: "contents" } }, pill.value
      ? [h(Teleport, { to: pill.value }, [
          h("span", { slot: "actions" }, slots.default?.()),
          slots.tab && h("span", { slot: "tab" }, slots.tab()),
        ])]
      : []);
  },
});
