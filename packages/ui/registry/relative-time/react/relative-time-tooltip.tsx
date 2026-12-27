"use client";

import { TooltipTrigger } from "@ui-sdk/react/tooltip";
import type { HTMLAttributes, Ref } from "react";
import { assignRef } from "../../core/react/refs.ts";
import { Tooltip } from "../../tooltip/react/index.ts";

export interface RelativeTimeTooltipProps {
  datetime: string;
  label: string;
  mode: string;
  tip: string | undefined;
  rest: Omit<HTMLAttributes<HTMLTimeElement>, "children"> & { "data-slot"?: string };
  timeRef?: Ref<HTMLTimeElement>;
}

export default function RelativeTimeTooltip({ datetime, label, mode, tip, rest, timeRef }: RelativeTimeTooltipProps) {
  return (
    <Tooltip label={tip}>
      <TooltipTrigger
        render={({ type: _type, children, ref: anchor, ...part }) => (
          <time
            {...(tip ? part : {})}
            {...rest}
            ref={(node) => {
              assignRef(anchor, node);
              assignRef(timeRef, node);
            }}
            data-mode={mode}
            data-slot={rest["data-slot"] ?? "relative-time"}
            dateTime={datetime}
          >
            {children}
          </time>
        )}
      >
        {label}
      </TooltipTrigger>
    </Tooltip>
  );
}
