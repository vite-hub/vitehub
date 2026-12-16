import { type App, computed, type ComputedRef, inject, onBeforeUnmount, onMounted, provide, type Ref, ref, shallowRef } from "vue";
import { describeTime, type TimeDescription } from "../internal/describe-time.ts";
import { holdSharedNow, relativeNowKey, releaseSharedNow } from "../internal/relative-now.ts";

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
}

/** The words of a `RelativeTime`, and its tooltip text once the reader's zone is known. */
export interface RelativeTimeState {
  time: ComputedRef<TimeDescription | undefined>;
  tip: ComputedRef<string | undefined>;
}

/**
 * Gives every `RelativeTime` below the clock that it counts from, in milliseconds. The server and the browser must
 * start from the same value, so the first render in the browser matches the HTML. The `vite-hub/ui/nuxt` module gives
 * one: the request time from the payload, then the browser clock every 30 s while the tab is visible. Call it in
 * `setup()`, or pass the `app` to call it from a plugin.
 */
export function provideRelativeNow(now: Readonly<Ref<number>>, app?: App): void {
  if (app) app.provide(relativeNowKey, now);
  else provide(relativeNowKey, now);
}

/** The shared clock from `provideRelativeNow` or the Nuxt plugin, if installed. */
export function injectRelativeNow() {
  return inject(relativeNowKey, undefined);
}

const NOW_WINDOW = 60_000;

/**
 * The words of a moment that stay current: "5 minutes ago" while it is less than `threshold` away, then "Oct 12", or
 * "Oct 12, 2025" in another year. Until it mounts, a date is the UTC one, so the server and the first render in the
 * browser agree. Without a provided clock, it shows the date alone until the browser clock is known.
 */
export function useRelativeTime(options: () => RelativeTimeOptions): RelativeTimeState {
  const provided = injectRelativeNow();
  const fallback = shallowRef<Readonly<Ref<number>>>();
  const mounted = ref(false);
  onMounted(() => {
    if (!provided) fallback.value = holdSharedNow();
    mounted.value = true;
  });
  onBeforeUnmount(() => {
    if (fallback.value) releaseSharedNow();
  });

  const now = computed(() => provided?.value ?? fallback.value?.value);
  const describe = (timeZone?: string) => {
    const at = now.value;
    if (at === undefined) return undefined;
    const { at: value, format, locale, threshold } = options();
    const settings = { locale, style: format, threshold, timeZone };
    const time = describeTime(value, { ...settings, now: at });
    if (!time?.datetime.includes("T")) return time;
    const instant = Date.parse(time.datetime);
    return Math.abs(instant - at) < NOW_WINDOW ? describeTime(value, { ...settings, now: instant }) : time;
  };
  const date = computed(() => {
    const { at, locale } = options();
    const time = describeTime(at, { locale, now: 0, threshold: "none", timeZone: "UTC" });
    if (!time) return undefined;
    const label = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC", year: "numeric" })
      .format(Date.parse(time.datetime));
    return { ...time, label, mode: "absolute" as const };
  });
  return {
    time: computed(() => describe(mounted.value ? undefined : "UTC") ?? date.value),
    tip: computed(() => (mounted.value ? describe()?.tip : undefined)),
  };
}
