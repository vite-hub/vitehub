import { readWorkbenchLayout, WORKBENCH_MAIN_MIN_WIDTH, WORKBENCH_MIN_WIDTH, writeWorkbenchLayout } from "./layout.ts";
import type { WorkbenchColumn, WorkbenchWindow } from "./layout.ts";
import type { WorkbenchLocation, WorkbenchPlace, WorkbenchProps, WorkbenchSurface } from "./types.ts";

type MainPlace = Extract<WorkbenchPlace, { kind: "column" | "split" }>;
type Box = { left: number; top: number; width: number; height: number };

export interface ColumnsState {
  columns: WorkbenchColumn[];
  focused: string | null;
}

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

export interface WorkbenchMove {
  kind: WorkbenchPlace["kind"];
  label: string;
}

export interface WorkbenchState {
  columns: ColumnsState;
  localPanelOpen: boolean;
  width: number;
  resizing: boolean;
  tabs: string[];
  localActive: string | null;
  windows: Record<string, WorkbenchWindow>;
  stack: string[];
  announcement: string;
  rootWidth: number;
  rootHeight: number;
  drag: WorkbenchDrag | null;
}

export type WorkbenchInput<Icon = unknown> = Omit<WorkbenchProps<Icon>, "surfaces"> & { surfaces?: WorkbenchSurface<Icon>[]; launcher: boolean };

export interface WorkbenchHost<Icon = unknown> {
  id: string;
  input: () => WorkbenchInput<Icon>;
  root: () => HTMLElement | null;
  columns: () => HTMLElement | null;
  changed: () => void;
  settled: () => Promise<void>;
  emit: { surface: (id: string | null) => void; panelOpen: (open: boolean) => void };
}

export interface WorkbenchView<Icon = unknown> {
  surfaces: WorkbenchSurface<Icon>[];
  surfaceById: Map<string, WorkbenchSurface<Icon>>;
  homeKnown: boolean;
  narrow: boolean;
  columns: WorkbenchColumn[];
  shown: WorkbenchColumn[];
  focused: string | null;
  tabbed: boolean;
  inMain: (id: string) => boolean;
  shownColumn: (id: string) => number;
  panelOpen: boolean;
  width: number;
  resizing: boolean;
  active: string | null;
  visibleTabs: string[];
  floating: string[];
  dockedTabs: string[];
  dockedActive: string | null;
  open: boolean;
  panelMounted: boolean;
  available: WorkbenchSurface<Icon>[];
  columnAvailable: (tabs: string[]) => WorkbenchSurface<Icon>[];
  tabItems: (ids: string[]) => WorkbenchSurface<Icon>[];
  closable: (id: string) => boolean;
  moves: (id: string) => WorkbenchMove[];
  toggleTitle: string;
  panelLabel: string;
  minWidth: number;
  mainMinWidth: number;
  windows: Record<string, WorkbenchWindow>;
  stack: string[];
  announcement: string;
  drag: WorkbenchDrag | null;
  placed: (id: string) => WorkbenchWindow;
  windowBody: (id: string) => string;
  tabId: (id: string) => string;
  windowBodyId: (id: string) => string;
  hosted: string[];
  homed: boolean;
}

const TAB_THRESHOLD = 10;
const PANEL_EDGE = 28;
const STRIP_HEIGHT = 44;
const NARROW_WIDTH = 768;

const emptyColumns: ColumnsState = { columns: [], focused: null };

const copyColumns = (state: ColumnsState): ColumnsState => ({ columns: state.columns.map(column => ({ tabs: [...column.tabs], active: column.active })), focused: state.focused });
const columnIndex = (state: ColumnsState, id: string) => state.columns.findIndex(column => column.tabs.includes(id));
const columnTabs = (state: ColumnsState) => state.columns.flatMap(column => column.tabs);

export function setColumns(state: ColumnsState, next: WorkbenchColumn[], rules: { enabled: boolean; known: (id: string) => boolean }): ColumnsState {
  const seen = new Set<string>();
  const columns = (rules.enabled ? next : []).map((column) => {
    const kept = column.tabs.filter(id => rules.known(id) && !seen.has(id) && !!seen.add(id));
    return { tabs: kept, active: column.active && kept.includes(column.active) ? column.active : kept[0] ?? null };
  }).filter(column => column.tabs.length);
  const focused = state.focused && seen.has(state.focused) ? state.focused : columns[0]?.active ?? null;
  if (next === state.columns && focused === state.focused && columns.length === next.length
    && columns.every((column, i) => column.tabs.length === next[i]!.tabs.length && column.active === next[i]!.active)) return state;
  return { columns, focused };
}

function activateIn(state: ColumnsState, id: string) {
  const column = state.columns[columnIndex(state, id)];
  if (!column) return;
  column.active = id;
  state.focused = id;
}

function removeIn(state: ColumnsState, id: string) {
  const at = columnIndex(state, id);
  const column = state.columns[at];
  if (!column) return;
  const index = column.tabs.indexOf(id);
  column.tabs.splice(index, 1);
  if (column.active === id) column.active = column.tabs[Math.max(0, index - 1)] ?? null;
  if (!column.tabs.length) state.columns.splice(at, 1);
  if (state.focused === id) state.focused = column.active ?? state.columns[Math.max(0, at - 1)]?.active ?? null;
}

export function activateColumn(state: ColumnsState, id: string): ColumnsState {
  const column = state.columns[columnIndex(state, id)];
  if (!column || (column.active === id && state.focused === id)) return state;
  const next = copyColumns(state);
  activateIn(next, id);
  return next;
}

