import type { RelativeTimeFormat, RelativeTimeValue } from "../../src/headless/relative-time.ts";

export interface RelativeTimeProps {
  at: RelativeTimeValue;
  threshold?: string;
  format?: RelativeTimeFormat;
  locale?: string;
  plain?: boolean;
}
