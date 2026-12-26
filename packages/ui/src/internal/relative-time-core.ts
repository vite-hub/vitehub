import { describeTime, getCachedDateTimeFormat, type TimeDescription } from "./describe-time.ts";

/** A moment: milliseconds, a `Date`, or an ISO string. A date alone, such as `2026-10-12`, is a calendar day. */
export type RelativeTimeValue = number | string | Date;
/** How long the words are: `long` ("3 weeks ago"), `short` ("3 wk. ago"), or `narrow` ("3w ago"). */
export type RelativeTimeFormat = "long" | "short" | "narrow";

/** What `useRelativeTime()` reads on every render. */
export interface RelativeTimeOptions {
  at: RelativeTimeValue;
  /** How far from now the label becomes a date, as a number and a unit (`s`, `m`, `h`, `d`, `w`, `mo`, `y`), or `none`. */
  threshold: string;
  format: RelativeTimeFormat;
  /** A BCP 47 tag for the words and the date. */
  locale: string;
  /** Whether to compute tooltip text (`tip`) once mounted. Set `false` for plain renders. Default `true`. */
  includeTip?: boolean;
}

/** The words of a moment, and its tooltip text once the reader's zone is known. */
export interface RelativeTimeView {
  time: TimeDescription | undefined;
  tip: string | undefined;
}

/** How often the clock moves. The words change by the minute at most, so twice a minute is enough. */
export const relativeNowInterval = 30_000;

const NOW_WINDOW = 60_000;

function describeFrom(options: RelativeTimeOptions, now: number | undefined, timeZone: string | undefined, includeTip: boolean): TimeDescription | undefined {
  if (now === undefined) return undefined;
  const { at, format, locale, threshold } = options;
  const settings = { includeTip, locale, style: format, threshold, timeZone };
  const time = describeTime(at, { ...settings, now });
  if (!time?.datetime.includes("T")) return time;
  const instant = typeof at === "number" ? at : at instanceof Date ? at.getTime() : Date.parse(time.datetime);
  return Math.abs(instant - now) < NOW_WINDOW ? describeTime(at, { ...settings, now: instant }) : time;
}

function describeDate({ at, locale }: RelativeTimeOptions): TimeDescription | undefined {
  const time = describeTime(at, { includeTip: false, locale, now: 0, threshold: "none", timeZone: "UTC" });
  if (!time) return undefined;
  const label = getCachedDateTimeFormat("shortYear", locale, "UTC").format(Date.parse(time.datetime));
  return { ...time, label, mode: "absolute" };
}

/**
 * The words of a moment counted from `now`. Until `mounted`, a date is the UTC one and there is no tooltip text, so the
 * server and the first render in the browser agree. Without `now`, it is the date alone.
 */
export function relativeTimeView(options: RelativeTimeOptions, now: number | undefined, mounted: boolean): RelativeTimeView {
  const includeTip = mounted && options.includeTip !== false;
  const described = describeFrom(options, now, mounted ? undefined : "UTC", includeTip);
  return {
    time: described ?? describeDate(options),
    tip: includeTip ? described?.tip : undefined,
  };
}

/**
 * Gives `onNow` the browser clock, then again every 30 s while the page is visible. A hidden page stops the timer, and
 * the page showing again moves the clock at once. Returns the function that stops it.
 */
export function startClock(onNow: (now: number) => void): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => onNow(Date.now());
  const pause = () => clearInterval(timer);
  const resume = () => {
    pause();
    tick();
    timer = setInterval(tick, relativeNowInterval);
  };
  const onVisibility = () => (document.visibilityState === "hidden" ? pause() : resume());
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();
  return () => {
    pause();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

const watchers = new Set<(now: number) => void>();
let sharedNow = 0;
let stopShared: (() => void) | undefined;

/**
 * Gives `onNow` the one clock that every mounted `RelativeTime` without a provided clock counts from. The clock runs
 * while it has a watcher. Returns the function that stops watching.
 */
export function watchSharedNow(onNow: (now: number) => void): () => void {
  watchers.add(onNow);
  if (watchers.size === 1) {
    stopShared = startClock((now) => {
      sharedNow = now;
      for (const watcher of watchers) watcher(now);
    });
  }
  else {
    onNow(sharedNow);
  }
  return () => {
    watchers.delete(onNow);
    if (!watchers.size) stopShared?.();
  };
}