export function removeFromColumns(state: ColumnsState, id: string): ColumnsState {
  if (columnIndex(state, id) < 0) return state;
  const next = copyColumns(state);
  removeIn(next, id);
  return next;
}

export function addToColumns(state: ColumnsState, id: string, place: MainPlace): ColumnsState {
  const next = copyColumns(state);
  const { columns } = next;
  const at = place.column ?? (place.kind === "split" ? columns.length - 1 : Math.max(0, next.focused ? columnIndex(next, next.focused) : 0));
  const anchor = columns[at];
  if (place.kind === "column" && place.index === undefined && anchor?.tabs.includes(id)) {
    activateIn(next, id);
    return next;
  }
  removeIn(next, id);
  const index = anchor ? columns.indexOf(anchor) : -1;
  if (place.kind === "column" && index >= 0) anchor!.tabs.splice(place.index ?? anchor!.tabs.length, 0, id);
  else {
    const slot = index < 0 ? Math.max(0, Math.min(at, columns.length)) : place.kind === "split" && place.before ? index : index + 1;
    columns.splice(slot, 0, { tabs: [id], active: id });
  }
  activateIn(next, id);
  return next;
}

export function shownColumns(state: ColumnsState, narrow: boolean): WorkbenchColumn[] {
  if (!narrow || state.columns.length < 2) return state.columns;
  const tabs = columnTabs(state);
  return [{ tabs, active: state.focused && tabs.includes(state.focused) ? state.focused : tabs[0] ?? null }];
}

interface StripSnapshot {
  header: DOMRect;
  tabs: DOMRect[];
}

interface DropZoneSnapshot {
  frame: DOMRect;
  panel: { rect: DOMRect; strip: StripSnapshot } | null;
  main: { area: DOMRect; strips: StripSnapshot[] } | null;
}

function captureStrip(strip: Element, id: string): StripSnapshot {
  const tabs: DOMRect[] = [];
  for (const tab of strip.querySelectorAll<HTMLElement>("[data-tab]")) {
    if (tab.dataset.tab !== id) tabs.push(tab.getBoundingClientRect());
  }
  return { header: strip.getBoundingClientRect(), tabs };
}

function snapshotDropZones(root: HTMLElement, id: string): DropZoneSnapshot {
  const frame = root.getBoundingClientRect();
  const panelEl = root.querySelector(":scope > [data-slot='workbench-panel']:not([inert])");
  const panelStrip = panelEl?.querySelector("[data-slot='workbench-panel-header']");
  const panel = panelEl && panelStrip ? { rect: panelEl.getBoundingClientRect(), strip: captureStrip(panelStrip, id) } : null;
  const mainEl = root.querySelector("[data-slot='workbench-columns']");
  const area = mainEl?.getBoundingClientRect();
  const main = mainEl && area
    ? { area, strips: [...mainEl.querySelectorAll(":scope > [data-slot='workbench-column-header']")].map(strip => captureStrip(strip, id)) }
    : null;
  return { frame, panel, main };
}

