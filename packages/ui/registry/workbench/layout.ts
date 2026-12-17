export interface StoredWorkbenchLayout {
  panelOpen?: boolean;
  width?: number;
  tabs?: string[];
  active?: string | null;
}

export const WORKBENCH_MIN_WIDTH = 320;
export const WORKBENCH_MAIN_MIN_WIDTH = 380;

function isWorkbenchLayout(value: unknown): value is StoredWorkbenchLayout {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return (!("panelOpen" in value) || typeof value.panelOpen === "boolean")
    && (!("width" in value) || typeof value.width === "number")
    && (!("tabs" in value) || (Array.isArray(value.tabs) && value.tabs.every(id => typeof id === "string")))
    && (!("active" in value) || value.active === null || typeof value.active === "string");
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
