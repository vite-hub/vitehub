export interface StoredWorkbenchLayout {
  panelOpen?: boolean;
  width?: number;
  tabs?: string[];
  active?: string | null;
}

export const WORKBENCH_MIN_WIDTH = 320;
export const WORKBENCH_MAIN_MIN_WIDTH = 380;

export function readWorkbenchLayout(key: string | undefined): StoredWorkbenchLayout {
  if (!key || typeof localStorage === "undefined") return {};
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return value && typeof value === "object" ? (value as StoredWorkbenchLayout) : {};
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
