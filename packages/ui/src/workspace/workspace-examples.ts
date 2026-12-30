import { computed, defineComponent, h, type PropType } from "vue";
import { changedFiles, groupExamples, type WorkspaceExample } from "../internal/workspace-core.ts";
import { ViteHubButton, ViteHubDropdownMenu } from "../ui-sdk/components.ts";

export { changedFiles, groupExamples, type WorkspaceExample };

/**
 * The examples menu of the workspace bar. The button shows the open example. The menu lists the examples under their
 * group headings and checks the open one. The arrow keys move, a typed letter jumps to an example, and Enter opens it.
 * It does not open the example itself: it emits `update:modelValue`, so the page can ask before it replaces edits.
 */
export const WorkspaceExamples = defineComponent({
  name: "WorkspaceExamples",
  props: {
    examples: { required: true, type: Array as PropType<readonly WorkspaceExample[]> },
    modelValue: { default: undefined, type: [String, null] as PropType<string | null> },
    label: { default: "Example", type: String },
  },
  emits: {
    "update:modelValue": (id: string) => typeof id === "string",
  },
  setup(props, { emit }) {
    const current = computed(() => props.modelValue === null ? undefined : props.examples.find(example => example.id === props.modelValue) ?? props.examples[0]);
    const items = computed(() => groupExamples(props.examples).map(({ examples, group }) => [
      ...group ? [{ label: group, type: "label" as const }] : [],
      ...examples.map(example => ({
        checked: example.id === current.value?.id,
        description: example.description,
        label: example.label,
        onSelect: () => { if (example.id !== current.value?.id) emit("update:modelValue", example.id); },
        type: "checkbox" as const,
      })),
    ]));
    return () => h(ViteHubDropdownMenu, {
      content: { align: "start", sideOffset: 6 },
      items: items.value,
      ui: { content: "vh-ws-examples-menu" },
    }, () => h(ViteHubButton, {
      "aria-label": props.modelValue === null ? `Choose ${props.label.toLowerCase()}` : `${props.label}: ${current.value?.label ?? "none"}`,
      class: "vh-ws-bar-button vh-ws-examples-button",
      color: "neutral",
      trailingIcon: "i-lucide-chevron-down",
      variant: "ghost",
    }, () => [h("span", { class: "vh-ws-muted" }, props.label), h("span", { class: "vh-ws-examples-current" }, current.value?.label)]));
  },
});
