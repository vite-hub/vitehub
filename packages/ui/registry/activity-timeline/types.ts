import type { RelativeTimeProps } from "../relative-time/index.ts";

export type ActivityTimelineSource = "pull_request" | "ticket" | "comment" | "check" | (string & {});
export type ActivityTimelineOrder = "newest" | "oldest";

export interface ActivityTimelinePerson {
  login: string;
  name?: string;
  avatarUrl?: string;
  url?: string;
}

export interface ActivityTimelineEvent {
  id: string;
  source: ActivityTimelineSource;
  kind?: string;
  at: RelativeTimeProps["at"];
  actor?: ActivityTimelinePerson;
  summary: string;
  url?: string;
  selectable?: boolean;
}

export interface ActivityTimelineDay<T extends ActivityTimelineEvent = ActivityTimelineEvent> {
  day: string;
  events: T[];
}

export interface ActivityTimelineProps {
  events: readonly ActivityTimelineEvent[];
  order?: ActivityTimelineOrder;
  timeZone?: string;
  locale?: string;
  loading?: boolean;
  label?: string;
  emptyLabel?: string;
}

export interface ActivityTimelineEmits {
  select: [selection: { item: ActivityTimelineEvent; event: MouseEvent }];
}

export interface ActivityTimelineSlots {
  icon?: (props: { event: ActivityTimelineEvent }) => unknown;
  empty?: () => unknown;
}
