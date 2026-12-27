// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from "vitest";
import { type RelativeTimeOptions, relativeTimeView, watchSharedNow } from "../src/internal/relative-time-core.ts";

const now = Date.parse("2026-11-04T12:00:00Z");
const day = 86_400_000;
const timeZone = process.env.TZ;
const options = (at: RelativeTimeOptions["at"], rest: Partial<RelativeTimeOptions> = {}): RelativeTimeOptions => ({ at, format: "long", locale: "en", threshold: "3w", ...rest });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env.TZ = timeZone;
});

it("gives the UTC date alone without a clock", () => {
  expect(relativeTimeView(options(now), undefined, false)).toMatchObject({ time: { label: "Nov 4, 2026", mode: "absolute" }, tip: undefined });
  expect(relativeTimeView(options(now, { locale: "es" }), undefined, true).time?.label).toBe("4 nov 2026");
});

it("counts from the clock, in the given words", () => {
  expect(relativeTimeView(options(now - 5 * 60_000), now, false).time).toMatchObject({ datetime: "2026-11-04T11:55:00Z", label: "5 minutes ago", mode: "relative" });
  expect(relativeTimeView(options("2026-10-24", { format: "short" }), now, false).time?.label).toBe("last wk.");
  expect(relativeTimeView(options("2026-11-02", { threshold: "1d" }), now, false).time?.label).toBe("Nov 2");
});

it("reads under a minute as now, before or after the clock", () => {
  expect(relativeTimeView(options(now - 25_000), now, true).time?.label).toBe("now");
  expect(relativeTimeView(options(now + 4_000), now, true).time?.label).toBe("now");
  expect(relativeTimeView(options(now - 61_000), now, true).time?.label).toBe("1 minute ago");
});

it("keeps the date in UTC and the tooltip text out until it mounts", () => {
  process.env.TZ = "Asia/Tokyo";
  const late = options("2026-10-13T23:30:00Z");
  expect(relativeTimeView(late, now, false)).toMatchObject({ time: { label: "Oct 13" }, tip: undefined });
  expect(relativeTimeView(late, now, true).time?.label).toBe("Oct 14");
  process.env.TZ = "Europe/Madrid";
  expect(relativeTimeView(options(now - 2 * day), now, true).tip).toBe("Mon, Nov 2, 2026, 1:00 PM GMT+1");
});

it("has no words for a time that it cannot read", () => {
  expect(relativeTimeView(options("unknown"), now, true)).toEqual({ time: undefined, tip: undefined });
});

it("skips tooltip formatting before mount and when includeTip is false", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format");
  if (!descriptor?.get) throw new Error("Expected Intl.DateTimeFormat.prototype.format getter");
  let formatCalls = 0;
  const originalGet = descriptor.get;
  Object.defineProperty(Intl.DateTimeFormat.prototype, "format", {
    ...descriptor,
    get() {
      formatCalls++;
      return originalGet.call(this);
    },
  });
  const formatToPartsSpy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
  try {
    const ssr = relativeTimeView(options(now - 2 * day), now, false);
    expect(ssr.time).toEqual({ datetime: "2026-11-02T12:00:00Z", label: "2 days ago", mode: "relative", tip: "" });
    expect(ssr.tip).toBeUndefined();
    expect(formatCalls).toBe(0);
    expect(formatToPartsSpy).not.toHaveBeenCalled();

    process.env.TZ = "UTC";
    const plainMounted = relativeTimeView(options(now - 2 * day, { includeTip: false }), now, true);
    expect(plainMounted.time).toEqual({ datetime: "2026-11-02T12:00:00Z", label: "2 days ago", mode: "relative", tip: "" });
    expect(plainMounted.tip).toBeUndefined();
    expect(formatCalls).toBe(0);

    const withTip = relativeTimeView(options(now - 2 * day), now, true);
    expect(withTip.tip).toBe("Mon, Nov 2, 2026, 12:00 PM UTC");
    expect(formatCalls).toBe(1);
  }
  finally {
    Object.defineProperty(Intl.DateTimeFormat.prototype, "format", descriptor);
  }
});

it("runs one clock for every watcher, and stops it with the last one", () => {
  vi.useFakeTimers({ now, toFake: ["Date", "setInterval", "clearInterval"] });
  const listen = vi.spyOn(document, "addEventListener");
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = watchSharedNow(first);
  expect(first).toHaveBeenLastCalledWith(now);

  vi.advanceTimersByTime(30_000);
  const stopSecond = watchSharedNow(second);
  expect(second).toHaveBeenLastCalledWith(now + 30_000);
  expect(listen).toHaveBeenCalledTimes(1);

  stopFirst();
  vi.advanceTimersByTime(30_000);
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenLastCalledWith(now + 60_000);

  stopSecond();
  vi.advanceTimersByTime(60_000);
  expect(second).toHaveBeenCalledTimes(2);

  const stopThird = watchSharedNow(first);
  expect(first).toHaveBeenLastCalledWith(now + 120_000);
  stopThird();
});
