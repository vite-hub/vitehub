import type { RelativeTimeFormat, RelativeTimeValue } from "../../src/internal/relative-time-core.ts";

export interface RelativeTimeProps {
  at: RelativeTimeValue;
  threshold?: string;
  format?: RelativeTimeFormat;
  locale?: string;
  plain?: boolean;
}
