import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch, type PropType } from "vue";
import { DeviceFrame, type DeviceFramePreset, type DeviceFrameSize } from "../components/device-frame.ts";
import { icon, type WorkspaceIconName } from "./icons.ts";
import { ViteHubButton, ViteHubInput } from "../ui-sdk/components.ts";

function join(base: string, path: string) {
  try {
    return new URL(path || "/", base).href;
  }
  catch {
    return base;
  }
}

export function previewScript(withState: boolean) {
  return `(() => {
  if (window.top === window) return;
  const { port1: port, port2 } = new MessageChannel();
  const navigation = window.navigation;
  const report = () => port.postMessage({
    type: "location",
    path: location.pathname + location.search + location.hash,
    back: navigation ? navigation.canGoBack : true,
    forward: navigation ? navigation.canGoForward : true,
  });
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      report();
      return result;
    };
  }
  addEventListener("popstate", report);
  addEventListener("hashchange", report);
  const initial = ${withState} ? Promise.withResolvers() : undefined;
  if (initial) window.vitehubPreviewState = initial.promise;
  port.onmessage = ({ data }) => {
    if (data?.type === "initial") initial?.resolve(data.state);
    else if (data === "back") history.back();
    else if (data === "forward") history.forward();
    else if (data === "reload") location.reload();
  };
  window.top.postMessage({ type: "vitehub:preview", initial: !!initial }, "*", [port2]);
  report();
})();`;
}

/**
 * Runs first in every HTML page of the preview: pass it to `useWebContainer({ previewScript })`. The preview is
 * cross-origin, so the page around it cannot read its address or its history. This script sends the page address to
 * `WorkspacePreview` through a `MessagePort`, and goes Back, Forward, or reloads when the preview asks. A page that runs
 * in its own tab does nothing.
 */
export const workspacePreviewScript = previewScript(false);

interface PreviewLocation {
  path: string;
  back: boolean;
  forward: boolean;
}

function readLocation(data: unknown): PreviewLocation | undefined {
  if (!data || typeof data !== "object") return undefined;
  const { type, path, back, forward } = data as Record<string, unknown>;
  if (type !== "location" || typeof path !== "string") return undefined;
  return { path, back: back === true, forward: forward === true };
}

function isInside(source: MessageEventSource | null, frame: Window | null | undefined): boolean {
  let current: unknown = source;
  for (let depth = 0; frame && current && typeof current === "object" && depth < 8; depth++) {
    if (current === frame) return true;
    const parent: unknown = Reflect.get(current, "parent");
    if (parent === current) return false;
    current = parent;
  }
  return false;
}

/** The widths that the device switch offers. Desktop fills the pane. */
export type WorkspacePreviewDevice = "desktop" | "tablet" | "phone";

const devices: { id: WorkspacePreviewDevice, label: string, icon: WorkspaceIconName }[] = [
  { id: "desktop", label: "Desktop", icon: "monitor" },
  { id: "tablet", label: "Tablet", icon: "tablet" },
  { id: "phone", label: "Phone", icon: "smartphone" },
];
const presets: readonly DeviceFramePreset[] = [
  { id: "tablet", label: "Tablet", kind: "tablet", width: 768, height: 1024 },
  { id: "phone", label: "Phone", kind: "phone", width: 390, height: 844 },
];
const storageKey = "vitehub:workspace-preview:device";

function sizeOf(device: WorkspacePreviewDevice): DeviceFrameSize {
  const preset = presets.find(item => item.id === device) ?? presets[0]!;
  return { on: device !== "desktop", id: preset.id, width: preset.width, height: preset.height, zoom: null };
}

function storedDevice(): WorkspacePreviewDevice {
  if (typeof localStorage === "undefined") return "desktop";
  try {
    const value = localStorage.getItem(storageKey);
    return devices.find(item => item.id === value)?.id ?? "desktop";
  }
  catch {
    return "desktop";
  }
}

/**
 * The preview of the dev server, in a browser frame: Back, Forward, Reload, the address of the page, a device width
 * switch, and Open in new tab. The page cannot `fetch()` the WebContainer preview origin, so an iframe is the only way
 * to show it. Back, Forward, and an address that follows links in the app need `workspacePreviewScript` in the
 * WebContainer. Without it, the bar shows the path that it opened.
 */
