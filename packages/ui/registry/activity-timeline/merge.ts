import type { ActivityTimelineDay, ActivityTimelineEvent, ActivityTimelineOrder } from "./types.ts";

const time = (event: ActivityTimelineEvent) => new Date(event.at).getTime();

export function mergeActivity<T extends ActivityTimelineEvent>(lists: readonly (readonly T[])[], order: ActivityTimelineOrder = "oldest"): T[] {
  const direction = order === "newest" ? -1 : 1;
  return lists.flat().sort((a, b) => direction * (time(a) - time(b)));
}

export function groupActivityByDay<T extends ActivityTimelineEvent>(events: readonly T[], timeZone?: string): ActivityTimelineDay<T>[] {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const days: ActivityTimelineDay<T>[] = [];
  for (const event of events) {
    const day = format.format(new Date(event.at));
    const last = days.at(-1);
    if (last?.day === day) last.events.push(event);
    else days.push({ day, events: [event] });
  }
  return days;
}
