/**
 * Where the guide, the code, and the output go.
 * - `side`: the code, and the output at the side.
 * - `guide-top`: the guide over the code, and the output at the side. Drag the line under the guide to resize it.
 * - `guide-side`: the guide in a column on the left, up to 360px and at most half the shell width. On the right, the
 *   output takes 40% at the top and the code sits under it.
 */
export type WorkspaceLayout = "side" | "guide-top" | "guide-side";
/** A built-in panel or the value of a panel that the page adds. */
export type WorkspaceTab = "preview" | "terminal" | "connect" | (string & {});
/** The pane that a narrow shell shows. `output` is the visible tab of the output. */
export type WorkspacePane = "guide" | "files" | "code" | "output";

/** One tab of the panel group. */
export interface WorkspaceTabItem {
  value: WorkspaceTab;
  label: string;
  /** A short count or state next to the label, such as the number of connected accounts. */
  badge?: string | number;
}

/**
 * Split sizes. `files` is the width of the files in pixels. `code` is the width of the code column in percent of the
 * shell, in `side` and `guide-top`. `guide` is the height of the guide in percent of the code column, in `guide-top`.
 */
export interface WorkspaceSplits {
  files: number;
  code: number;
  guide: number;
}

export const defaultSplits: Record<WorkspaceLayout, WorkspaceSplits> = {
  "side": { files: 224, code: 50, guide: 46 },
  "guide-top": { files: 224, code: 54, guide: 46 },
  "guide-side": { files: 224, code: 50, guide: 46 },
};

/** The smallest size, the largest size, and the step of an arrow key, by split. */
export const splitLimits: Record<keyof WorkspaceSplits, [number, number, number]> = {
  files: [120, 420, 16],
  code: [25, 75, 5],
  guide: [15, 75, 5],
};
const editorReserve = 120;
/** A shell narrower than this shows one pane at a time. */
export const compactWidth = 640;

export const builtInTabs: readonly WorkspaceTabItem[] = [
  { label: "Preview", value: "preview" },
  { label: "Terminal", value: "terminal" },
  { label: "Connect", value: "connect" },
];

/** The slots of the shell that are not the panel of a tab. */
export const layoutSlots: ReadonlySet<string> = new Set(["banner", "bar", "editor", "editor-head", "files", "guide", "overlay", "status"]);

export function clampSplit(key: keyof WorkspaceSplits, value: number): number {
  const [min, max] = splitLimits[key];
  return Math.round(Math.min(max, Math.max(min, value)));
}

/** The stored splits of a layout, or its defaults without a key, without a browser, or with a broken value. */
export function readSplits(key: string | false, layout: WorkspaceLayout): WorkspaceSplits {
  const fallback = { ...defaultSplits[layout] };
  if (!key || typeof window === "undefined") return fallback;
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (!value || typeof value !== "object") return fallback;
    for (const name of ["files", "code", "guide"] as const) {
      const size = Reflect.get(value, name);
      if (typeof size === "number" && Number.isFinite(size)) fallback[name] = clampSplit(name, size);
    }
  }
  catch {
    // A blocked or malformed localStorage keeps the default splits.
  }
  return fallback;
}

/** The splits after one of them changes. The files never get wider than `filesMax`. */
export function withSplit(splits: WorkspaceSplits, name: keyof WorkspaceSplits, value: number, filesMax: number): WorkspaceSplits {
  const size = clampSplit(name, value);
  return { ...splits, [name]: name === "files" ? Math.min(filesMax, size) : size };
}

export function writeSplits(key: string | false, splits: WorkspaceSplits): void {
  if (!key) return;
  try { window.localStorage.setItem(key, JSON.stringify(splits)); }
  catch { /* The split still applies for this page. */ }
}

/** The widest that the files can be in a code pane of `width` pixels, so the editor keeps room. */
export function filesLimit(width: number): number {
  const available = width - Math.min(editorReserve, width / 2) - 1;
  return Math.max(0, Math.min(splitLimits.files[1], Math.floor(available)));
}

/** The range of a separator. `max` can be lower than the limit of the split, such as for narrow files. */
export function separatorRange(name: keyof WorkspaceSplits, max?: number): { min: number, max: number, step: number } {
  const [defaultMin, defaultMax, step] = splitLimits[name];
  const top = max ?? defaultMax;
  return { max: top, min: Math.min(defaultMin, top), step };
}

/** The size that a key asks for on a separator, or `undefined` for a key that does not resize. */
export function separatorKey(key: string, orientation: "horizontal" | "vertical", current: number, range: { min: number, max: number, step: number }): number | undefined {
  if (key === (orientation === "vertical" ? "ArrowLeft" : "ArrowUp")) return current - range.step;
  if (key === (orientation === "vertical" ? "ArrowRight" : "ArrowDown")) return current + range.step;
  if (key === "Home") return range.min;
  if (key === "End") return range.max;
  return undefined;
}

/** The visible tab: the wanted one when the shell has it, or else the first. */
export function activeTab(wanted: WorkspaceTab | undefined, tabs: readonly WorkspaceTab[]): WorkspaceTab | undefined {
  return wanted && tabs.includes(wanted) ? wanted : tabs[0];
}

/** One entry of the tab bar: an output tab, or in a narrow shell another pane. */
export interface ShellTabEntry {
  badge: string | number | undefined;
  label: string;
  pane: WorkspacePane;
  tab: WorkspaceTab | undefined;
  value: string;
}

/** The tab bar: the tabs of the output, and in a narrow shell a tab for each other pane before them. */
export function shellTabEntries(input: { compact: boolean, guided: boolean, files: boolean, items: readonly WorkspaceTabItem[] }): ShellTabEntry[] {
  const paneTab = (name: WorkspacePane, label: string): ShellTabEntry => ({ badge: undefined, label, pane: name, tab: undefined, value: `pane:${name}` });
  const outputs = input.items.map(({ badge, label, value }): ShellTabEntry => ({ badge: badge === "" ? undefined : badge, label, pane: "output", tab: value, value: input.compact ? `tab:${value}` : value }));
  return input.compact
    ? [...input.guided ? [paneTab("guide", "Guide")] : [], ...input.files ? [paneTab("files", "Files")] : [], paneTab("code", "Code"), ...outputs]
    : outputs;
}

/** The entry that the tab bar marks: the pane of a narrow shell, or else the visible output tab. */
export function selectedTabEntry(entries: readonly ShellTabEntry[], compact: boolean, pane: WorkspacePane, active: WorkspaceTab | undefined): ShellTabEntry | undefined {
  return entries.find(entry => compact && pane !== "output" ? entry.pane === pane : entry.tab === active);
}
