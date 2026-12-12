import { Renderer, JSONUIProvider, type ComponentRegistry } from "@json-render/vue";
import { capabilityInspectionSpecComponents, type ConsoleViewSpec, parseConsoleViewSpec } from "@vite-hub/internal/console-view-spec";
import { isRecord } from "@vite-hub/internal/object";
import { catalogComponent, consoleViewRegistry, fitsConsoleView } from "../console-view-spec.ts";
import { type ComponentOptionsMixin, computed, type DefineComponent, defineComponent, h, ref, watch, type PropType } from "vue";
import { invocationActivities, invocationToolUsage } from "./internal/invocation-activity.ts";
import { payloadText } from "../../client/format.js";
import { renderToolList } from "./internal/tool-list.ts";
import type { AgentInvocationView } from "./types.ts";

/** An inspection can show the tools that the Invocation recorded. */
export function capabilityInspectionSpec(value: unknown): ConsoleViewSpec | undefined {
  return parseConsoleViewSpec(value, capabilityInspectionSpecComponents);
}

function safeInspectionState(value: unknown): Record<string, unknown> | undefined {
  const text = payloadText(value);
  try {
    const state: unknown = JSON.parse(text);
    return isRecord(state) ? state : undefined;
  } catch { return undefined; }
}

type AgentCapabilityInspectorPropOptions = {
  invocation: { type: PropType<AgentInvocationView>; required: true };
};

type AgentCapabilityInspectorEmits = {
  selectActivity: (id: string) => boolean;
};

const agentCapabilityInspector = defineComponent({
  name: "AgentCapabilityInspector",
  emits: {
    selectActivity: (id: string) => Boolean(id),
  },
  props: {
    // SAFETY: The public Invocation view is the same serialized contract used by AgentInvocationInspector.
    invocation: { type: Object as PropType<AgentInvocationView>, required: true },
  },
  setup(props, { emit }) {
    const selectedId = ref<string>();
    const calls = computed(() => Object.fromEntries(invocationToolUsage(props.invocation)));
    function selectTool(name: string) {
      const call = invocationActivities(props.invocation).find(activity => activity.attributes["tool.name"] === name);
      if (call) emit("selectActivity", call.id);
    }
    const capabilities = computed(() => props.invocation.configuration?.capabilities ?? []);
    const selected = computed(() => capabilities.value.find(capability => capability.id === selectedId.value) ?? capabilities.value[0]);
    const tools = computed(() => props.invocation.configuration?.tools?.filter(tool => tool.capabilityId === selected.value?.id) ?? []);
    const safeState = computed(() => safeInspectionState(selected.value?.inspection?.state));
    const spec = computed(() => {
      const view = capabilityInspectionSpec(selected.value?.inspection?.view);
      return view && safeState.value && fitsConsoleView(view, safeState.value) ? view : undefined;
    });
    watch(() => props.invocation.id, () => { selectedId.value = undefined; });
    const registry: ComponentRegistry = {
      ...consoleViewRegistry,
      Tools: catalogComponent(props => {
        const names = Array.isArray(props.names) ? props.names : undefined;
        const selectedTools = tools.value.filter(tool =>
          (!Object.hasOwn(props, "names") || names?.includes(tool.name))
          && (!Object.hasOwn(props, "mcpServer") || typeof props.mcpServer === "string" && tool.mcp?.server === props.mcpServer));
        return selectedTools.length ? renderToolList(selectedTools, calls.value, selectTool) : h("p", { class: "vh-capability-inspector__empty" }, "No tool contracts recorded.");
      }),
    };
    return () => h("div", { class: "vh-capability-inspector" }, [
      props.invocation.configuration?.truncated ? h("p", { role: "status" }, "Captured configuration was truncated. Some capabilities or contracts may be missing.") : null,
      capabilities.value.length ? h("nav", { class: "vh-capability-inspector__navigation", "aria-label": "Capabilities" }, capabilities.value.map(capability => h("button", {
        type: "button",
        "aria-pressed": selected.value?.id === capability.id,
        onClick: () => { selectedId.value = capability.id; },
      }, capability.inspection?.label ?? capability.id))) : h("p", { class: "vh-capability-inspector__empty" }, "No capabilities recorded for this Invocation."),
      selected.value ? h("div", { class: "vh-capability-inspector__content", key: `${props.invocation.id}:${selected.value.id}` }, [
        h("h2", selected.value.inspection?.label ?? selected.value.id),
        selected.value.inspection?.truncated ? h("p", { role: "status" }, "Capability inspection was truncated. Some recorded data is missing.") : null,
        selected.value.inspection?.label && selected.value.inspection.label !== selected.value.id ? h("code", selected.value.id) : null,
        spec.value && safeState.value !== undefined
          ? h(JSONUIProvider, { registry, initialState: safeState.value }, { default: () => h(Renderer, { spec: spec.value, registry }) })
          : [
              selected.value.inspection && (!selected.value.inspection.state || selected.value.inspection.view) ? h("p", { class: "vh-capability-inspector__empty" }, selected.value.inspection.view && !spec.value
                ? "This view is unavailable. Recorded tools and data are shown below."
                : "Inspection data was not recorded. Configuration capture may be disabled for this run.") : null,
              tools.value.length ? renderToolList(tools.value, calls.value, selectTool) : null,
              selected.value.inspection?.state ? h("pre", payloadText(selected.value.inspection.state)) : null,
              selected.value.metadata ? h("details", [h("summary", "Configuration"), h("pre", payloadText(selected.value.metadata))]) : null,
              !tools.value.length && !selected.value.metadata && !selected.value.inspection ? h("p", "No tools or configuration recorded.") : null,
            ],
      ]) : null,
    ]);
  },
});

export const AgentCapabilityInspector: DefineComponent<AgentCapabilityInspectorPropOptions, {}, {}, {}, {}, ComponentOptionsMixin, ComponentOptionsMixin, AgentCapabilityInspectorEmits> = agentCapabilityInspector;
