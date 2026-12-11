import type { ResizableStorage } from "@ui-sdk/vue/resizable";

/**
 * Saved trace layouts from before the move to ui-sdk. Nuxt UI saved them through Reka UI under `reka:<autoSaveId>`,
 * as `{ [sorted panel ids]: { expandToSizes, layout } }`. ui-sdk saves `{ [panel ids in order]: layout }` under its
 * own key. This storage reads and writes the Reka entry, so a layout that a user saved before still applies.
 */
export function rekaLayoutStorage(
  autoSaveId: string,
  panelOrder: readonly string[],
  backing: () => ResizableStorage | undefined = defaultBacking,
): ResizableStorage {
  const key = `reka:${autoSaveId}`;
  const read = () => {
    try {
      const saved: unknown = JSON.parse(backing()?.getItem(key) ?? "{}");
      return isRecord(saved) ? saved : {};
    } catch {
      return {};
    }
  };
  return {
    getItem() {
      const layouts: Record<string, number[]> = {};
      for (const [panels, entry] of Object.entries(read())) {
        const ids = panels.split(",");
        const ordered = panelOrder.filter((id) => ids.includes(id));
        if (ordered.length !== ids.length || !isRecord(entry) || !isLayout(entry.layout)) continue;
        layouts[ordered.join(",")] = entry.layout;
      }
      return JSON.stringify(layouts);
    },
    setItem(_key, value) {
      let layouts: unknown;
      try {
        layouts = JSON.parse(value);
      } catch {
        return;
      }
      if (!isRecord(layouts)) return;
      const state = read();
      for (const [panels, layout] of Object.entries(layouts)) {
        if (!isLayout(layout)) continue;
        const sorted = panels.split(",").sort((left, right) => left.localeCompare(right)).join(",");
        const before = state[sorted];
        state[sorted] = { expandToSizes: {}, ...(isRecord(before) ? before : {}), layout };
      }
      try {
        backing()?.setItem(key, JSON.stringify(state));
      } catch {
        // Storage may be disabled or full; keep the panel layout for this session.
      }
    },
  };
}

function defaultBacking(): ResizableStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLayout(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((size) => typeof size === "number" && Number.isFinite(size))
  );
}
