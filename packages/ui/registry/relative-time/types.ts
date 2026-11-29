import type { RelativeTimeFormat, RelativeTimeValue } from "@vite-hub/ui/headless";

export interface RelativeTimeProps {
  at: RelativeTimeValue;
  threshold?: string;
  format?: RelativeTimeFormat;
  locale?: string;
  plain?: boolean;
}
