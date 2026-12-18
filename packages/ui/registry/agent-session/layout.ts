import { readWorkbenchLayout, writeWorkbenchLayout, type StoredWorkbenchLayout } from "../workbench/layout.ts";

interface StoredLayout extends StoredWorkbenchLayout {
  detailsOpen?: boolean;
  maximized?: boolean;
}

export const DETAILS_WIDTH = 280;
export const LANE_MAX_WIDTH = 736;

export const readLayout: (key: string | undefined) => StoredLayout = readWorkbenchLayout;
export const writeLayout: (key: string | undefined, layout: StoredLayout) => void = writeWorkbenchLayout;
