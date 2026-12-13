export interface StoredLayout {
  panelOpen?: boolean;
  detailsOpen?: boolean;
  width?: number;
  tabs?: string[];
  active?: string | null;
  maximized?: boolean;
}

export const PANEL_MIN_WIDTH = 320;
export const DETAILS_WIDTH = 280;
export const LANE_MAX_WIDTH = 736;

export function readLayout(key: string | undefined): StoredLayout {
  if (!key || typeof localStorage === "undefined") return {};
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return value && typeof value === "object" ? (value as StoredLayout) : {};
  }
  catch {
    return {};
  }
}

export function writeLayout(key: string | undefined, layout: StoredLayout): void {
  if (!key || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(layout));
  }
  catch {
    // Storage may be disabled or full; keep the layout for this session.
  }
}
