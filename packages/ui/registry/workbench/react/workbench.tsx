"use client";

import "../../core/vitehub.css";
import "../workbench.css";
import { MenuTrigger } from "@ui-sdk/react/menu";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Columns2, Ellipsis, GripVertical, PanelLeft, PanelRight, PictureInPicture2, Plus, X } from "lucide-react";
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ComponentProps, ComponentType, CSSProperties, KeyboardEvent, PointerEvent, ReactNode, Ref } from "react";
import { createPortal } from "react-dom";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut } from "../../dropdown-menu/react/index.ts";
import { createWorkbench } from "../core.ts";
import type * as Contract from "../types.ts";

export type WorkbenchIcon = ComponentType<{ "aria-hidden"?: "true"; "data-slot"?: string }>;
export type WorkbenchSurface = Contract.WorkbenchSurface<WorkbenchIcon>;
type SurfaceScope = { surface: WorkbenchSurface };
type SurfaceSlot = ReactNode | ((scope: SurfaceScope) => ReactNode);
export type WorkbenchProps = ReactProps<Contract.WorkbenchProps<WorkbenchIcon>, Contract.WorkbenchEmits, Omit<Contract.WorkbenchSlots<WorkbenchIcon>, "surface">>
  & Omit<ComponentProps<"div">, "children" | "ref">
  & { renderSurface?: SurfaceSlot; ref?: Ref<Contract.WorkbenchExposed> };

const vars = (values: Record<`--${string}`, string | number | undefined>): CSSProperties => values;
const never = () => () => {};
const moveIcons: Record<"column" | "split" | "panel" | "window", WorkbenchIcon> = { column: PanelLeft, split: Columns2, panel: PanelRight, window: PictureInPicture2 };

interface MenuItem {
  id: string;
  label: string;
  icon: WorkbenchIcon;
  shortcut?: string;
}

