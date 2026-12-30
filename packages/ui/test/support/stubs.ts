import { Editor, type EditorOptions } from "@tiptap/vue-3";
import { onTestFinished, vi } from "vitest";
import { defineComponent, h, ref, type PropType, type Ref } from "vue";
import type { ChoicesInputSource, ChoicesInputState } from "../../src/headless/choices-input.ts";
import type { WorkspaceSlotProps } from "../../src/workspace/workspace.ts";

export interface StubMenuItem {
  label: string;
  type?: string;
  checked?: boolean;
  description?: string;
  disabled?: boolean;
  onSelect?: () => void;
}

export interface StubTabItem {
  label: string;
  value: string;
  badge?: string | number;
}

export const ButtonStub = defineComponent({
  props: { disabled: Boolean, label: { default: undefined, type: String } },
  setup: (props, { attrs, slots }) => () => h("button", {
    ...attrs,
    disabled: props.disabled || Boolean(attrs.disabled),
    type: "button",
  }, [slots.leading?.(), slots.default?.() ?? props.label ?? (typeof attrs.label === "string" ? attrs.label : undefined)]),
});

export function createDropdownMenuStub(showDescription = false) {
  return defineComponent({
    props: { items: { required: true, type: Array as PropType<StubMenuItem[][]> } },
    setup: (props, { slots }) => () => h("div", { class: "menu" }, [
      slots.default?.(),
      ...props.items.map((group) => h("div", { role: "group" }, group.map((item) => item.type === "label"
        ? h("h4", item.label)
        : h("button", {
            "aria-checked": String(Boolean(item.checked)),
            "data-item": item.label,
            disabled: item.disabled,
            role: "menuitemcheckbox",
            type: "button",
            onClick: item.onSelect,
          }, [item.label, showDescription && item.description ? h("small", item.description) : null])))),
    ]),
  });
}

export const DropdownMenuStub = createDropdownMenuStub();

export const TabsStub = defineComponent({
  props: { items: { required: true, type: Array as PropType<StubTabItem[]> }, modelValue: { default: undefined, type: String } },
  emits: ["update:modelValue"],
  setup: (props, { emit }) => () => h("div", { role: "tablist" }, props.items.map((item) =>
    h("button", {
      "aria-selected": String(item.value === props.modelValue),
      role: "tab",
      type: "button",
      onClick: () => emit("update:modelValue", item.value),
    }, [item.label, item.badge === undefined ? null : ` ${item.badge}`]))),
});

export const ModalStub = defineComponent({
  props: { open: Boolean, title: { default: undefined, type: String } },
  setup: (props, { slots }) => () => props.open
    ? h("div", { role: "dialog" }, [h("h2", props.title), slots.body?.({}), slots.footer?.({})])
    : null,
});

export const IconStub = defineComponent({
  props: { name: String },
  setup: (props) => () => h("span", props.name ? { "data-icon": props.name } : undefined),
});

export const EditorPartStub = defineComponent({
  props: { editor: Object, items: Array, layout: String },
  setup: () => () => null,
});

export function workspaceGlobal(stubs: Record<string, unknown> = {}) {
  return {
    stubs: {
      ViteHubButton: ButtonStub,
      ViteHubDropdownMenu: DropdownMenuStub,
      ViteHubIcon: IconStub,
      ViteHubModal: ModalStub,
      ViteHubTabs: TabsStub,
      WorkspaceEditor: true,
      WorkspaceFileTree: true,
      ...stubs,
    },
  };
}

export function editorGlobal(stubs: Record<string, unknown> = {}) {
  return {
    stubs: {
      EditorDragHandle: EditorPartStub,
      EditorSuggestionMenu: EditorPartStub,
      EditorToolbar: EditorPartStub,
      ...stubs,
    },
  };
}

export function captureWorkspaceSlot() {
  const box: { context?: WorkspaceSlotProps } = {};
  return {
    box,
    slot: (props: WorkspaceSlotProps) => {
      box.context = props;
      return [];
    },
  };
}

export function previewHandshake(frame: HTMLIFrameElement, origin: string): Promise<unknown> {
  const { port1, port2 } = new MessageChannel();
  const received = new Promise((resolve) => {
    port1.onmessage = ({ data }) => resolve(data.state);
  });
  window.dispatchEvent(new MessageEvent("message", {
    data: { type: "vitehub:preview", initial: true },
    origin,
    ports: [port2],
    source: frame.contentWindow,
  }));
  return received.finally(() => port1.close());
}

export function createTestEditor(options: Partial<EditorOptions> = {}): Editor {
  const editor = new Editor(options);
  onTestFinished(() => {
    editor.destroy();
  });
  return editor;
}

export function createChoicesSource(initial: ChoicesInputState = "idle") {
  const status = ref<ChoicesInputState>(initial);
  const error = ref<Error>();
  const text = ref("");
  return {
    abort: vi.fn(() => {
      status.value = "idle";
    }),
    clear: vi.fn(() => {
      text.value = "";
      error.value = undefined;
      status.value = "idle";
    }),
    error,
    status,
    submit: vi.fn(async () => {}),
    text,
  } satisfies ChoicesInputSource & { text: Ref<string> };
}
