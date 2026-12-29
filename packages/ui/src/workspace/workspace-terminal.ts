import { defineComponent, h, onBeforeUnmount, onMounted, type PropType, ref, watch } from "vue";

type Terminal = import("@xterm/xterm").Terminal;

/** Output chunks, optionally carrying the number of characters evicted from the start of a stream. */
export type WorkspaceTerminalOutput = readonly string[] & { readonly offset?: number };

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
    let written: WorkspaceTerminalOutput = [];
    let writtenOffset: number | undefined;
    let writtenCount = 0;
    let writtenEnd = 0;
    let firstChunk: string | undefined;
    let midChunk: string | undefined;
    let lastChunk: string | undefined;
    let cursor: number | undefined;
    let observer: ResizeObserver | undefined;
    let themeObserver: MutationObserver | undefined;
    let disposed = false;

    function resetState() {
      written = [];
      writtenOffset = undefined;
      writtenCount = 0;
      writtenEnd = 0;
      firstChunk = undefined;
      midChunk = undefined;
      lastChunk = undefined;
      cursor = undefined;
    }

    function remember(output: WorkspaceTerminalOutput, offset: number | undefined, end: number) {
      written = output;
      writtenOffset = offset;
      writtenCount = output.length;
      writtenEnd = end;
      firstChunk = writtenCount > 0 ? output[0] : undefined;
      midChunk = writtenCount > 2 ? output[writtenCount >> 1] : undefined;
      lastChunk = writtenCount > 0 ? output[writtenCount - 1] : undefined;
    }

    function writeOffsetSlow(output: WorkspaceTerminalOutput, offset: number) {
      let total = 0;
      for (let i = 0; i < output.length; i++) total += output[i]!.length;
      const end = offset + total;
      if ((cursor !== undefined && (cursor > end || offset < (writtenOffset ?? 0))) || (cursor === undefined && writtenCount > 0)) {
        terminal!.reset();
        cursor = undefined;
      }
      let skip = Math.max(0, (cursor ?? offset) - offset);
      for (let i = 0; i < output.length; i++) {
        const chunk = output[i]!;
        if (skip < chunk.length) terminal!.write(skip > 0 ? chunk.slice(skip) : chunk);
        skip = Math.max(0, skip - chunk.length);
      }
      cursor = end;
      remember(output, offset, end);
    }

    function write(output: WorkspaceTerminalOutput) {
      if (!terminal) return;
      const offset = output.offset;
      if (offset !== undefined) {
        if (cursor !== undefined && writtenOffset !== undefined && offset >= writtenOffset) {
          if (offset === writtenOffset) {
            if (
              output.length >= writtenCount
              && (writtenCount === 0 || (output[0] === firstChunk && output[writtenCount - 1] === lastChunk))
            ) {
              let end = writtenEnd;
              for (let i = writtenCount; i < output.length; i++) {
                const chunk = output[i]!;
                if (chunk.length > 0) terminal.write(chunk);
                end += chunk.length;
              }
              cursor = end;
              remember(output, offset, end);
              return;
            }
          }
          else if (output !== written) {
            let remaining = offset - writtenOffset;
            let evicted = 0;
            let partial = 0;
            while (evicted < writtenCount && remaining > 0) {
              const len = written[evicted]!.length;
              if (remaining >= len) {
                remaining -= len;
                evicted++;
              }
              else {
                partial = remaining;
                remaining = 0;
              }
            }
            const surviving = writtenCount - evicted;
            if (surviving === 0) {
              let end = offset;
              for (let i = 0; i < output.length; i++) {
                const chunk = output[i]!;
                if (chunk.length > 0) terminal.write(chunk);
                end += chunk.length;
              }
              cursor = end;
              remember(output, offset, end);
              return;
            }
            const expectedFirst = partial > 0 ? written[evicted]!.slice(partial) : written[evicted];
            const expectedLast = surviving === 1 && partial > 0 ? expectedFirst : lastChunk;
            if (
              output.length >= surviving
              && output[0] === expectedFirst
              && output[surviving - 1] === expectedLast
            ) {
              let end = writtenEnd;
              for (let i = surviving; i < output.length; i++) {
                const chunk = output[i]!;
                if (chunk.length > 0) terminal.write(chunk);
                end += chunk.length;
              }
              cursor = end;
              remember(output, offset, end);
              return;
            }
          }
        }
        writeOffsetSlow(output, offset);
      }
      else {
        let continues = cursor === undefined && output.length >= writtenCount;
        if (continues && writtenCount > 0) {
          if (writtenCount <= 8) {
            for (let i = 0; i < writtenCount; i++) {
              if (output[i] !== written[i]) {
                continues = false;
                break;
              }
            }
          }
          else {
            const mid = writtenCount >> 1;
            const q1 = writtenCount >> 2;
            const q3 = (writtenCount * 3) >> 2;
            continues = output[0] === firstChunk
              && output[writtenCount - 1] === lastChunk
              && output[mid] === midChunk
              && output[q1] === written[q1]
              && output[q3] === written[q3];
          }
        }
        let start = writtenCount;
        if (!continues) {
          terminal.reset();
          start = 0;
        }
        for (let i = start; i < output.length; i++) terminal.write(output[i]!);
        cursor = undefined;
        remember(output, undefined, 0);
      }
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
