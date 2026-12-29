export interface WorkbenchWindow {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkbenchColumn {
  tabs: string[];
  active: string | null;
}

export interface StoredWorkbenchLayout {
  columns?: WorkbenchColumn[];
  windows?: Record<string, WorkbenchWindow>;
  panelOpen?: boolean;
  width?: number;
  tabs?: string[];
  active?: string | null;
}

export const WORKBENCH_MIN_WIDTH = 320;
export const WORKBENCH_MAIN_MIN_WIDTH = 380;

function isWindows(value: unknown): value is Record<string, WorkbenchWindow> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((rect: unknown) =>
    !!rect && typeof rect === "object"
    && ["x", "y", "width", "height"].every(key => typeof Reflect.get(rect, key) === "number"));
}

const isIds = (value: unknown) => Array.isArray(value) && value.every(id => typeof id === "string");

function isColumns(value: unknown): value is WorkbenchColumn[] {
  return Array.isArray(value) && value.every((column: unknown) =>
    !!column && typeof column === "object" && isIds(Reflect.get(column, "tabs"))
    && (Reflect.get(column, "active") === null || typeof Reflect.get(column, "active") === "string"));
}

function isWorkbenchLayout(value: unknown): value is StoredWorkbenchLayout {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return (!("panelOpen" in value) || typeof value.panelOpen === "boolean")
    && (!("width" in value) || typeof value.width === "number")
    && (!("tabs" in value) || isIds(value.tabs))
    && (!("columns" in value) || isColumns(value.columns))
    && (!("active" in value) || value.active === null || typeof value.active === "string")
    && (!("windows" in value) || isWindows(value.windows));
}

const layoutCache = new Map<string, { raw: string | null; layout: StoredWorkbenchLayout }>();

export function readWorkbenchLayout(key: string | undefined): StoredWorkbenchLayout {
  if (!key || typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(key);
    const cached = layoutCache.get(key);
    if (cached && cached.raw === raw) return cached.layout;
    const value: unknown = JSON.parse(raw ?? "{}");
    const layout = isWorkbenchLayout(value) ? value : {};
    layoutCache.set(key, { raw, layout });
    return layout;
  }
  catch {
    return {};
  }
}

export function writeWorkbenchLayout(key: string | undefined, layout: StoredWorkbenchLayout): void {
  if (!key || typeof localStorage === "undefined") return;
  try {
    const cached = localStorage.length > 0 ? layoutCache.get(key) : undefined;
    const base = cached ? cached.layout : readWorkbenchLayout(key);
    const merged = { ...base, ...layout };
    const raw = JSON.stringify(merged);
    if (cached && cached.raw === raw) return;
    localStorage.setItem(key, raw);
    layoutCache.set(key, { raw, layout: merged });
  }
  catch {
    // Storage may be disabled or full; keep the layout for this session.
  }
}