function WorkbenchMenu({ label, items, onSelect, children, ...attrs }: { label: string; items: MenuItem[]; onSelect: (id: string) => void; children?: ReactNode } & Omit<ComponentProps<"button">, "onSelect" | "children">) {
  const [open, setOpen] = useState(false);

  function shortcutKeys(event: KeyboardEvent) {
    const match = items.find(item => item.shortcut?.toLowerCase() === event.key.toLowerCase());
    if (!match) return;
    event.preventDefault();
    setOpen(false);
    onSelect(match.id);
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <MenuTrigger render={<button {...attrs} aria-label={label} title={label} />}>{children}</MenuTrigger>
      <DropdownMenuContent onKeyDownCapture={shortcutKeys}>
        {items.map(({ id, label: text, icon: Icon, shortcut }) => (
          <DropdownMenuItem key={id} value={id} onSelect={() => onSelect(id)}>
            <Icon aria-hidden="true" />
            {text}
            {shortcut ? <DropdownMenuShortcut>{shortcut.toUpperCase()}</DropdownMenuShortcut> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkbenchTabs({ tabs, active, closable, label, tabId, draggable, onClose, onDrag }: {
  tabs: WorkbenchSurface[];
  active: string | null;
  closable: (id: string) => boolean;
  label?: string;
  tabId?: (id: string) => string;
  draggable?: boolean;
  onClose: (id: string) => void;
  onDrag: (event: PointerEvent, id: string) => void;
}) {
  return (
    <TabsList aria-label={label} render={<div data-slot="workbench-tabs" />}>
      {tabs.map(({ id, label: text, icon: Icon }) => (
        <div key={id} data-slot="workbench-tab" data-active={id === active ? "" : undefined} data-closable={closable(id) ? "" : undefined}>
          <TabsTab
            value={id}
            render={(
              <button
                id={tabId?.(id)}
                data-slot="workbench-tab-button"
                data-tab={id}
                data-draggable={draggable ? "" : undefined}
                onAuxClick={event => event.button === 1 && closable(id) && onClose(id)}
                onPointerDown={event => draggable && onDrag(event, id)}
              />
            )}
          >
            <Icon data-slot="workbench-tab-icon" aria-hidden="true" />
            <span>{text}</span>
          </TabsTab>
          {closable(id)
            ? (
                <button type="button" data-slot="workbench-tab-close" aria-label={`Close ${text}`} onClick={() => onClose(id)}>
                  <X aria-hidden="true" />
                </button>
              )
            : null}
        </div>
      ))}
    </TabsList>
  );
}

export function Workbench({ surfaces, home, storageKey, surface, defaultSurface, panelOpen, defaultPanelOpen, defaultWidth, minWidth, mainMinWidth, keepMounted, floatingToggle = false, floatable, panelLabel, onSurfaceChange, onPanelOpenChange, renderSurface, launcher, "panel-controls": panelControls, children, ref, style, ...rest }: WorkbenchProps) {
  const root = useRef<HTMLDivElement>(null);
  const columnsEl = useRef<HTMLDivElement>(null);
  const bodies = useRef(new Map<string, HTMLElement>());
  const waiting = useRef<(() => void)[]>([]);
  const id = useId();
  const input = { surfaces, home, storageKey, surface, defaultSurface, panelOpen, defaultPanelOpen, defaultWidth, minWidth, mainMinWidth, keepMounted, floatingToggle, floatable, panelLabel, launcher: !!launcher };
  const latest = useRef({ input, onSurfaceChange, onPanelOpenChange });
  latest.current = { input, onSurfaceChange, onPanelOpenChange };
  const [core] = useState(() => createWorkbench<WorkbenchIcon>({
    id,
    input: () => latest.current.input,
    root: () => root.current,
    columns: () => columnsEl.current,
    changed: () => {},
    settled: () => new Promise<void>((resolve) => {
      waiting.current.push(resolve);
      setTimeout(resolve);
    }),
    emit: { surface: next => latest.current.onSurfaceChange?.(next), panelOpen: open => latest.current.onPanelOpenChange?.(open) },
  }));
  useSyncExternalStore(core.subscribe, () => core.state, () => core.state);
  const hydrating = useSyncExternalStore(never, () => false, () => true);
  const v = core.view();
  const attrs = Object.fromEntries(Object.entries(rest).filter(([key]) => !key.startsWith("surface-")));
  const surfaceSlots = new Map<string, SurfaceSlot>(Object.entries(rest).filter(([key]) => key.startsWith("surface-")));
  const surfaceContent = (item: WorkbenchSurface) => renderSlot<SurfaceScope>(surfaceSlots.get(`surface-${item.id}`) ?? renderSurface, { surface: item });

  useImperativeHandle(ref, () => ({ openSurface: core.openSurface, closeSurface: core.closeSurface, putSurface: core.putSurface, locateSurface: core.locateSurface, togglePanel: core.togglePanel, floatSurface: core.floatSurface, dockSurface: core.dockSurface }), [core]);
  useEffect(() => {
    core.mount();
    return core.unmount;
  }, [core]);
  useEffect(() => core.syncSurface(), [core, surface, surfaces]);
  useEffect(() => core.settle(), [core, home, surfaces]);
  useEffect(() => core.sync());

  const hosted = hydrating ? [] : v.hosted;
  const elements = bodies.current;
  const bodyFor = (key: string) => {
    let el = elements.get(key);
    if (!el) {
      el = document.createElement("div");
      el.setAttribute("data-slot", "workbench-surface");
      elements.set(key, el);
      core.keepBody(key, el);
    }
    return el;
  };
  const portals = hosted.map(key => createPortal(surfaceContent(v.surfaceById.get(key)!), bodyFor(key), key));
  const surfaceState = (key: string) => {
    const shown = v.shownColumn(key);
    const tabbed = v.inMain(key) && v.tabbed;
    return { role: tabbed ? "tabpanel" : undefined, "aria-labelledby": tabbed ? v.tabId(key) : undefined, "data-column": shown < 0 ? undefined : String(shown), hidden: v.inMain(key) && shown < 0, column: shown < 0 ? undefined : shown + 1 };
  };
  const inline = (key: string) => {
    const { column, ...state } = surfaceState(key);
    return <div key={key} data-slot="workbench-surface" {...state} style={column === undefined ? undefined : vars({ "--vh-workbench-column": column })}>{surfaceContent(v.surfaceById.get(key)!)}</div>;
  };

  useLayoutEffect(() => {
    for (const [key, el] of elements) {
      if (hosted.includes(key)) continue;
      el.remove();
      elements.delete(key);
      core.keepBody(key, null);
    }
    for (const key of hosted) {
      const el = elements.get(key)!;
      const { column, hidden, ...state } = surfaceState(key);
      for (const [name, value] of Object.entries(state)) {
        if (value === undefined) el.removeAttribute(name);
        else el.setAttribute(name, value);
      }
      el.hidden = hidden;
      if (column === undefined) el.removeAttribute("style");
      else el.style.setProperty("--vh-workbench-column", String(column));
    }
    core.placeSurfaces();
    const columns = columnsEl.current;
    const headers = columns ? [...columns.children].filter(child => child.matches("[data-slot='workbench-column-header']")) : [];
    const first = columns?.querySelector(":scope > [data-slot='workbench-surface']");
    if (columns && first && headers.some(header => first.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING)) columns.prepend(...headers);
    for (const shield of root.current?.querySelectorAll("[data-slot='workbench-resize-shield']") ?? []) {
      const lead = shield.parentElement?.querySelector(":scope > [data-slot='workbench-surface']");
      if (lead && lead.compareDocumentPosition(shield) & Node.DOCUMENT_POSITION_FOLLOWING) lead.before(shield);
    }
    waiting.current.splice(0).forEach(resolve => resolve());
  });

  return (
    <div
      {...attrs}
      ref={root}
      data-slot="workbench"
      data-panel-open={v.open ? "" : undefined}
      data-resizing={v.resizing ? "" : undefined}
      data-moving={v.drag ? "" : undefined}
      style={{ ...style, ...vars({ "--vh-workbench-panel-width": `${v.width}px`, "--vh-workbench-panel-min": `${v.minWidth}px`, "--vh-workbench-main-min": `${v.mainMinWidth}px` }) }}
    >
      <div data-slot="workbench-main">
        {v.homed
          ? (
              <div ref={columnsEl} data-slot="workbench-columns" tabIndex={-1} data-tabbed={v.tabbed ? "" : undefined} style={vars({ "--vh-workbench-column-count": v.shown.length })}>
                {v.tabbed
                  ? v.shown.map((column, index) => (
                      <Tabs key={column.tabs[0]} value={column.active} onValueChange={next => next && core.activate(next)} render={<div data-slot="workbench-column-header" data-column={index} style={vars({ "--vh-workbench-column": index + 1 })} />}>
                        <WorkbenchTabs label={`Tabs in column ${index + 1}`} tabs={v.tabItems(column.tabs)} active={column.active} closable={v.closable} tabId={v.tabId} draggable={!v.narrow} onClose={core.closeColumnTab} onDrag={core.startTabDrag} />
                        {v.columnAvailable(column.tabs).length
                          ? (
                              <WorkbenchMenu data-slot="workbench-new-tab" data-motion="none" label={`Open in column ${index + 1}`} items={v.columnAvailable(column.tabs)} onSelect={item => core.putSurface(item, { kind: "column", column: v.narrow ? undefined : index })}>
                                <Plus aria-hidden="true" />
                              </WorkbenchMenu>
                            )
                          : null}
                        {column.active && v.moves(column.active).length
                          ? (
                              <div data-slot="workbench-controls">
                                <WorkbenchMenu data-slot="workbench-tab-menu" data-motion="none" label={`Move ${v.surfaceById.get(column.active)!.label}`} items={menuItems(v.moves(column.active))} onSelect={kind => core.move(column.active!, kind)}>
                                  <Ellipsis aria-hidden="true" />
                                </WorkbenchMenu>
                              </div>
                            )
                          : null}
                      </Tabs>
                    ))
                  : null}
                {hydrating ? v.hosted.map(inline) : null}
              </div>
            )
          : null}
        {children}
        {floatingToggle && !v.open && v.surfaces.length
          ? (
              <button type="button" data-slot="workbench-panel-toggle" className="workbench-floating-toggle" aria-label={v.toggleTitle} title={v.toggleTitle} aria-pressed="false" onClick={core.togglePanel}>
                <PanelRight aria-hidden="true" />
              </button>
            )
          : null}
      </div>

      {v.floating.map((key) => {
        const item = v.surfaceById.get(key)!;
        const Icon = item.icon;
        const place = v.placed(key);
        return (
          <section
            key={key}
            data-slot="workbench-window"
            aria-label={item.label}
            style={vars({ "--vh-workbench-window-x": `${place.x}px`, "--vh-workbench-window-y": `${place.y}px`, "--vh-workbench-window-width": `${place.width}px`, "--vh-workbench-window-height": `${place.height}px`, "--vh-workbench-window-z": 50 + v.stack.indexOf(key) })}
            onPointerDownCapture={() => core.raise(key)}
            onPointerUp={event => core.keepWindowSize(event, key)}
          >
            <header data-slot="workbench-window-bar" onPointerDown={event => core.startWindowMove(event, key)}>
              <button type="button" data-slot="workbench-window-grip" aria-label={`Move ${item.label}`} title="Drag to move, or use the arrow keys" onKeyDown={event => core.moveWindowWithKeys(event, key)}>
                <GripVertical aria-hidden="true" />
              </button>
              <Icon data-slot="workbench-tab-icon" aria-hidden="true" />
              <span>{item.label}</span>
              <button type="button" data-slot="workbench-panel-toggle" aria-label={`Dock ${item.label}`} title={`Dock ${item.label}`} onClick={() => core.dockSurface(key)}>
                <PanelRight aria-hidden="true" />
              </button>
            </header>
            <div id={v.windowBodyId(key)} data-slot="workbench-window-body" data-window-body={v.windowBody(key)} />
          </section>
        );
      })}

      {v.open
        ? (
            <div
              data-slot="workbench-resizer"
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={`Resize ${v.panelLabel.toLowerCase()}`}
              aria-valuenow={v.width}
              aria-valuemin={v.minWidth}
              onPointerDown={core.startResize}
              onKeyDown={core.resizeWithKeys}
              onDoubleClick={core.resetWidth}
            />
          )
        : null}

      {v.panelMounted
        ? (
            <Tabs value={v.dockedActive} onValueChange={core.setActive} render={<aside inert={!v.open} data-slot="workbench-panel" aria-label={v.panelLabel} />}>
              <div data-slot="workbench-panel-header" data-empty={v.homed && !v.dockedTabs.length ? "" : undefined}>
                <WorkbenchTabs tabs={v.tabItems(v.dockedTabs)} active={v.active} closable={v.closable} draggable={!v.narrow} onClose={core.closeSurface} onDrag={core.startTabDrag} />
                {launcher
                  ? (
                      <button type="button" data-slot="workbench-new-tab" aria-label="Open a surface" onClick={() => core.setActive(null)}>
                        <Plus aria-hidden="true" />
                      </button>
                    )
                  : v.available.length
                    ? (
                        <WorkbenchMenu data-slot="workbench-new-tab" data-motion="none" label="Open tab" items={v.available} onSelect={core.openSurface}>
                          <Plus aria-hidden="true" />
                        </WorkbenchMenu>
                      )
                    : null}

                <div data-slot="workbench-controls">
                  {panelControls}
                  {v.homed && v.dockedActive && v.moves(v.dockedActive).length
                    ? (
                        <WorkbenchMenu data-slot="workbench-tab-menu" data-motion="none" label={`Move ${v.surfaceById.get(v.dockedActive)!.label}`} items={menuItems(v.moves(v.dockedActive))} onSelect={kind => core.move(v.dockedActive!, kind)}>
                          <Ellipsis aria-hidden="true" />
                        </WorkbenchMenu>
                      )
                    : null}
                  {floatable && !v.narrow && v.dockedActive
                    ? (
                        <button type="button" data-slot="workbench-panel-toggle" data-action="float" aria-label={`Open ${v.surfaceById.get(v.dockedActive)!.label} in a window`} title={`Open ${v.surfaceById.get(v.dockedActive)!.label} in a window`} onClick={() => core.floatSurface(v.dockedActive!)}>
                          <PictureInPicture2 aria-hidden="true" />
                        </button>
                      )
                    : null}
                  <button type="button" data-slot="workbench-panel-toggle" aria-label={v.toggleTitle} title={v.toggleTitle} aria-pressed={v.panelOpen ? "true" : "false"} onClick={core.togglePanel}>
                    <PanelRight aria-hidden="true" />
                  </button>
                </div>
              </div>

              {v.visibleTabs.map(key => (
                <TabsPanel key={key} value={key} keepMounted render={<div data-slot="workbench-panel-body" data-panel-body={v.windowBody(key)} />}>
                  {hydrating && !v.homed ? inline(key) : null}
                  {v.resizing ? <div data-slot="workbench-resize-shield" /> : null}
                </TabsPanel>
              ))}
              {!v.active && launcher ? <div data-slot="workbench-panel-body">{launcher}</div> : null}
            </Tabs>
          )
        : null}

      {v.drag?.zone?.box
        ? <div data-slot="workbench-drop-zone" data-place={v.drag.zone.place.kind} data-mark={v.drag.zone.mark === undefined ? undefined : ""} style={vars({ "--vh-workbench-zone-x": `${v.drag.zone.box.left}px`, "--vh-workbench-zone-y": `${v.drag.zone.box.top}px`, "--vh-workbench-zone-width": `${v.drag.zone.box.width}px`, "--vh-workbench-zone-height": `${v.drag.zone.box.height}px`, "--vh-workbench-zone-mark": `${v.drag.zone.mark}px` })} />
        : null}
      {v.drag && !v.drag.window
        ? (
            <div data-slot="workbench-drag-ghost" style={vars({ "--vh-workbench-ghost-x": `${v.drag.x}px`, "--vh-workbench-ghost-y": `${v.drag.y}px` })}>
              {(() => {
                const Icon = v.surfaceById.get(v.drag.id)!.icon;
                return <Icon data-slot="workbench-tab-icon" aria-hidden="true" />;
              })()}
              {v.surfaceById.get(v.drag.id)!.label}
            </div>
          )
        : null}
      <div data-slot="workbench-status" aria-live="polite">{v.announcement}</div>
      {portals}
    </div>
  );
}

function menuItems(moves: { kind: keyof typeof moveIcons; label: string }[]): MenuItem[] {
  return moves.map(({ kind, label }) => ({ id: kind, label, icon: moveIcons[kind] }));
}
