import { ref } from "vue";
import type { WorkbenchColumn } from "./layout.ts";
import type { WorkbenchPlace } from "./types.ts";

interface Box { left: number; top: number; width: number; height: number }

export interface WorkbenchDropZone {
  place: WorkbenchPlace;
  box?: Box;
  mark?: number;
}

export interface WorkbenchDrag {
  id: string;
  window: boolean;
  x: number;
  y: number;
  zone: WorkbenchDropZone | null;
}

interface WindowMove {
  move: (dx: number, dy: number) => void;
  settle: (dropped: boolean) => void;
}

const TAB_THRESHOLD = 10;
const PANEL_EDGE = 28;
const STRIP_HEIGHT = 44;

export function useWorkbenchDrag(options: {
  root: () => HTMLElement | null;
  columns: () => WorkbenchColumn[];
  panelTabs: () => string[];
  allowed: (id: string, place: WorkbenchPlace) => boolean;
  drop: (id: string, place: WorkbenchPlace) => void;
}) {
  const drag = ref<WorkbenchDrag | null>(null);

  function zoneAt(root: HTMLElement, x: number, y: number, id: string, fromWindow: boolean): WorkbenchDropZone | null {
    const frame = root.getBoundingClientRect();
    const zone = (place: WorkbenchPlace, box: Box, mark?: number): WorkbenchDropZone | null =>
      (options.allowed(id, place) ? { place, box: { left: box.left - frame.left, top: box.top - frame.top, width: box.width, height: box.height }, mark } : null);
    const inside = (box: DOMRect) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const slotIn = (strip: Element) => {
      const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab]")].filter(tab => tab.dataset.tab !== id).map(tab => tab.getBoundingClientRect());
      const index = tabs.filter(tab => tab.left + tab.width / 2 < x).length;
      return { index, mark: (tabs[index]?.left ?? tabs.at(-1)?.right ?? strip.getBoundingClientRect().left) - strip.getBoundingClientRect().left };
    };

    const panel = root.querySelector(":scope > [data-slot='workbench-panel']:not([inert])");
    if (panel && x >= panel.getBoundingClientRect().left) {
      const strip = panel.querySelector("[data-slot='workbench-panel-header']")!;
      const header = strip.getBoundingClientRect();
      if (inside(header)) {
        const { index, mark } = slotIn(strip);
        return zone({ kind: "panel", index }, header, mark);
      }
      return options.panelTabs().includes(id) ? null : zone({ kind: "panel" }, panel.getBoundingClientRect());
    }
    if (!panel && x > frame.right - PANEL_EDGE)
      return zone({ kind: "panel" }, { left: frame.right - PANEL_EDGE, top: frame.top, width: PANEL_EDGE, height: frame.height });

    const main = root.querySelector("[data-slot='workbench-columns']");
    const area = main?.getBoundingClientRect();
    if (main && area && inside(area)) {
      const strips = main.querySelectorAll(":scope > [data-slot='workbench-column-header']");
      for (const [column, { tabs }] of options.columns().entries()) {
        const header = strips[column]?.getBoundingClientRect();
        const left = header?.left ?? area.left;
        const width = header?.width ?? area.width;
        if (x < left || x > left + width) continue;
        const alone = tabs.length === 1 && tabs[0] === id;
        const height = header?.height ?? STRIP_HEIGHT;
        if (y < area.top + height) {
          const slot = strips[column] ? slotIn(strips[column]) : undefined;
          return alone ? null : zone({ kind: "column", column, index: slot?.index }, { left, top: area.top, width, height }, slot?.mark);
        }
        if (fromWindow) return null;
        const band = Math.min(180, width * 0.28);
        const before = x < left + band;
        if (before || x > left + width - band)
          return alone ? null : zone({ kind: "split", column, before }, { left: before ? left : left + width / 2, top: area.top, width: width / 2, height: area.height });
      }
    }
    const place: WorkbenchPlace = { kind: "window", x: x - frame.left - 210, y: y - frame.top - 18 };
    return !fromWindow && options.allowed(id, place) ? { place } : null;
  }

  function start(event: PointerEvent, id: string, windowMove?: WindowMove) {
    const root = options.root();
    if (!root || event.button !== 0) return;
    const update = (next: PointerEvent) => {
      const dx = next.clientX - event.clientX;
      const dy = next.clientY - event.clientY;
      if (!drag.value && !windowMove && Math.hypot(dx, dy) < TAB_THRESHOLD) return;
      windowMove?.move(dx, dy);
      const frame = root.getBoundingClientRect();
      drag.value = { id, window: !!windowMove, x: next.clientX - frame.left, y: next.clientY - frame.top, zone: zoneAt(root, next.clientX, next.clientY, id, !!windowMove) };
    };
    const end = (dropped: boolean) => {
      window.removeEventListener("pointermove", update);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      const zone = dropped ? drag.value?.zone : null;
      drag.value = null;
      if (zone) options.drop(id, zone.place);
      else windowMove?.settle(dropped);
    };
    const drop = () => end(true);
    const cancel = () => end(false);
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape" || !drag.value) return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    };
    window.addEventListener("pointermove", update);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    if (windowMove) update(event);
  }

  return { drag, start };
}
