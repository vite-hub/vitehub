import { uiErrorDiagnostics } from "../error-diagnostics.ts";

export type DescribeTimeOptions = {
  /** The moment to measure from, as a date, an ISO string, or milliseconds. Defaults to the moment of the call. */
  now?: Date | string | number;
  /** How far from now a date stops reading as relative, as a number and a unit (`3w`), or `none`. Default `3w`. */
  threshold?: string;
  /** A BCP 47 tag for the words and the date format. Default `en-US`. */
  locale?: string;
  /**
   * An IANA zone for the time of day and for which day is today. Defaults to the runtime's zone, which in a browser is
   * the reader's. Local times in a clock gap are invalid; repeated times use the earlier instant.
   */
  timeZone?: string;
  /** How long the words are, as `Intl.RelativeTimeFormat` takes it: `long` ("3 weeks ago"), `short` ("3 wk. ago"), or `narrow`. Default `long`. */
  style?: Intl.RelativeTimeFormatStyle;
  /** Whether to format the tooltip text (`tip`). Set `false` when the caller never renders a tooltip. Default `true`. */
  includeTip?: boolean;
};

/**
 * A date as a reader would see it. `datetime` is the ISO date (or the UTC instant, with a time), `label` what the page
 * shows, `tip` the tooltip's text, and `mode` whether `label` is relative words or a date.
 */
export type TimeDescription = {
  datetime: string;
  mode: "relative" | "absolute";
  label: string;
  tip: string;
};

const SECOND = 1e3;
const MINUTE = 6e4;
const HOUR = 36e5;
const DAY = 864e5;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

const UNITS = new Map<string, number>([
  ["s", SECOND],
  ["m", MINUTE],
  ["h", HOUR],
  ["d", DAY],
  ["w", WEEK],
  ["mo", MONTH],
  ["y", YEAR],
]);

const THRESHOLD_PATTERN = /^(\d+(?:\.\d+)?)\s*(s|m|h|d|w|mo|y)$/i;
const NONE_THRESHOLD_PATTERN = /^(none|never)$/i;
const ISO_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;
const UTC_ZONES = new Set(["utc", "etc/utc", "gmt", "etc/gmt"]);

function isUtcZone(zone: string | undefined): boolean {
  return typeof zone === "string" && UTC_ZONES.has(zone.toLowerCase());
}

