"use client";

import "../../core/vitehub.css";
import "../browser-frame.css";
import { TooltipTrigger } from "@ui-sdk/react/tooltip";
import { ExternalLink, Globe, LoaderCircle, Monitor, RefreshCw, Ruler, Smartphone } from "lucide-react";
import type { ReactNode } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import { renderSlot, useModel } from "../../core/react/props.ts";
import { DeviceFrame } from "../../device-frame/react/index.ts";
import { Tooltip } from "../../tooltip/react/index.ts";
import type { BrowserFrameButtonProps, BrowserFrameControl, BrowserFrameEmits, BrowserFrameProps as BrowserFrameContract, BrowserFrameSlots } from "../types.ts";

export type BrowserFrameProps = ReactProps<BrowserFrameContract, BrowserFrameEmits, BrowserFrameSlots>;

const viewports = [
  { id: "desktop", label: "Desktop", icon: Monitor },
  { id: "mobile", label: "Mobile", icon: Smartphone },
] as const;

function BrowserFrameButton({ label, href, pressed, loading = false, onClick, children }: BrowserFrameButtonProps & { onClick?: () => void; children: ReactNode }) {
  return (
    <Tooltip label={label}>
      <TooltipTrigger
        render={href
          ? <a aria-label={label} data-slot="browser-frame-button" href={href} rel="noopener" target="_blank" type={undefined} />
          : <button aria-busy={loading ? "true" : undefined} aria-label={label} aria-pressed={pressed === undefined ? undefined : pressed ? "true" : "false"} data-slot="browser-frame-button" aria-disabled={loading ? "true" : undefined} type="button" onClick={onClick} />}
      >
        {children}
      </TooltipTrigger>
    </Tooltip>
  );
}

export function BrowserFrame({
  url,
  href,
  loading = false,
  controls = ["reload", "address", "viewport", "rulers", "open"],
  viewport: boundViewport,
  defaultViewport = "desktop",
  rulers: boundRulers,
  defaultRulers = false,
  breakpoints,
  label = "Browser",
  reloadLabel = "Reload",
  viewportLabel = "Viewport",
  rulersLabel = "Rulers",
  openLabel = "Open in a new tab",
  onReload,
  onViewportChange,
  onRulersChange,
  start,
  actions,
  end,
  "address-leading": addressLeading,
  "address-trailing": addressTrailing,
  children,
}: BrowserFrameProps) {
  const [viewport, setViewport] = useModel(boundViewport, defaultViewport, onViewportChange);
  const [rulers, setRulers] = useModel(boundRulers, defaultRulers, onRulersChange);
  const has = (control: BrowserFrameControl) => controls.includes(control);

  return (
    <div data-slot="browser-frame" data-rulers={rulers ? "" : undefined} data-viewport={viewport}>
      {controls.length || start !== undefined || actions !== undefined || end !== undefined
        ? (
            <div aria-label={label} data-slot="browser-frame-bar" role="group">
              {has("dots") ? <span aria-hidden="true" data-slot="browser-frame-dots"><span /><span /><span /></span> : null}
              {start}
              {has("reload")
                ? (
                    <BrowserFrameButton label={reloadLabel} loading={loading} onClick={() => loading || onReload?.()}>
                      {loading ? <LoaderCircle aria-hidden="true" data-slot="browser-frame-spinner" strokeWidth={1.75} /> : <RefreshCw aria-hidden="true" strokeWidth={1.75} />}
                    </BrowserFrameButton>
                  )
                : null}
              {has("address")
                ? (
                    <div data-slot="browser-frame-address">
                      {addressLeading ?? <Globe aria-hidden="true" data-slot="browser-frame-address-icon" strokeWidth={1.75} />}
                      <span data-slot="browser-frame-url" title={url}>{url}</span>
                      {addressTrailing}
                    </div>
                  )
                : null}
              {actions}
              {has("viewport")
                ? (
                    <div aria-label={viewportLabel} data-slot="browser-frame-viewports" role="group">
                      {viewports.map((item) => (
                        <BrowserFrameButton key={item.id} label={item.label} pressed={viewport === item.id} onClick={() => setViewport(item.id)}>
                          <item.icon aria-hidden="true" strokeWidth={1.75} />
                        </BrowserFrameButton>
                      ))}
                    </div>
                  )
                : null}
              {has("rulers")
                ? (
                    <BrowserFrameButton label={rulersLabel} pressed={rulers} onClick={() => setRulers(!rulers)}>
                      <Ruler aria-hidden="true" strokeWidth={1.75} />
                    </BrowserFrameButton>
                  )
                : null}
              {has("open") && href
                ? (
                    <BrowserFrameButton href={href} label={openLabel}>
                      <ExternalLink aria-hidden="true" strokeWidth={1.75} />
                    </BrowserFrameButton>
                  )
                : null}
              {end}
            </div>
          )
        : null}
      <DeviceFrame breakpoints={breakpoints} defaultValue={{ on: true }} disabled={viewport !== "mobile"} rulers={rulers} toolbar={null}>
        {(page) => renderSlot(children, { ...page, viewport })}
      </DeviceFrame>
    </div>
  );
}
