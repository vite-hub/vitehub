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

export function readWorkbenchLayout(key: string | undefined): StoredWorkbenchLayout {
  if (!key || typeof localStorage === "undefined") return {};
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return isWorkbenchLayout(value) ? value : {};
  }
  catch {
    return {};
  }
}

export function writeWorkbenchLayout(key: string | undefined, layout: StoredWorkbenchLayout): void {
  if (!key || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify({ ...readWorkbenchLayout(key), ...layout }));
  }
  catch {
    // Storage may be disabled or full; keep the layout for this session.
  }
}