function dropZoneFromSnapshot(
  snapshot: DropZoneSnapshot,
  x: number,
  y: number,
  id: string,
  fromWindow: boolean,
  rules: { columns: WorkbenchColumn[]; panelTabs: string[]; allowed: (id: string, place: WorkbenchPlace) => boolean },
): WorkbenchDropZone | null {
  const { frame, panel, main } = snapshot;
  const zone = (place: WorkbenchPlace, box: Box, mark?: number): WorkbenchDropZone | null =>
    (rules.allowed(id, place) ? { place, box: { left: box.left - frame.left, top: box.top - frame.top, width: box.width, height: box.height }, mark } : null);
  const inside = (box: DOMRect) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  const slotIn = (strip: StripSnapshot) => {
    let index = 0;
    for (let i = 0; i < strip.tabs.length; i++) {
      const tab = strip.tabs[i]!;
      if (tab.left + tab.width / 2 < x) index++;
    }
    return { index, mark: (strip.tabs[index]?.left ?? strip.tabs.at(-1)?.right ?? strip.header.left) - strip.header.left };
  };

  if (panel && x >= panel.rect.left) {
    if (inside(panel.strip.header)) {
      const { index, mark } = slotIn(panel.strip);
      return zone({ kind: "panel", index }, panel.strip.header, mark);
    }
    return rules.panelTabs.includes(id) ? null : zone({ kind: "panel" }, panel.rect);
  }
  if (!panel && x > frame.right - PANEL_EDGE)
    return zone({ kind: "panel" }, { left: frame.right - PANEL_EDGE, top: frame.top, width: PANEL_EDGE, height: frame.height });

  if (main && inside(main.area)) {
    const { area, strips } = main;
    for (const [column, { tabs }] of rules.columns.entries()) {
      const strip = strips[column];
      const header = strip?.header;
      const left = header?.left ?? area.left;
      const width = header?.width ?? area.width;
      if (x < left || x > left + width) continue;
      const alone = tabs.length === 1 && tabs[0] === id;
      const height = header?.height ?? STRIP_HEIGHT;
      if (y < area.top + height) {
        const slot = strip ? slotIn(strip) : undefined;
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
  return !fromWindow && rules.allowed(id, place) ? { place } : null;
}

export function dropZoneAt(root: HTMLElement, x: number, y: number, id: string, fromWindow: boolean, rules: { columns: WorkbenchColumn[]; panelTabs: string[]; allowed: (id: string, place: WorkbenchPlace) => boolean }): WorkbenchDropZone | null {
  return dropZoneFromSnapshot(snapshotDropZones(root, id), x, y, id, fromWindow, rules);
}

export interface WindowMove {
  move: (dx: number, dy: number) => void;
  settle: (dropped: boolean) => void;
}

type PointerLike = Pick<PointerEvent, "button" | "clientX" | "clientY" | "currentTarget" | "pointerId" | "preventDefault" | "target">;
type KeyLike = Pick<KeyboardEvent, "key" | "preventDefault" | "shiftKey">;

function bare(kind: WorkbenchPlace["kind"]): WorkbenchPlace {
  switch (kind) {
    case "column": return { kind };
    case "split": return { kind };
    case "panel": return { kind };
    case "window": return { kind };
  }
}

function arrowDelta(key: string, step: number): [number, number] | undefined {
  switch (key) {
    case "ArrowLeft": return [-step, 0];
    case "ArrowRight": return [step, 0];
    case "ArrowUp": return [0, -step];
    case "ArrowDown": return [0, step];
  }
}

export function createWorkbench<Icon = unknown>(host: WorkbenchHost<Icon>) {
  let state: WorkbenchState;
  const windowed = (id: string) => Object.hasOwn(state.windows, id);
  const windowRect = (id: string): WorkbenchWindow | undefined => {
    const windows = state.windows;
    if (!Object.hasOwn(windows, id)) return undefined;
    return windows[id];
  };
  let depth = 0;
  let dirty = false;
  let tracked: unknown[] = [];
  let hostedBefore: string[] = [];
  let observer: ResizeObserver | undefined;
  let frame = 0;
  let geometryVersion = 0;
  let mounted = false;
  let ready = false;
  let saving = false;
  let pendingPersist = false;
  let lastActive: string | null = null;
  const lastPlace = new Map<string, WorkbenchPlace>();
  const bodies = new Map<string, HTMLElement>();
  const listeners = new Set<() => void>();
  const stops = new Set<() => void>();

  let cachedSurfaces: WorkbenchSurface<Icon>[] | undefined;
  let surfaceSnapshot: { item: WorkbenchSurface<Icon>; id: string; pinned?: boolean; mainOnly?: boolean }[] = [];
  let surfaceByIdCache = new Map<string, WorkbenchSurface<Icon>>();
  let surfaceIndexByIdCache = new Map<string, number>();
  let pinnedCache: string[] = [];
  let pinnedSetCache = new Set<string>();

  function surfaceMeta(surfaces: WorkbenchSurface<Icon>[]) {
    if (surfaces === cachedSurfaces && surfaces.length === surfaceSnapshot.length && surfaceSnapshot.every((entry, i) => {
      const item = surfaces[i]!;
      return entry.item === item && entry.id === item.id && entry.pinned === item.pinned && entry.mainOnly === item.mainOnly;
    })) {
      return { byId: surfaceByIdCache, indexById: surfaceIndexByIdCache, pinned: pinnedCache, pinnedSet: pinnedSetCache };
    }
    cachedSurfaces = surfaces;
    surfaceSnapshot = [];
    memoView = undefined;
    surfaceByIdCache = new Map();
    surfaceIndexByIdCache = new Map();
    pinnedCache = [];
    pinnedSetCache = new Set();
    for (let i = 0; i < surfaces.length; i++) {
      const item = surfaces[i]!;
      surfaceSnapshot.push({ item, id: item.id, pinned: item.pinned, mainOnly: item.mainOnly });
      surfaceByIdCache.set(item.id, item);
      surfaceIndexByIdCache.set(item.id, i);
      if (item.pinned) {
        pinnedCache.push(item.id);
        pinnedSetCache.add(item.id);
      }
    }
    return { byId: surfaceByIdCache, indexById: surfaceIndexByIdCache, pinned: pinnedCache, pinnedSet: pinnedSetCache };
  }

  let memoState: WorkbenchState | undefined;
  let memoHome: string | undefined;
  let memoLauncher = false;
  let memoPanelOpen: boolean | undefined;
  let memoSurface: string | null | undefined;
  let memoFloatable: boolean | undefined;
  let memoKeepMounted: boolean | undefined;
  let memoPanelLabel: string | undefined;
  let memoMinWidth: number | undefined;
  let memoMainMinWidth: number | undefined;
  let memoHosted = false;
  let memoView: WorkbenchView<Icon> | undefined;

  const input = () => host.input();
  const known = (id: string | null | undefined) => !!id && surfaceMeta(input().surfaces ?? []).byId.has(id);
  const columnRules = () => ({ enabled: known(input().home), known: (id: string) => known(id) });

  const view = () => derive(false);

  function derive(withHosted: boolean): WorkbenchView<Icon> {
    const props = input();
    const surfaces = props.surfaces ?? [];
    const meta = surfaceMeta(surfaces);
    if (
      memoView
      && (!withHosted || memoHosted)
      && state === memoState
      && props.home === memoHome
      && props.launcher === memoLauncher
      && props.panelOpen === memoPanelOpen
      && props.surface === memoSurface
      && props.floatable === memoFloatable
      && props.keepMounted === memoKeepMounted
      && props.panelLabel === memoPanelLabel
      && props.minWidth === memoMinWidth
      && props.mainMinWidth === memoMainMinWidth
    ) return memoView;

    const { byId: surfaceById, indexById: surfaceIndexById, pinned, pinnedSet } = meta;
    const isKnown = (id: string | null | undefined) => !!id && surfaceById.has(id);
    const home = props.home;
    const homeKnown = isKnown(home);
    const narrow = state.rootWidth > 0 && state.rootWidth < NARROW_WIDTH;
    const live = setColumns(state.columns, state.columns.columns, { enabled: homeKnown, known: isKnown });
    const mainTabColumn = new Map<string, number>();
    const mainTabs: string[] = [];
    for (let c = 0; c < live.columns.length; c++) {
      for (const tabId of live.columns[c]!.tabs) {
        mainTabColumn.set(tabId, c);
        mainTabs.push(tabId);
      }
    }
    const inMain = (id: string) => mainTabColumn.has(id);
    const shown = shownColumns(live, narrow);
    const shownColumnByActive = new Map<string, number>();
    for (let i = 0; i < shown.length; i++) {
      const activeId = shown[i]!.active;
      if (activeId) shownColumnByActive.set(activeId, i);
    }
    const fallback = () => (props.launcher || homeKnown ? null : surfaces[0]?.id ?? null);
    const panelOpen = props.panelOpen ?? state.localPanelOpen;
    const surfaceId = props.surface !== undefined ? props.surface : state.localActive;
    const active = surfaceId && isKnown(surfaceId) && !inMain(surfaceId) ? surfaceId : fallback();
    const valid: string[] = [];
    const validSet = new Set<string>();
    for (const id of pinned) {
      if (!inMain(id) && !validSet.has(id)) {
        validSet.add(id);
        valid.push(id);
      }
    }
    for (const id of state.tabs) {
      if (isKnown(id) && !pinnedSet.has(id) && !inMain(id) && !validSet.has(id)) {
        validSet.add(id);
        valid.push(id);
      }
    }
    const visibleTabs = active && isKnown(active) && !validSet.has(active) ? [...valid, active] : valid;
    const visibleSet = visibleTabs === valid ? validSet : new Set(visibleTabs);
    const floating = props.floatable && !narrow ? visibleTabs.filter(windowed) : [];
    const floatingSet = new Set(floating);
    const dockedTabs = floating.length ? visibleTabs.filter(id => !floatingSet.has(id)) : visibleTabs;
    const dockedActive = active && floatingSet.has(active) ? null : active;
    const open = panelOpen && surfaces.length > 0 && (floating.length === 0 || dockedActive !== null || ((props.launcher || homeKnown) && !active));
    const panelMounted = open || ((!!props.keepMounted || floating.length > 0) && surfaces.length > 0);
    const allowed = (id: string, place: WorkbenchPlace) => isAllowed(id, place, surfaceById);
    const index = (id: string) => surfaceIndexById.get(id) ?? -1;
    let hosted = hostedBefore;
    if (withHosted) {
      const now: string[] = [];
      const nowSet = new Set<string>();
      for (const item of surfaces) {
        const id = item.id;
        if (inMain(id) || floatingSet.has(id) || (panelMounted && visibleSet.has(id))) {
          now.push(id);
          nowSet.add(id);
        }
      }
      const beforeSet = new Set(hostedBefore);
      hosted = [...hostedBefore.filter(id => nowSet.has(id)), ...now.filter(id => !beforeSet.has(id))];
      hostedBefore = hosted;
    }
    const placed = (id: string): WorkbenchWindow => {
      const rect = windowRect(id)!;
      const width = Math.min(rect.width, state.rootWidth || rect.width);
      const height = Math.min(rect.height, state.rootHeight || rect.height);
      return {
        width,
        height,
        x: Math.max(0, Math.min(rect.x, (state.rootWidth || Infinity) - width)),
        y: Math.max(0, Math.min(rect.y, (state.rootHeight || Infinity) - height)),
      };
    };
    const moves = (id: string): WorkbenchMove[] => {
      const col = mainTabColumn.get(id);
      const column = col === undefined ? undefined : live.columns[col];
      const places: { place: WorkbenchPlace; label: string; show: boolean }[] = [
        { place: { kind: "column" }, label: "Move to main", show: !column },
        { place: { kind: "split" }, label: "Move to new column", show: !narrow && column?.tabs.length !== 1 },
        { place: { kind: "panel" }, label: "Move to panel", show: !!column },
        { place: { kind: "window" }, label: "Open in a window", show: !!column },
      ];
      return places.flatMap(({ place, label, show }) => show && allowed(id, place) ? [{ kind: place.kind, label }] : []);
    };
    const label = props.panelLabel ?? "Right panel";
    const result: WorkbenchView<Icon> = {
      surfaces,
      surfaceById,
      homeKnown,
      narrow,
      columns: live.columns,
      shown,
      focused: live.focused,
      tabbed: mainTabs.length > 1,
      inMain,
      shownColumn: id => shownColumnByActive.get(id) ?? -1,
      panelOpen,
      width: state.width,
      resizing: state.resizing,
      active,
      visibleTabs,
      floating,
      dockedTabs,
      dockedActive,
      open,
      panelMounted,
      available: surfaces.filter(item => !visibleSet.has(item.id) && allowed(item.id, { kind: "panel" })),
      columnAvailable: tabs => {
        const tabSet = new Set(tabs);
        return surfaces.filter(item => !tabSet.has(item.id) && allowed(item.id, { kind: "column" }));
      },
      tabItems: ids => ids.map(id => surfaceById.get(id)!),
      closable: id => (inMain(id) ? id !== home || mainTabs.length > 1 : (homeKnown || visibleTabs.length > 1) && !surfaceById.get(id)?.pinned),
      moves,
      panelLabel: label,
      minWidth: props.minWidth ?? WORKBENCH_MIN_WIDTH,
      mainMinWidth: props.mainMinWidth ?? WORKBENCH_MAIN_MIN_WIDTH,
      toggleTitle: panelOpen ? `Close ${label.toLowerCase()}` : `Open ${label.toLowerCase()}`,
      windows: state.windows,
      stack: state.stack,
      announcement: state.announcement,
      drag: state.drag,
      placed,
      windowBody: id => String(index(id)),
      tabId: id => `${host.id}-${index(id)}-tab`,
      windowBodyId: id => `${host.id}-${index(id)}-window`,
      hosted,
      homed: homeKnown && hosted.length > 0,
    };
    memoState = state;
    memoHome = props.home;
    memoLauncher = props.launcher;
    memoPanelOpen = props.panelOpen;
    memoSurface = props.surface;
    memoFloatable = props.floatable;
    memoKeepMounted = props.keepMounted;
    memoPanelLabel = props.panelLabel;
    memoMinWidth = props.minWidth;
    memoMainMinWidth = props.mainMinWidth;
    memoHosted = withHosted;
    memoView = result;
    return result;
  }

  function rendered(): WorkbenchView<Icon> {
    return derive(true);
  }

  function trackedValues() {
    const now = view();
    return [now.panelOpen, state.width, state.tabs, now.active, state.windows, state.columns.columns];
  }

  function flush() {
    if (!dirty) return;
    dirty = false;
    if (!ready) return;
    const current = view();
    if (current.active !== lastActive) {
      lastActive = current.active;
      const id = current.active;
      if (id && current.floating.includes(id) && state.stack.at(-1) !== id) state = { ...state, stack: [...state.stack.filter(item => item !== id), id] };
    }
    host.changed();
    for (const listener of listeners) listener();
    if (!mounted) return;
    if (state.drag !== null || state.resizing) return;
    const now = trackedValues();
    if (pendingPersist || now.some((value, position) => value !== tracked[position])) {
      const onlyPanelChanged = !pendingPersist && now.every((value, position) => position === 0 || value === tracked[position]);
      tracked = now;
      pendingPersist = false;
      if (onlyPanelChanged && current.panelOpen === readWorkbenchLayout(input().storageKey).panelOpen) return;
      if (!saving) {
        saving = true;
        queueMicrotask(() => {
          saving = false;
          if (!mounted) return;
          if (state.drag !== null || state.resizing) {
            pendingPersist = true;
            return;
          }
          persist();
        });
      }
    }
  }

  function persist() {
    const props = input();
    const now = view();
    writeWorkbenchLayout(props.storageKey, {
      columns: known(props.home) ? state.columns.columns : undefined,
      panelOpen: now.panelOpen,
      width: state.width,
      tabs: now.visibleTabs,
      active: now.active,
      windows: state.windows,
    });
  }

  function batch<Result>(run: () => Result): Result {
    depth += 1;
    try {
      return run();
    }
    finally {
      depth -= 1;
      if (depth === 0) flush();
    }
  }

  function set(patch: Partial<WorkbenchState>) {
    state = { ...state, ...patch };
    dirty = true;
    if (depth === 0) flush();
  }

  function sync() {
    dirty = true;
    flush();
  }

  const mainColumns = (next: ColumnsState) => {
    if (next !== state.columns) set({ columns: next });
  };

  function setActive(id: string | null) {
    const props = input();
    if (id === (props.surface !== undefined ? props.surface : state.localActive)) return;
    if (props.surface === undefined) set({ localActive: id });
    host.emit.surface(id);
  }

  function setPanelOpen(open: boolean) {
    const props = input();
    if (open === (props.panelOpen ?? state.localPanelOpen)) return;
    if (props.panelOpen === undefined) set({ localPanelOpen: open });
    host.emit.panelOpen(open);
  }

  function isAllowed(id: string, place: WorkbenchPlace, byId = surfaceMeta(input().surfaces ?? []).byId) {
    const props = input();
    const item = byId.get(id);
    if (!item) return false;
    if (place.kind === "column" || place.kind === "split") return !!props.home && byId.has(props.home) && !item.pinned;
    const narrow = state.rootWidth > 0 && state.rootWidth < NARROW_WIDTH;
    if (item.mainOnly || (place.kind === "window" && (!props.floatable || narrow))) return false;
    return !(id === props.home && columnIndex(state.columns, id) >= 0 && columnTabs(state.columns).length === 1);
  }

  function raise(id: string) {
    if (state.stack.at(-1) !== id) set({ stack: [...state.stack.filter(item => item !== id), id] });
  }

  function floatWindow(id: string, at: { x?: number; y?: number }) {
    if (windowed(id)) return;
    if (!state.tabs.includes(id)) set({ tabs: [...state.tabs, id] });
    const windowWidth = Math.min(state.width, 420);
    const height = Math.min(560, Math.max(240, state.rootHeight - 32));
    const offset = view().floating.length * 24;
    const others = view().dockedTabs.filter(tab => tab !== id);
    set({
      windows: {
        ...state.windows,
        [id]: {
          width: windowWidth,
          height,
          x: at.x ?? Math.max(16, state.rootWidth - windowWidth - 16 - offset),
          y: at.y ?? 16 + offset,
        },
      },
    });
    raise(id);
    if (view().active === id && others.length) setActive(others[0]!);
    else if (!others.length) setPanelOpen(false);
  }

  function dropWindow(id: string) {
    if (!windowed(id)) return;
    const { [id]: _, ...rest } = state.windows;
    set({ windows: rest, stack: state.stack.filter(item => item !== id) });
  }

  function leavePanel(id: string) {
    const now = view();
    const index = now.dockedTabs.indexOf(id);
    const others = now.dockedTabs.filter(tab => tab !== id);
    set({ tabs: state.tabs.filter(tab => tab !== id) });
    dropWindow(id);
    if (view().active === id) setActive(others[Math.max(0, index - 1)] ?? null);
  }

  function homePlace(id: string): WorkbenchPlace {
    const props = input();
    return known(props.home) && (id === props.home || view().surfaceById.get(id)?.mainOnly) ? { kind: "column", column: id === props.home ? 0 : undefined } : { kind: "panel" };
  }

  function settle() {
    batch(() => {
      mainColumns(setColumns(state.columns, state.columns.columns, columnRules()));
      const props = input();
      if (!known(props.home) || columnTabs(state.columns).length) return;
      leavePanel(props.home!);
      mainColumns(addToColumns(state.columns, props.home!, { kind: "split" }));
    });
  }

  function putSurface(id: string, place: WorkbenchPlace) {
    if (!isAllowed(id, place)) return false;
    batch(() => {
      if (place.kind === "column" || place.kind === "split") {
        leavePanel(id);
        mainColumns(addToColumns(state.columns, id, place));
      }
      else {
        mainColumns(removeFromColumns(state.columns, id));
        if (place.kind === "window") floatWindow(id, place);
        else {
          dropWindow(id);
          const rest = state.tabs.filter(tab => tab !== id);
          const before = place.index === undefined ? undefined : view().dockedTabs.filter(tab => tab !== id)[place.index];
          if (before) set({ tabs: rest.toSpliced(Math.max(0, rest.indexOf(before)), 0, id) });
          else if (place.index !== undefined || !state.tabs.includes(id)) set({ tabs: [...rest, id] });
          setActive(id);
          setPanelOpen(true);
        }
      }
      settle();
    });
    return true;
  }

  function locateSurface(id: string): WorkbenchLocation {
    const now = view();
    const column = columnIndex(state.columns, id);
    if (column >= 0) return { kind: "column", column: now.narrow ? 0 : column };
    if (now.floating.includes(id)) return { kind: "window" };
    return now.visibleTabs.includes(id) ? { kind: "panel" } : null;
  }

  function floatSurface(id: string, at: { x?: number; y?: number } = {}) {
    putSurface(id, { kind: "window", ...at });
  }

  function dockSurface(id: string) {
    if (windowed(id)) putSurface(id, homePlace(id));
  }

  function openSurface(id: string) {
    if (!known(id)) return;
    batch(() => {
      if (columnIndex(state.columns, id) >= 0) mainColumns(activateColumn(state.columns, id));
      else if (view().visibleTabs.includes(id)) {
        setActive(id);
        setPanelOpen(true);
      }
      else putSurface(id, lastPlace.get(id) ?? homePlace(id));
    });
  }

  function closeSurface(id: string) {
    const props = input();
    batch(() => {
      const column = columnIndex(state.columns, id);
      if (column >= 0) {
        if (id === props.home && columnTabs(state.columns).length === 1) return;
        lastPlace.set(id, state.columns.columns[column]!.tabs.length > 1 ? { kind: "column", column } : { kind: "split", column: Math.max(0, column - 1), before: column === 0 });
        mainColumns(removeFromColumns(state.columns, id));
        settle();
        return;
      }
      const now = view();
      if (now.surfaceById.get(id)?.pinned || (!props.launcher && !known(props.home) && now.visibleTabs.length === 1)) return;
      lastPlace.delete(id);
      const index = now.visibleTabs.indexOf(id);
      set({ tabs: now.visibleTabs.filter(tab => tab !== id) });
      if (now.active === id) setActive(state.tabs[Math.max(0, index - 1)] ?? null);
    });
  }

  function togglePanel() {
    batch(() => {
      const now = view();
      if (!now.panelOpen && now.active && now.floating.includes(now.active) && now.dockedTabs.length) setActive(now.dockedTabs[0]!);
      setPanelOpen(!view().panelOpen);
    });
  }

  function activateSurface(id: string) {
    mainColumns(activateColumn(state.columns, id));
  }

  async function focusTab(id: string | null) {
    await Promise.resolve();
    await host.settled();
    const root = host.root();
    const tab = [...root?.querySelectorAll<HTMLElement>("[data-tab]") ?? []].find(item => item.dataset.tab === id);
    const grip = id && view().floating.includes(id) ? root?.querySelector(`:scope > [data-slot='workbench-window'] > [data-slot='workbench-window-body'][data-window-body='${view().windowBody(id)}']`)?.parentElement?.querySelector("button") : null;
    (tab ?? grip ?? host.columns())?.focus();
  }

  function closeColumnTab(id: string) {
    const at = columnIndex(state.columns, id);
    const before = state.columns.columns.length;
    closeSurface(id);
    const columns = state.columns.columns;
    const active = at >= 0 && columns.length >= before ? columns[at]?.active ?? null : null;
    void focusTab(active ?? state.columns.focused);
  }

  function move(id: string, kind: string) {
    const place = view().moves(id).find(item => item.kind === kind);
    if (!place) return;
    putSurface(id, bare(place.kind));
    void focusTab(id);
  }

  function stopped(stop: () => void) {
    stops.add(stop);
    return () => {
      stops.delete(stop);
      stop();
    };
  }

  function startDrag(event: PointerLike, id: string, windowMove?: WindowMove) {
    const root = host.root();
    if (!root || event.button !== 0) return;
    const origin = { x: event.clientX, y: event.clientY };
    let snapshot: DropZoneSnapshot | null = null;
    let snapshotVersion = -1;
    let dragFrame = 0;
    let pendingMove: { clientX: number; clientY: number } | null = null;
    const invalidateSnapshot = () => {
      snapshot = null;
    };
    const applyMove = (next: { clientX: number; clientY: number }) => {
      const dx = next.clientX - origin.x;
      const dy = next.clientY - origin.y;
      if (!state.drag && !windowMove && Math.hypot(dx, dy) < TAB_THRESHOLD) return;
      if (!snapshot || snapshotVersion !== geometryVersion) {
        snapshot = snapshotDropZones(root, id);
        snapshotVersion = geometryVersion;
      }
      batch(() => {
        windowMove?.move(dx, dy);
        const now = view();
        set({
          drag: {
            id,
            window: !!windowMove,
            x: next.clientX - snapshot!.frame.left,
            y: next.clientY - snapshot!.frame.top,
            zone: dropZoneFromSnapshot(snapshot!, next.clientX, next.clientY, id, !!windowMove, {
              columns: state.columns.columns,
              panelTabs: now.dockedTabs,
              allowed: isAllowed,
            }),
          },
        });
      });
    };
    const flushMove = () => {
      dragFrame = 0;
      const next = pendingMove;
      pendingMove = null;
      if (next) applyMove(next);
    };
    const update = (next: Pick<PointerEvent, "clientX" | "clientY">) => {
      if (!state.drag && !windowMove && Math.hypot(next.clientX - origin.x, next.clientY - origin.y) < TAB_THRESHOLD) return;
      pendingMove = { clientX: next.clientX, clientY: next.clientY };
      dragFrame ||= requestAnimationFrame(flushMove);
    };
    const finish = (dropped: boolean) => {
      if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        dragFrame = 0;
      }
      const next = pendingMove;
      pendingMove = null;
      batch(() => {
        if (dropped && next) applyMove(next);
        release();
        const zone = dropped ? state.drag?.zone : null;
        set({ drag: null });
        if (!zone) {
          windowMove?.settle(dropped);
          return;
        }
        if (!putSurface(id, zone.place)) return;
        const at = locateSurface(id);
        const where = at?.kind === "column" ? `column ${at.column + 1}` : at?.kind === "window" ? "a window" : (input().panelLabel ?? "Right panel").toLowerCase();
        set({ announcement: `${view().surfaceById.get(id)!.label} moved to ${where}` });
        void focusTab(id);
      });
    };
    const drop = () => finish(true);
    const cancel = () => finish(false);
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape" || (!state.drag && !pendingMove)) return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    };
    const release = stopped(() => {
      if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        dragFrame = 0;
      }
      pendingMove = null;
      window.removeEventListener("pointermove", update);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", invalidateSnapshot);
      window.removeEventListener("scroll", invalidateSnapshot, true);
    });
    window.addEventListener("pointermove", update);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", invalidateSnapshot);
    window.addEventListener("scroll", invalidateSnapshot, true);
    if (windowMove) applyMove(event);
  }

  function startTabDrag(event: PointerLike, id: string) {
    if (!view().narrow) startDrag(event, id);
  }

  function startWindowMove(event: PointerLike, id: string) {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button:not([data-slot='workbench-window-grip'])"))) return;
    event.preventDefault();
    const origin = view().placed(id);
    raise(id);
    startDrag(event, id, {
      move: (dx, dy) => set({ windows: { ...state.windows, [id]: { ...origin, x: origin.x + dx, y: origin.y + dy } } }),
      settle: dropped => set({ windows: { ...state.windows, [id]: dropped ? view().placed(id) : origin } }),
    });
  }

  function moveWindowWithKeys(event: KeyLike, id: string) {
    const step = event.shiftKey ? 64 : 16;
    const delta = arrowDelta(event.key, step);
    if (!delta) return;
    event.preventDefault();
    batch(() => {
      const rect = view().placed(id);
      set({ windows: { ...state.windows, [id]: { ...rect, x: rect.x + delta[0], y: rect.y + delta[1] } } });
      set({ windows: { ...state.windows, [id]: view().placed(id) } });
    });
  }

  function keepWindowSize(event: Pick<PointerEvent, "currentTarget">, id: string) {
    const el = event.currentTarget;
    if (!(el instanceof HTMLElement) || state.drag) return;
    const rect = windowRect(id)!;
    if (el.offsetWidth !== rect.width || el.offsetHeight !== rect.height)
      set({ windows: { ...state.windows, [id]: { ...view().placed(id), width: el.offsetWidth, height: el.offsetHeight } } });
    el.style.width = "";
    el.style.height = "";
  }

  const widthLimit = () => {
    const props = input();
    return Math.max(props.minWidth ?? WORKBENCH_MIN_WIDTH, (state.rootWidth || window.innerWidth) - (props.mainMinWidth ?? WORKBENCH_MAIN_MIN_WIDTH));
  };

  function startResize(event: PointerLike) {
    if (event.button !== 0) return;
    const handle = event.currentTarget;
    if (!(handle instanceof HTMLElement)) return;
    const startX = event.clientX;
    const startWidth = state.width;
    let resizeFrame = 0;
    let pendingX: number | null = null;
    batch(() => set({ resizing: true }));
    handle.setPointerCapture(event.pointerId);
    const applyResize = (clientX: number) => {
      set({ width: Math.round(Math.min(widthLimit(), Math.max(input().minWidth ?? WORKBENCH_MIN_WIDTH, startWidth + startX - clientX))) });
    };
    const flushResize = () => {
      resizeFrame = 0;
      if (pendingX === null) return;
      const clientX = pendingX;
      pendingX = null;
      applyResize(clientX);
    };
    const move = (next: PointerEvent) => {
      pendingX = next.clientX;
      resizeFrame ||= requestAnimationFrame(flushResize);
    };
    const stop = stopped(() => {
      if (resizeFrame) {
        cancelAnimationFrame(resizeFrame);
        resizeFrame = 0;
      }
      pendingX = null;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", cancel);
      handle.removeEventListener("lostpointercapture", end);
      if (state.resizing) set({ resizing: false });
    });
    function end() {
      batch(() => {
        if (resizeFrame) {
          cancelAnimationFrame(resizeFrame);
          resizeFrame = 0;
        }
        if (pendingX !== null) {
          const clientX = pendingX;
          pendingX = null;
          applyResize(clientX);
        }
        stop();
      });
    }
    function cancel() {
      stop();
    }
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", end);
  }

  function resizeWithKeys(event: KeyLike) {
    const step = event.shiftKey ? 64 : 16;
    const props = input();
    if (event.key === "ArrowLeft") set({ width: Math.min(widthLimit(), state.width + step) });
    else if (event.key === "ArrowRight") set({ width: Math.max(props.minWidth ?? WORKBENCH_MIN_WIDTH, state.width - step) });
    else return;
    event.preventDefault();
  }

  function resetWidth() {
    set({ width: input().defaultWidth ?? 560 });
  }

  function keepBody(id: string, el: unknown) {
    if (el instanceof HTMLElement) bodies.set(id, el);
    else bodies.delete(id);
  }

  function placeSurfaces() {
    const root = host.root();
    const now = rendered();
    for (const id of now.hosted) {
      const target = now.inMain(id)
        ? host.columns()
        : root?.querySelector(now.floating.includes(id)
          ? `:scope > [data-slot='workbench-window'] > [data-slot='workbench-window-body'][data-window-body='${now.windowBody(id)}']`
          : `:scope > [data-slot='workbench-panel'] > [data-panel-body='${now.windowBody(id)}']`);
      const body = bodies.get(id);
      if (body && target && body.parentElement !== target) target.append(body);
    }
  }

  function syncSurface() {
    batch(() => {
      const props = input();
      const id = props.surface;
      if (id === undefined || (id !== null && !known(id))) return;
      if (id && columnIndex(state.columns, id) >= 0) mainColumns(activateColumn(state.columns, id));
      else if (id && !state.tabs.includes(id)) set({ tabs: [...state.tabs, id] });
    });
  }

  function mount() {
    mounted = true;
    batch(() => {
      const props = input();
      const saved = readWorkbenchLayout(props.storageKey);
      const stored = known(props.home) && !saved.columns ? {} : saved;
      if (known(props.home) && stored.columns) mainColumns(setColumns(state.columns, stored.columns, columnRules()));
      const patch: Partial<WorkbenchState> = {};
      if (stored.panelOpen !== undefined) patch.localPanelOpen = stored.panelOpen;
      if (stored.width !== undefined) patch.width = stored.width;
      if (patch.localPanelOpen !== undefined || patch.width !== undefined) set(patch);
      if (stored.tabs) {
        const kept = stored.tabs.filter(id => known(id) && columnIndex(state.columns, id) < 0);
        if (kept.length || !stored.tabs.length) set({ tabs: kept });
      }
      if (known(stored.active) || (props.launcher && stored.active === null)) set({ localActive: stored.active ?? null });
      else if (stored.tabs) set({ localActive: state.tabs[0] ?? null });
      const now = view();
      if (now.active && known(now.active) && !state.tabs.includes(now.active)) set({ tabs: [...state.tabs, now.active] });
      if (props.floatable && stored.windows) set({ windows: stored.windows });
      settle();
      syncSurface();
      tracked = trackedValues();
    });
    placeSurfaces();
    const root = host.root();
    const measure = () => set({ rootWidth: root?.clientWidth ?? 0, rootHeight: root?.clientHeight ?? 0 });
    let measured = false;
    observer = new ResizeObserver(() => {
      geometryVersion++;
      if (!measured) {
        measured = true;
        measure();
        return;
      }
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    });
    if (root) observer.observe(root);
    return unmount;
  }

  function unmount() {
    mounted = false;
    observer?.disconnect();
    observer = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    for (const stop of stops) stop();
    stops.clear();
    if (state.drag) set({ drag: null });
  }

  function init() {
    const props = input();
    const first = (props.surfaces ?? [])[0]?.id ?? null;
    const columns = known(props.home) ? setColumns(emptyColumns, [{ tabs: [props.home!], active: props.home! }], { enabled: true, known: id => known(id) }) : emptyColumns;
    const initialTabs = (props.defaultSurface ? [props.defaultSurface] : []).filter(id => known(id) && columnIndex(columns, id) < 0);
    const localActive = initialTabs[0] ?? (props.launcher || known(props.home) ? null : first);
    state = {
      columns,
      localPanelOpen: props.defaultPanelOpen ?? false,
      width: props.defaultWidth ?? 560,
      resizing: false,
      tabs: initialTabs,
      localActive,
      windows: {},
      stack: [],
      announcement: "",
      rootWidth: 0,
      rootHeight: 0,
      drag: null,
    };
    const now = view();
    if (now.active && known(now.active) && !state.tabs.includes(now.active)) state = { ...state, tabs: [...state.tabs, now.active] };
    syncSurface();
    tracked = trackedValues();
    lastActive = view().active;
    dirty = false;
    ready = true;
  }

  init();

  return {
    get state() {
      return state;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    view: rendered,
    mount,
    unmount,
    sync,
    settle,
    syncSurface,
    keepBody,
    placeSurfaces,
    setActive,
    activate: activateSurface,
    openSurface,
    closeSurface,
    closeColumnTab,
    putSurface,
    locateSurface,
    togglePanel,
    floatSurface,
    dockSurface,
    setPanelOpen,
    raise,
    move,
    startTabDrag,
    startWindowMove,
    moveWindowWithKeys,
    keepWindowSize,
    startResize,
    resizeWithKeys,
    resetWidth,
  };
}

export type WorkbenchCore<Icon = unknown> = ReturnType<typeof createWorkbench<Icon>>;
