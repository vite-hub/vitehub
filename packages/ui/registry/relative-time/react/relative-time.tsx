"use client";

import "../../core/vitehub.css";
import "../relative-time.css";
import { TooltipTrigger } from "@ui-sdk/react/tooltip";
import { createContext, useContext, useEffect, useState } from "react";
import type { HTMLAttributes, Ref } from "react";
import { relativeTimeView, watchSharedNow } from "../../../src/internal/relative-time-core.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { assignRef } from "../../core/react/refs.ts";
import { Tooltip } from "../../tooltip/react/index.ts";
import type { RelativeTimeProps as RelativeTimeContract } from "../types.ts";

export type RelativeTimeProps = ReactProps<RelativeTimeContract> & Omit<HTMLAttributes<HTMLTimeElement>, "children"> & { "data-slot"?: string; ref?: Ref<HTMLTimeElement> };

export const RelativeNow = createContext<number | undefined>(undefined);

export function RelativeTime({ at, threshold = "3w", format = "long", locale = "en", plain = false, ref, ...rest }: RelativeTimeProps) {
  const provided = useContext(RelativeNow);
  const [mounted, setMounted] = useState(false);
  const [shared, setShared] = useState<number>();
  const clocked = provided !== undefined;
  useEffect(() => {
    setMounted(true);
    if (!clocked) return watchSharedNow(setShared);
  }, [clocked]);
  const { time, tip } = relativeTimeView({ at, threshold, format, locale, includeTip: !plain }, provided ?? shared, mounted);

  if (!time) return <time data-slot="relative-time" {...rest} ref={ref}>{String(at)}</time>;
  if (plain) return <time data-slot="relative-time" {...rest} ref={ref} data-mode={time.mode} dateTime={time.datetime}>{time.label}</time>;
  return (
    <Tooltip label={tip}>
      <TooltipTrigger
        render={({ type: _type, children, ref: anchor, ...part }) => (
          <time
            {...(tip ? part : {})}
            {...rest}
            ref={(node) => {
              assignRef(anchor, node);
              assignRef(ref, node);
            }}
            data-mode={time.mode}
            data-slot={rest["data-slot"] ?? "relative-time"}
            dateTime={time.datetime}
          >
            {children}
          </time>
        )}
      >
        {time.label}
      </TooltipTrigger>
    </Tooltip>
  );
}
