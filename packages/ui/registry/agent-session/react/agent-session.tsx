"use client";

import "../../core/vitehub.css";
import "../agent-session.css";
import { Bot, Brain, ChevronDown, CircleX, FilePenLine, FileText, Globe, ListChecks, Maximize2, Minimize2, PanelRight, Plug, Search, Sparkles, SquareMenu, Terminal, Wrench } from "lucide-react";
import { Children, Fragment, isValidElement, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import type { ComponentType, HTMLAttributes, KeyboardEvent, ReactNode, Ref, SyntheticEvent } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { Markdown } from "../../markdown/react/index.ts";
import { Workbench } from "../../workbench/react/index.ts";
import type { WorkbenchExposed, WorkbenchIcon } from "../../workbench/react/index.ts";
import { createDetailsCard, detailsFitInline, failedSteps, isLongMessage, popoverOpened, stepsLabel, surfaceForShortcut, toggled } from "../core.ts";
import { readLayout, writeLayout } from "../layout.ts";
import { agentSessionProviderLabel, providerLogo } from "../providers.ts";
import type * as Contract from "../types.ts";

export type AgentSessionSurface = Contract.AgentSessionSurface<WorkbenchIcon>;
type SurfaceScope = { surface: AgentSessionSurface };
type SurfaceSlot = ReactNode | ((scope: SurfaceScope) => ReactNode);
type Root = Omit<HTMLAttributes<HTMLElement>, "children" | "title">;

export type AgentSessionProps = ReactProps<Contract.AgentSessionProps<WorkbenchIcon>, Contract.AgentSessionEmits, Omit<Contract.AgentSessionSlots<WorkbenchIcon>, "surface">>
  & Root
  & { renderSurface?: SurfaceSlot; ref?: Ref<Contract.AgentSessionExposed> };
export type AgentSessionTitleProps = ReactProps<Contract.AgentSessionTitleProps, NoEmits, Contract.AgentSessionTitleSlots> & Omit<HTMLAttributes<HTMLHeadingElement>, "children">;
export type AgentSessionDetailsSectionProps = ReactProps<Contract.AgentSessionDetailsSectionProps, NoEmits, Contract.AgentSessionDetailsSectionSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | "title">;
export type AgentSessionDetailsRowProps = Omit<ReactProps<Contract.AgentSessionDetailsRowProps, NoEmits, Omit<Contract.AgentSessionDetailsRowSlots, "value">>, "value"> & { value?: ReactNode } & Omit<HTMLAttributes<HTMLElement>, "children" | "title">;
export type AgentSessionWorkGroupProps = ReactProps<Contract.AgentSessionWorkGroupProps, NoEmits, Contract.AgentSessionWorkGroupSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type AgentSessionTimelineProps = ReactProps<Contract.AgentSessionTimelineProps, NoEmits, Contract.AgentSessionTimelineSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

const noSurfaces: AgentSessionSurface[] = [];
const kindIcons: Record<Contract.AgentSessionWorkKind, ComponentType<{ "aria-hidden"?: "true" }>> = {
  command: Terminal,
  edit: FilePenLine,
  read: FileText,
  search: Search,
  web: Globe,
  mcp: Plug,
  skill: Sparkles,
  thinking: Brain,
  plan: ListChecks,
  tool: Wrench,
};

export function AgentSession(props: AgentSessionProps) {
  return <SessionLayout key={props.storageKey} {...props} />;
}

function SessionLayout({ title, subtitle, provider, surfaces = noSurfaces, storageKey, surface, defaultSurface = null, panelOpen: panelOpenProp, defaultPanelOpen = false, maximized: maximizedProp, defaultMaximized = false, defaultDetailsClosed = false, defaultWidth = 560, onSurfaceChange, onPanelOpenChange, onMaximizedChange, heading, actions, details, body: bodySlot, renderSurface, children, ref, ...rest }: AgentSessionProps) {
  const bench = useRef<WorkbenchExposed>(null);
  const body = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const detailsId = useId();
  const [localPanelOpen, setLocalPanelOpen] = useState(defaultPanelOpen);
  const [localMaximized, setLocalMaximized] = useState(defaultMaximized);
  const [detailsOpen, setDetailsOpen] = useState(!defaultDetailsClosed);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [bodyWidth, setBodyWidth] = useState(0);
  const [detailsCard] = useState(() => createDetailsCard({ body: () => body.current, card: () => card.current, measured: setBodyWidth }));
  const panelOpen = panelOpenProp ?? localPanelOpen;
  const maximized = maximizedProp ?? localMaximized;
  const detailsInline = detailsFitInline(bodyWidth);
  const slots = Object.fromEntries(Object.entries(rest).filter(([key]) => key.startsWith("surface-")));
  const attrs = Object.fromEntries(Object.entries(rest).filter(([key]) => !key.startsWith("surface-")));

  function setPanelOpen(open: boolean) {
    if (open === panelOpen) return;
    if (panelOpenProp === undefined) setLocalPanelOpen(open);
    onPanelOpenChange?.(open);
  }

  function setMaximized(next: boolean) {
    if (next === maximized) return;
    if (maximizedProp === undefined) setLocalMaximized(next);
    onMaximizedChange?.(next);
  }

  function togglePanel() {
    const open = !panelOpen;
    if (!open) setMaximized(false);
    setPanelOpen(open);
  }

  useImperativeHandle(ref, () => ({
    openSurface: id => bench.current?.openSurface(id),
    closeSurface: id => bench.current?.closeSurface(id),
    togglePanel,
  }));
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const stored = readLayout(storageKey);
    setLocalPanelOpen(current => stored.panelOpen ?? current);
    setDetailsOpen(current => stored.detailsOpen ?? current);
    setLocalMaximized(current => stored.maximized ?? current);
    setRestored(true);
  }, []);
  const previous = useRef<{ detailsOpen: boolean; maximized: boolean } | null>(null);
  useEffect(() => {
    if (!restored) return;
    const last = previous.current;
    previous.current = { detailsOpen, maximized };
    if (last && (last.detailsOpen !== detailsOpen || last.maximized !== maximized)) writeLayout(storageKey, previous.current);
  }, [restored, storageKey, detailsOpen, maximized]);
  useEffect(() => detailsCard.mount(), [detailsCard]);
  useEffect(() => {
    if (detailsInline) setPopoverOpen(false);
    detailsCard.stop();
  }, [detailsCard, detailsInline]);

  function detailsToggled(event: SyntheticEvent) {
    const open = popoverOpened(event.nativeEvent);
    setPopoverOpen(open);
    detailsCard.toggled(open);
  }

  function launcherKeys(event: KeyboardEvent) {
    const match = surfaceForShortcut(surfaces, event.key);
    if (!match) return;
    event.preventDefault();
    bench.current?.openSurface(match.id);
  }

  const open = panelOpen && surfaces.length > 0;
  const showDetails = detailsInline ? detailsOpen : popoverOpen;
  const hasDetails = details !== undefined;
  const logo = provider ? providerLogo(provider) : undefined;
  const panelLabel = panelOpen ? "Close the right panel" : "Open the right panel";
  const maximizeLabel = maximized ? "Restore panel size" : "Maximize panel";
  const detailsToggle = { type: "button", "data-slot": "agent-session-details-toggle", "aria-label": "Session details", title: "Session details", "aria-pressed": showDetails ? "true" : "false" } as const;

  return (
    <section
      {...attrs}
      data-slot="agent-session"
      aria-label={typeof rest["aria-label"] === "string" ? rest["aria-label"] : title}
      data-panel-open={open ? "" : undefined}
      data-maximized={open && maximized ? "" : undefined}
      data-details={hasDetails && showDetails ? (detailsInline ? "inline" : "popover") : undefined}
    >
      <Workbench
        {...slots}
        ref={bench}
        surfaces={surfaces}
        surface={surface}
        defaultSurface={defaultSurface}
        panelOpen={panelOpen}
        defaultWidth={defaultWidth}
        storageKey={storageKey}
        panelLabel="The right panel"
        onSurfaceChange={onSurfaceChange}
        onPanelOpenChange={togglePanel}
        renderSurface={renderSurface}
        panel-controls={(
          <button type="button" data-slot="agent-session-maximize" aria-label={maximizeLabel} title={maximizeLabel} aria-pressed={maximized ? "true" : "false"} onClick={() => setMaximized(!maximized)}>
            {maximized ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
          </button>
        )}
        launcher={(
          <div data-slot="agent-session-launcher" tabIndex={0} aria-label="Open a surface" onKeyDown={launcherKeys}>
            <div data-slot="agent-session-launcher-inner">
              <h3 data-slot="agent-session-launcher-title">Open a surface</h3>
              <div data-slot="agent-session-launcher-list">
                {surfaces.map(({ id, label, icon: Icon, shortcut }) => (
                  <button key={id} type="button" data-slot="agent-session-launcher-item" onClick={() => bench.current?.openSurface(id)}>
                    <Icon aria-hidden="true" />
                    <span data-slot="agent-session-launcher-label">{label}</span>
                    {shortcut ? <kbd data-slot="agent-session-kbd">{shortcut.toUpperCase()}</kbd> : null}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      >
        <div data-slot="agent-session-main">
          <header data-slot="agent-session-header">
            <div data-slot="agent-session-heading">
              {heading !== undefined
                ? heading
                : (
                    <>
                      <AgentSessionTitle>{title}</AgentSessionTitle>
                      {provider
                        ? (
                            <span data-slot="agent-session-provider" data-provider={provider}>
                              {logo
                                ? <svg data-slot="agent-session-provider-logo" aria-hidden="true" fill="currentColor" viewBox={logo.viewBox} xmlns="http://www.w3.org/2000/svg"><path d={logo.path} /></svg>
                                : <Bot aria-hidden="true" />}
                              <span>{agentSessionProviderLabel(provider)}</span>
                            </span>
                          )
                        : null}
                      {subtitle ? <span data-slot="agent-session-subtitle">{subtitle}</span> : null}
                    </>
                  )}
            </div>
            <div data-slot="agent-session-controls">
              {actions}
              {hasDetails && detailsInline
                ? <button {...detailsToggle} onClick={() => setDetailsOpen(!detailsOpen)}><SquareMenu aria-hidden="true" /></button>
                : hasDetails
                  ? <button {...detailsToggle} popoverTarget={detailsId}><SquareMenu aria-hidden="true" /></button>
                  : null}
              {!open && surfaces.length
                ? (
                    <button type="button" data-slot="agent-session-panel-toggle" aria-label={panelLabel} title={panelLabel} aria-pressed={panelOpen ? "true" : "false"} onClick={togglePanel}>
                      <PanelRight aria-hidden="true" />
                    </button>
                  )
                : null}
            </div>
          </header>
          <div ref={body} data-slot="agent-session-body">
            {bodySlot !== undefined
              ? bodySlot
              : (
                  <div data-slot="agent-session-scroll">
                    <div data-slot="agent-session-lane">{children}</div>
                  </div>
                )}
            {hasDetails && detailsInline && detailsOpen
              ? <aside key="inline" data-slot="agent-session-details" aria-label="Session details"><div data-slot="agent-session-details-card">{details}</div></aside>
              : null}
            {hasDetails && !detailsInline
              ? (
                  <aside key="popover" id={detailsId} ref={card} popover="auto" data-slot="agent-session-details" aria-label="Session details" onBeforeToggle={detailsToggled}>
                    {popoverOpen ? <div data-slot="agent-session-details-card">{details}</div> : null}
                  </aside>
                )
              : null}
          </div>
        </div>
      </Workbench>
    </section>
  );
}

export function AgentSessionTitle({ children, ...rest }: AgentSessionTitleProps) {
  return <h2 {...rest} data-slot="agent-session-title">{children}</h2>;
}

function AgentSessionUserMessage({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = isLongMessage(text);
  return (
    <div data-slot="agent-session-user">
      <h3 data-slot="agent-session-sr">You</h3>
      <div data-slot="agent-session-bubble" data-folded={long && !expanded ? "" : undefined}>
        <div data-slot="agent-session-bubble-text">{text}</div>
        {long
          ? <button type="button" data-slot="agent-session-bubble-more" aria-expanded={expanded ? "true" : "false"} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show more"}</button>
          : null}
      </div>
    </div>
  );
}

function hasContent(node: ReactNode): boolean {
  return Children.toArray(node).some(child => child !== "" && (!isValidElement<{ children?: ReactNode }>(child) || child.type !== Fragment || hasContent(child.props.children)));
}

export function AgentSessionWorkGroup({ label, entries, defaultOpen = false, detail, ...rest }: AgentSessionWorkGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
  const failed = failedSteps(entries);
  return (
    <div {...rest} data-slot="agent-session-work" data-open={open ? "" : undefined}>
      <button type="button" data-slot="agent-session-work-summary" aria-expanded={open ? "true" : "false"} onClick={() => setOpen(!open)}>
        <span>{label ?? stepsLabel(entries.length)}</span>
        {label ? <span data-slot="agent-session-work-count">{stepsLabel(entries.length)}</span> : null}
        {failed ? <span data-slot="agent-session-work-failed">{`${failed} failed`}</span> : null}
        <ChevronDown data-slot="agent-session-work-chevron" aria-hidden="true" />
      </button>
      {open
        ? (
            <div data-slot="agent-session-work-list">
              {entries.map((entry) => {
                const Icon = entry.status === "error" ? CircleX : kindIcons[entry.kind];
                const rowOpen = openRows.has(entry.id);
                const custom = entry.detail && rowOpen && detail !== undefined ? renderSlot(detail, { entry }) : undefined;
                const line = (
                  <>
                    <span data-slot="agent-session-work-icon" data-status={entry.status}><Icon aria-hidden="true" /></span>
                    <span data-slot="agent-session-work-label">
                      <span data-slot="agent-session-work-title">{entry.label}</span>
                      {entry.preview ? <span data-slot="agent-session-work-preview">{entry.preview}</span> : null}
                    </span>
                    {entry.trailing ? <span data-slot="agent-session-work-trailing">{entry.trailing}</span> : null}
                  </>
                );
                return (
                  <div key={entry.id} data-slot="agent-session-work-row" data-kind={entry.kind} data-open={rowOpen ? "" : undefined}>
                    {entry.detail
                      ? <button type="button" data-slot="agent-session-work-line" aria-expanded={rowOpen ? "true" : "false"} onClick={() => setOpenRows(toggled(openRows, entry.id))}>{line}</button>
                      : <div data-slot="agent-session-work-line">{line}</div>}
                    {entry.detail && rowOpen
                      ? hasContent(custom)
                        ? <div data-slot="agent-session-work-detail">{custom}</div>
                        : <pre data-slot="agent-session-work-detail">{entry.detail}</pre>
                      : null}
                  </div>
                );
              })}
            </div>
          )
        : null}
    </div>
  );
}

export function AgentSessionTimeline({ items, "item-user": itemUser, "item-assistant": itemAssistant, "item-work": itemWork, "item-divider": itemDivider, "work-detail": workDetail, ...rest }: AgentSessionTimelineProps) {
  return (
    <div {...rest} data-slot="agent-session-timeline">
      {items.map((item) => {
        const slotted = (node: ReactNode) => <div key={item.id} data-slot="agent-session-item">{node}</div>;
        if (item.type === "user" && itemUser !== undefined) return slotted(renderSlot(itemUser, { item }));
        if (item.type === "assistant" && itemAssistant !== undefined) return slotted(renderSlot(itemAssistant, { item }));
        if (item.type === "work" && itemWork !== undefined) return slotted(renderSlot(itemWork, { item }));
        if (item.type === "divider" && itemDivider !== undefined) return slotted(renderSlot(itemDivider, { item }));
        if (item.type === "user") return <AgentSessionUserMessage key={item.id} text={item.text} />;
        if (item.type === "assistant") return <div key={item.id} data-slot="agent-session-assistant"><Markdown value={item.text} /></div>;
        if (item.type === "divider") return <div key={item.id} data-slot="agent-session-divider" role="separator">{item.label}</div>;
        return <AgentSessionWorkGroup key={item.id} label={item.label} entries={item.entries} defaultOpen={item.defaultOpen} detail={workDetail} />;
      })}
    </div>
  );
}

export function AgentSessionDetailsSection({ title, actions, children, ...rest }: AgentSessionDetailsSectionProps) {
  return (
    <section {...rest} data-slot="agent-session-details-section">
      {title || actions !== undefined
        ? (
            <div data-slot="agent-session-section-heading">
              {title ? <h3>{title}</h3> : null}
              {actions !== undefined ? <div data-slot="agent-session-section-actions">{actions}</div> : null}
            </div>
          )
        : null}
      <div data-slot="agent-session-section-rows">{children}</div>
    </section>
  );
}

export function AgentSessionDetailsRow({ label, value, href, tone = "neutral", title, icon, children, ...rest }: AgentSessionDetailsRowProps) {
  const interactive = Boolean(href || rest.onClick);
  const row = { ...rest, "data-slot": "agent-session-details-row", "data-interactive": interactive ? "" : undefined, "data-tone": tone === "neutral" ? undefined : tone, title };
  const content = (
    <>
      {icon !== undefined ? <span data-slot="agent-session-row-icon" aria-hidden="true">{icon}</span> : null}
      <span data-slot="agent-session-row-label">{children ?? label}</span>
      {value !== undefined ? <span data-slot="agent-session-row-value">{value}</span> : null}
    </>
  );
  if (href) return <a {...row} href={href}>{content}</a>;
  return interactive ? <button {...row} type="button">{content}</button> : <div {...row}>{content}</div>;
}