const DATE_TIME_FORMATS = {
  parts: {
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  },
  short: { day: "numeric", month: "short" },
  shortYear: { day: "numeric", month: "short", year: "numeric" },
  clock: { hour: "numeric", minute: "2-digit", timeZoneName: "short" },
  fullWall: { weekday: "short", day: "numeric", month: "short", year: "numeric" },
  fullInstant: {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

export type CachedDateTimeFormatKind = keyof typeof DATE_TIME_FORMATS;

export const MAX_FORMATTER_CACHE_SIZE = 64;

const relativeTimeFormatCache = new Map<string, Intl.RelativeTimeFormat>();
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();

let defaultTimeZone: string | undefined;
let defaultTimeZoneEnv: string | undefined;
let hasDefaultTimeZoneEnv = false;

function getCached<T>(cache: Map<string, T>, key: string, create: () => T): T {
  const existing = cache.get(key);
  if (existing !== undefined) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const created = create();
  if (cache.size >= MAX_FORMATTER_CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, created);
  return created;
}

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

function getRelativeTimeFormat(locale: string, style: Intl.RelativeTimeFormatStyle): Intl.RelativeTimeFormat {
  return getCached(
    relativeTimeFormatCache,
    `${locale}\0${style}`,
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto", style }),
  );
}

export function getCachedDateTimeFormat(
  kind: CachedDateTimeFormatKind,
  locale: string,
  timeZone: string,
): Intl.DateTimeFormat {
  return getCached(
    dateTimeFormatCache,
    `${kind}\0${locale}\0${timeZone}`,
    () => new Intl.DateTimeFormat(locale, { timeZone, ...DATE_TIME_FORMATS[kind] }),
  );
}

export function getDescribeTimeCacheSizes(): { dateTime: number; relativeTime: number } {
  return {
    dateTime: dateTimeFormatCache.size,
    relativeTime: relativeTimeFormatCache.size,
  };
}

/**
 * Describes a date or an instant against `now`: "3 days ago" with the full date as its tip while it's closer than
 * `threshold`, and from there on "Oct 12" ("Oct 12, 2025" in another year) with the relative words as its tip. A date
 * alone (`2026-10-12`) counts whole calendar days in `timeZone`, and a time with no offset is read in that zone.
 * Returns `undefined` for a value it can't read, and throws an error for a `threshold`, `now`, `locale`, or
 * `timeZone` it can't read.
 */
export function describeTime(
  at: Date | string | number,
  options: DescribeTimeOptions = {},
): TimeDescription | undefined {
  const { threshold = "3w", locale = "en-US", style = "long", includeTip = true } = options;
  const [, amount, unit] = THRESHOLD_PATTERN.exec(threshold) ?? [];
  const limit = NONE_THRESHOLD_PATTERN.test(threshold)
    ? Number.POSITIVE_INFINITY
    : amount && unit
      ? Number(amount) * (UNITS.get(unit.toLowerCase()) ?? Number.NaN)
      : Number.NaN;
  if (Number.isNaN(limit))
    throw uiErrorDiagnostics.UI_RELATIVE_TIME_THRESHOLD_INVALID({ threshold });
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  if (!Number.isFinite(now))
    throw uiErrorDiagnostics.UI_RELATIVE_TIME_NOW_INVALID();
  const zone = options.timeZone ?? resolveDefaultTimeZone();
  const relative = getRelativeTimeFormat(locale, style);
  const utc = isUtcZone(zone);
  const partsFormatter = utc ? undefined : getCachedDateTimeFormat("parts", "en-US", zone);

  const parts = (moment: number) => {
    let year = 0;
    let month = 0;
    let day = 0;
    let hour = 0;
    let minute = 0;
    let second = 0;
    for (const part of partsFormatter!.formatToParts(moment)) {
      switch (part.type) {
        case "year": year = Number(part.value); break;
        case "month": month = Number(part.value); break;
        case "day": day = Number(part.value); break;
        case "hour": hour = Number(part.value); break;
        case "minute": minute = Number(part.value); break;
        case "second": second = Number(part.value); break;
      }
    }
    return { year, month, day, hour, minute, second };
  };
  const offsetFromParts = (p: ReturnType<typeof parts>, moment: number) =>
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(moment / 1e3) * 1e3;
  const offsetAt = (moment: number) => offsetFromParts(parts(moment), moment);

  const read = (value: string): { at: number; wall: boolean } | undefined => {
    const match = ISO_DATE_TIME_PATTERN.exec(value);
    if (!match) return undefined;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4] ?? 0);
    const minute = Number(match[5] ?? 0);
    const second = Number(match[6] ?? 0);
    const stamp = Date.UTC(
      year,
      month - 1,
      day,
      hour,
      minute,
      second,
      Number((match[7] ?? "").slice(0, 3).padEnd(3, "0")),
    );
    const check = new Date(stamp);
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    )
      return undefined;
    if (match[4] === undefined) return { at: Math.floor(stamp / DAY) * DAY, wall: true };
    const offset = match[8];
    if (offset?.toUpperCase() === "Z") return { at: stamp, wall: false };
    if (offset) {
      const digits = offset.replace(/\D/g, "");
      const hours = Number(digits.slice(0, 2));
      const rest = Number(digits.slice(2));
      if (hours > 23 || rest > 59) return undefined;
      return {
        at: stamp - (offset.startsWith("-") ? -1 : 1) * (hours * 60 + rest) * 6e4,
        wall: false,
      };
    }
    if (utc) return { at: stamp, wall: false };
    const candidates = new Set(
      [stamp - DAY, stamp, stamp + DAY].map((moment) => stamp - offsetAt(moment)),
    );
    const found = [...candidates]
      .filter((moment) => moment + offsetAt(moment) === stamp)
      .sort((a, b) => a - b)[0];
    return found === undefined ? undefined : { at: found, wall: false };
  };

  const nowParts = utc ? undefined : parts(now);
  const today = utc ? Math.floor(now / DAY) : Math.floor((now + offsetFromParts(nowParts!, now)) / DAY);
  const instant = typeof at === "string" ? Number.NaN : new Date(at).getTime();
  const when =
    typeof at === "string"
      ? read(at.trim())
      : Number.isFinite(instant)
        ? { at: instant, wall: false }
        : undefined;
  if (!when) return undefined;

  const distance = when.wall ? (when.at / DAY - today) * DAY : when.at - now;
  const absolute = Math.abs(distance) >= limit;
  let words = "";
  if (!absolute || includeTip) {
    const size = when.wall ? Math.max(Math.abs(distance), DAY) : Math.abs(distance);
    const [name, per]: [Intl.RelativeTimeFormatUnit, number] =
      size < MINUTE
        ? ["second", SECOND]
        : size < HOUR
          ? ["minute", MINUTE]
          : size < DAY
            ? ["hour", HOUR]
            : size < WEEK
              ? ["day", DAY]
              : size < MONTH
                ? ["week", WEEK]
                : size < YEAR
                  ? ["month", MONTH]
                  : ["year", YEAR];
    words = relative.format(Math.trunc(distance / per) || 0, name);
  }
  const formatZone = when.wall ? "UTC" : zone;
  const format = (kind: CachedDateTimeFormatKind) =>
    getCachedDateTimeFormat(kind, locale, formatZone).format(when.at);
  const whenDate = new Date(when.at);
  const label = absolute
    ? format(
        (when.wall || utc ? whenDate.getUTCFullYear() : parts(when.at).year) === (utc ? new Date(now).getUTCFullYear() : nowParts!.year)
          ? "short"
          : "shortYear",
      )
    : words;
  return {
    datetime: when.wall
      ? whenDate.toISOString().slice(0, 10)
      : whenDate.toISOString().replace(/\.000Z$/, "Z"),
    mode: absolute ? "absolute" : "relative",
    label,
    tip: !includeTip
      ? ""
      : !absolute
        ? format(when.wall ? "fullWall" : "fullInstant")
        : when.wall
          ? words
          : `${words} · ${format("clock")}`,
  };
}