export const WorkspacePreview = defineComponent({
  name: "WorkspacePreview",
  props: {
    /** The preview URL, such as `workspace.previewUrl`. Unset until the dev server is ready. */
    url: { default: undefined, type: String },
    initialState: { default: undefined, type: String },
    /** The path that the frame opens. Use `v-model:path`. */
    path: { default: "/", type: String },
    title: { default: "App preview", type: String },
    /** The width of the page. Use `v-model:device`. Defaults to the last width that the reader picked. */
    device: { default: undefined, type: String as PropType<WorkspacePreviewDevice> },
  },
  emits: {
    initialStateSent: () => true,
    "update:path": (path: string) => typeof path === "string",
    "update:device": (device: WorkspacePreviewDevice) => typeof device === "string",
  },
  setup(props, { emit, expose, slots }) {
    const inputId = useId();
    const reloads = ref(0);
    const src = computed(() => props.url ? join(props.url, props.path) : undefined);

    const live = shallowRef<PreviewLocation>();
    const port = shallowRef<MessagePort>();
    let initialState = props.initialState;
    let appWindow: Window | undefined;
    const frame = ref<HTMLIFrameElement>();
    const current = computed(() => live.value?.path ?? props.path);
    const draft = ref(current.value);
    watch(current, (path) => { draft.value = path; });
    watch(() => `${src.value}#${reloads.value}`, () => {
      live.value = undefined;
      port.value?.close();
      port.value = undefined;
      appWindow = undefined;
    });

    function onMessage(event: MessageEvent) {
      const data: unknown = event.data;
      if (!data || typeof data !== "object" || Reflect.get(data, "type") !== "vitehub:preview") return;
      const next = event.ports[0];
      if (!next || !isInside(event.source, frame.value?.contentWindow)) return;
      if (appWindow && event.source !== appWindow && !isInside(appWindow, event.source as Window)) {
        next.close();
        return;
      }
      appWindow = event.source as Window;
      port.value?.close();
      live.value = undefined;
      port.value = next;
      if (Reflect.get(data, "initial")) {
        const trusted = event.source === frame.value?.contentWindow && props.url && new URL(props.url).origin === event.origin;
        next.postMessage({ type: "initial", state: trusted ? initialState : undefined });
        if (trusted && initialState !== undefined) {
          initialState = undefined;
          emit("initialStateSent");
        }
      }
      next.onmessage = (message) => {
        const location = readLocation(message.data);
        if (port.value === next && location) live.value = location;
      };
    }
    onMounted(() => window.addEventListener("message", onMessage));
    onBeforeUnmount(() => {
      window.removeEventListener("message", onMessage);
      port.value?.close();
    });

    function go() {
      const path = draft.value.startsWith("/") ? draft.value : `/${draft.value}`;
      draft.value = path;
      if (path === props.path) reloads.value++;
      else emit("update:path", path);
    }
    function reload() {
      if (port.value) port.value.postMessage("reload");
      else reloads.value++;
    }
    const step = (direction: "back" | "forward") => port.value?.postMessage(direction);
    expose({ reload });

    const picked = ref<WorkspacePreviewDevice>(props.device ?? "desktop");
    const size = ref<DeviceFrameSize>(sizeOf(picked.value));
    function show(device: WorkspacePreviewDevice) {
      picked.value = device;
      size.value = sizeOf(device);
    }
    onMounted(() => { if (!props.device) show(storedDevice()); });
    watch(() => props.device, (device) => { if (device && device !== picked.value) show(device); });
    function pick(device: WorkspacePreviewDevice) {
      show(device);
      try {
        localStorage.setItem(storageKey, device);
      }
      catch {
        // Storage can be full or blocked; the switch keeps working without it.
      }
      emit("update:device", device);
    }

    const button = (name: WorkspaceIconName, label: string, title: string, disabled: boolean, onClick: () => void) =>
      h(ViteHubButton, { "aria-label": label, color: "neutral", disabled, size: "sm", square: true, title, variant: "ghost", onClick }, { leading: () => icon(name) });

    return () => {
      const connected = !!port.value && !!src.value;
      return h("div", { class: "vh-ws-preview", "data-device": picked.value }, [
        h("form", {
          class: "vh-ws-preview-bar",
          onSubmit(event: Event) {
            event.preventDefault();
            go();
          },
        }, [
          button("arrow-left", "Go back", "Back", !connected || !live.value?.back, () => step("back")),
          button("arrow-right", "Go forward", "Forward", !connected || !live.value?.forward, () => step("forward")),
          button("rotate-cw", "Reload preview", "Reload", !src.value, reload),
          h("label", { class: "vh-ws-sr-only", for: inputId }, "Preview path"),
          h(ViteHubInput, {
            autocapitalize: "off",
            autocomplete: "off",
            class: "vh-ws-preview-path",
            disabled: !src.value,
            id: inputId,
            modelValue: draft.value,
            size: "sm",
            spellcheck: false,
            "onUpdate:modelValue": (value: string | number) => { draft.value = String(value); },
          }),
          h("div", { "aria-label": "Device width", class: "vh-ws-preview-devices", role: "group" }, devices.map(device =>
            h(ViteHubButton, {
              "aria-label": device.label,
              "aria-pressed": picked.value === device.id ? "true" : "false",
              color: "neutral",
              key: device.id,
              size: "sm",
              square: true,
              title: device.id === "desktop" ? device.label : `${device.label}, ${sizeOf(device.id).width} pixels wide`,
              variant: "ghost",
              onClick: () => pick(device.id),
            }, { leading: () => icon(device.icon) }))),
          h(ViteHubButton, {
            "aria-disabled": src.value ? undefined : "true",
            "aria-label": "Open preview in a new tab",
            color: "neutral",
            disabled: !src.value,
            rel: "noopener",
            size: "sm",
            square: true,
            target: "_blank",
            title: "Open in new tab",
            to: props.url ? join(props.url, current.value) : undefined,
            variant: "ghost",
          }, { leading: () => icon("external-link") }),
        ]),
        src.value
          ? h(DeviceFrame, {
              breakpoints: [],
              insetBottom: 16,
              modelValue: size.value,
              presets,
              "onUpdate:modelValue": (next: DeviceFrameSize) => { size.value = next; },
            }, { toolbar: () => [], default: () => h("iframe", {
              allow: "cross-origin-isolated; clipboard-read; clipboard-write",
              class: "vh-ws-preview-frame",
              key: `${src.value}#${reloads.value}`,
              ref: frame,
              src: src.value,
              title: props.title,
            }) })
          : h("div", { class: "vh-ws-empty" }, slots.empty?.() ?? [
              h("p", { class: "vh-ws-empty-title" }, "No preview yet"),
              h("p", { class: "vh-ws-muted" }, "The preview opens here when the dev server is ready."),
            ]),
      ]);
    };
  },
});
