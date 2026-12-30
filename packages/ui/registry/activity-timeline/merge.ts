import type { ActivityTimelineDay, ActivityTimelineEvent, ActivityTimelineOrder } from "./types.ts";

const MAX_FORMATTER_CACHE = 64;
const UTC_ZONES = new Set(["utc", "etc/utc", "gmt", "etc/gmt"]);
const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>();
const dayLabelFormatters = new Map<string, Intl.DateTimeFormat>();

function isUtcZone(zone: string): boolean {
  return UTC_ZONES.has(zone.toLowerCase());
}

function utcDayKey(ms: number): string | undefined {
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  if (year < 1000 || year > 9999) return undefined;
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  return `${year}-${month < 10 ? "0" : ""}${month}-${day < 10 ? "0" : ""}${day}`;
}

let defaultTimeZone: string | undefined;
let defaultTimeZoneEnv: string | undefined;
let hasDefaultTimeZoneEnv = false;

function resolveDefaultTimeZone(): string {
  if (typeof process !== "undefined" && process.env) {
    const tz = process.env.TZ;
    if (defaultTimeZone !== undefined && hasDefaultTimeZoneEnv && tz === defaultTimeZoneEnv) {
      return defaultTimeZone;
    }
    defaultTimeZoneEnv = tz;
    hasDefaultTimeZoneEnv = true;
    defaultTimeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return defaultTimeZone;
  }
  return (defaultTimeZone ??= new Intl.DateTimeFormat().resolvedOptions().timeZone);
}

function getCachedFormatter(cache: Map<string, Intl.DateTimeFormat>, key: string, create: () => Intl.DateTimeFormat): Intl.DateTimeFormat {
  const existing = cache.get(key);
  if (existing !== undefined) return existing;
  const created = create();
  if (cache.size >= MAX_FORMATTER_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, created);
  return created;
}

function timestamp(at: ActivityTimelineEvent["at"]): number {
  if (typeof at === "number") return at;
  if (at instanceof Date) return at.getTime();
  return Date.parse(at);
}

export function activityDayFormatter(locale: string): Intl.DateTimeFormat {
  return getCachedFormatter(
    dayLabelFormatters,
    locale,
    () => new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }),
  );
}

export function mergeActivity<T extends ActivityTimelineEvent>(lists: readonly (readonly T[])[], order: ActivityTimelineOrder = "oldest"): T[] {
  const direction = order === "newest" ? -1 : 1;
  const keyed: Array<{ event: T; time: number }> = [];
  for (const list of lists) {
    for (const event of list) keyed.push({ event, time: timestamp(event.at) });
  }
  keyed.sort((a, b) => direction * (a.time - b.time));
  return keyed.map(entry => entry.event);
}

export function groupActivityByDay<T extends ActivityTimelineEvent>(events: readonly T[], timeZone?: string): ActivityTimelineDay<T>[] {
  const zone = timeZone ?? resolveDefaultTimeZone();
  const utc = isUtcZone(zone);
  let format: Intl.DateTimeFormat | undefined;
  const getFormat = () => (format ??= getCachedFormatter(
    dayKeyFormatters,
    zone,
    () => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }),
  ));
  const days: ActivityTimelineDay<T>[] = [];
  for (const event of events) {
    const ms = timestamp(event.at);
    const day = (utc ? utcDayKey(ms) : undefined) ?? getFormat().format(ms);
    const last = days.at(-1);
    if (last?.day === day) last.events.push(event);
    else days.push({ day, events: [event] });
  }
  return days;
}
