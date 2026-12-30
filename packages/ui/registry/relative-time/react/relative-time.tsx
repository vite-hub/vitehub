"use client";

import "../../core/vitehub.css";
import "../relative-time.css";
import { createContext, useContext, useEffect, useState } from "react";
import type { ComponentType, HTMLAttributes, Ref } from "react";
import { relativeTimeView, watchSharedNow } from "../../../src/internal/relative-time-core.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { RelativeTimeProps as RelativeTimeContract } from "../types.ts";
import type { RelativeTimeTooltipProps } from "./relative-time-tooltip.tsx";

export type RelativeTimeProps = ReactProps<RelativeTimeContract> & Omit<HTMLAttributes<HTMLTimeElement>, "children"> & { "data-slot"?: string; ref?: Ref<HTMLTimeElement> };

export const RelativeNow = createContext<number | undefined>(undefined);

type TooltipComponent = ComponentType<RelativeTimeTooltipProps>;

let loadedTooltip: TooltipComponent | undefined;
let pendingTooltip: Promise<TooltipComponent> | undefined;

function loadTooltip(): Promise<TooltipComponent> {
  return (pendingTooltip ??= import("./relative-time-tooltip.tsx").then(
    (module) => (loadedTooltip = module.default),
    (error) => {
      pendingTooltip = undefined;
      throw error;
    },
  ));
}

export function RelativeTime({ at, threshold = "3w", format = "long", locale = "en", plain = false, ref, ...rest }: RelativeTimeProps) {
  const provided = useContext(RelativeNow);
  const [mounted, setMounted] = useState(false);
  const [shared, setShared] = useState<number>();
  const [TooltipView, setTooltipView] = useState<TooltipComponent | undefined>(() => loadedTooltip);
  const clocked = provided !== undefined;
  useEffect(() => {
    setMounted(true);
    if (!clocked) return watchSharedNow(setShared);
  }, [clocked]);
  useEffect(() => {
    if (plain || TooltipView) return;
    let active = true;
    void loadTooltip().then(
      (component) => {
        if (active) setTooltipView(() => component);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [plain, TooltipView]);

  const includeTip = mounted && !plain && TooltipView !== undefined;
  const { time, tip } = relativeTimeView({ at, threshold, format, locale, includeTip }, provided ?? shared, mounted);

  if (!time) return <time data-slot="relative-time" {...rest} ref={ref}>{String(at)}</time>;
  if (plain || !mounted || !TooltipView) {
    return <time data-slot="relative-time" {...rest} ref={ref} data-mode={time.mode} dateTime={time.datetime}>{time.label}</time>;
  }
  return <TooltipView datetime={time.datetime} label={time.label} mode={time.mode} rest={rest} timeRef={ref} tip={tip} />;
}
