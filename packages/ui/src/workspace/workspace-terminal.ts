import { defineComponent, h, onBeforeUnmount, onMounted, type PropType, ref, watch } from "vue";

type Terminal = import("@xterm/xterm").Terminal;

/** Output chunks, optionally carrying the number of characters evicted from the start of a stream. The optional end counts all characters including evictions. */
export type WorkspaceTerminalOutput = readonly string[] & { readonly offset?: number, readonly end?: number };

let colorProbe: CanvasRenderingContext2D | null | undefined;

function toHex(color: string) {
  colorProbe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!colorProbe) return color;
  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillStyle = "transparent";
  colorProbe.fillStyle = color;
  colorProbe.fillRect(0, 0, 1, 1);
  const bytes = colorProbe.getImageData(0, 0, 1, 1).data;
  if (bytes[3] === 0) return color;
  return `#${Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

function cssColor(element: HTMLElement, name: string) {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  return value ? toHex(value) : undefined;
}

function terminalTheme(element: HTMLElement) {
  const error = cssColor(element, "--vh-text-error") ?? cssColor(element, "--vh-error");
  const success = cssColor(element, "--vh-text-success") ?? cssColor(element, "--vh-success");
  const warning = cssColor(element, "--vh-text-warning") ?? cssColor(element, "--vh-warning");
  const info = cssColor(element, "--vh-text-info") ?? cssColor(element, "--vh-info");
  const muted = cssColor(element, "--vh-muted");
  const highlighted = cssColor(element, "--vh-highlighted");
  return {
    background: cssColor(element, "--vh-ws-terminal-bg"),
    black: cssColor(element, "--vh-dimmed"),
    blue: info,
    brightBlack: muted,
    brightBlue: info,
    brightCyan: info,
    brightGreen: success,
    brightMagenta: highlighted,
    brightRed: error,
    brightWhite: highlighted,
    brightYellow: warning,
    cursor: cssColor(element, "--vh-ws-terminal-fg"),
    cyan: info,
    foreground: cssColor(element, "--vh-ws-terminal-fg"),
    green: success,
    magenta: highlighted,
    red: error,
    selectionBackground: cssColor(element, "--vh-ws-code-selection"),
    white: cssColor(element, "--vh-text"),
    yellow: warning,
  };
}

/** An xterm.js terminal that shows output chunks, such as `workspace.logs`. xterm loads when the terminal mounts. */
export const WorkspaceTerminal = defineComponent({
  name: "WorkspaceTerminal",
  props: {
    /** Output chunks in order. An `offset` preserves incremental writes when old chunks are evicted. Ordinary arrays clear the terminal when replaced. */
    output: { default: () => [], type: Array as PropType<WorkspaceTerminalOutput> },
    label: { default: "Terminal output", type: String },
  },
  emits: {
    /** Keys that the reader types, for the stdin of a process. */
    input: (data: string) => typeof data === "string",
  },
  setup(props, { emit, expose }) {
    const host = ref<HTMLElement | null>(null);
    let terminal: Terminal | undefined;
    const written: string[] = [];
    let writtenOffset = 0;
    let cursor: number | undefined;
    let observer: ResizeObserver | undefined;
    let themeObserver: MutationObserver | undefined;
    let disposed = false;

    function resetState() {
      written.length = 0;
      writtenOffset = 0;
      cursor = undefined;
    }

    function write(output: WorkspaceTerminalOutput) {
      if (!terminal) return;
      const offset = output.offset;
      if (offset === undefined) {
        let continues = cursor === undefined && output.length >= written.length;
        for (let i = 0; continues && i < written.length; i++) continues = written[i] === output[i];
        if (!continues) {
          terminal.reset();
          resetState();
        }
        for (let i = written.length; i < output.length; i++) {
          const chunk = output[i]!;
          terminal.write(chunk);
          written.push(chunk);
        }
        return;
      }

      let end = output.end;
      if (end === undefined) {
        end = offset;
        for (let i = 0; i < output.length; i++) end += output[i]!.length;
      }
      if (written.length || (cursor !== undefined && (cursor > end || offset < writtenOffset))) {
        terminal.reset();
        resetState();
      }
      let remaining = end - Math.max(offset, cursor ?? offset);
      let start = output.length;
      while (remaining > 0 && start > 0) remaining -= output[--start]!.length;
      for (let i = start; i < output.length; i++) {
        const chunk = output[i]!;
        if (chunk.length) terminal.write(i === start && remaining < 0 ? chunk.slice(-remaining) : chunk);
      }
      cursor = end;
      writtenOffset = offset;
    }

    onMounted(async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      const element = host.value;
      if (disposed || !element) return;
      const fit = new FitAddon();
      terminal = new Terminal({
        convertEol: true,
        cursorBlink: false,
        disableStdin: false,
        fontFamily: getComputedStyle(element).getPropertyValue("--vh-ws-font-mono").trim() || "ui-monospace, monospace",
        fontSize: 12,
        lineHeight: 1.4,
        minimumContrastRatio: 4.5,
        scrollback: 5000,
        theme: terminalTheme(element),
      });
      terminal.loadAddon(fit);
      terminal.open(element);
      terminal.textarea?.setAttribute("aria-label", props.label);
      terminal.onData(data => emit("input", data));
      observer = new ResizeObserver(() => {
        if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
      });
      observer.observe(element);
      themeObserver = new MutationObserver(() => {
        if (terminal) terminal.options.theme = terminalTheme(element);
      });
      themeObserver.observe(document.documentElement, { attributeFilter: ["class", "data-theme"] });
      write(props.output);
    });
    watch(() => props.output, write);
    onBeforeUnmount(() => {
      disposed = true;
      observer?.disconnect();
      themeObserver?.disconnect();
      terminal?.dispose();
    });
    expose({ clear: () => { terminal?.reset(); resetState(); } });

    return () => h("div", { class: "vh-ws-terminal", ref: host });
  },
});
