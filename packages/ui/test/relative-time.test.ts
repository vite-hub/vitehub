// @vitest-environment happy-dom

import { renderToString } from "@vue/server-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type App, compile, createSSRApp, h, nextTick, ref } from "vue";
import { RelativeTime } from "../src/components/relative-time.ts";
import { injectRelativeNow, provideRelativeNow } from "../src/headless/relative-time.ts";
import { describeTime, getDescribeTimeCacheSizes, MAX_FORMATTER_CACHE_SIZE } from "../src/internal/describe-time.ts";
import { startRelativeClock } from "../src/internal/relative-now.ts";

const now = Date.parse("2026-11-04T12:00:00Z");
const day = 86_400_000;
const timeZone = process.env.TZ;
const mounted: App[] = [];

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env.TZ = timeZone;
  document.body.innerHTML = "";
});

it("shares the provided time with custom labels without starting another clock", () => {
  const app = createSSRApp({});
  const clock = ref(now);
  provideRelativeNow(clock, app);
  const provided = app.runWithContext(() => injectRelativeNow());
  expect(provided).toBe(clock);
  clock.value += 30_000;
  expect(provided?.value).toBe(clock.value);
});

describe("describeTime, as comark-time has it", () => {
  const settings = { locale: "en", now, timeZone: "UTC" };

  it("reports invalid clock and threshold options with a diagnostic and fix", () => {
    expect(() => describeTime(now, { now: "invalid" })).toThrowError(expect.objectContaining({ code: "UI_RELATIVE_TIME_NOW_INVALID", fix: expect.stringContaining("now") }));
    expect(() => describeTime(now, { threshold: "invalid" })).toThrowError(expect.objectContaining({ code: "UI_RELATIVE_TIME_THRESHOLD_INVALID", fix: expect.stringContaining("threshold") }));
  });

  it.each([
    ["2026-10-15", "relative", "2 weeks ago", "Thu, Oct 15, 2026"],
    ["2026-10-14", "absolute", "Oct 14", "3 weeks ago"],
    ["2026-10-13", "absolute", "Oct 13", "3 weeks ago"],
    ["2025-10-13", "absolute", "Oct 13, 2025", "last year"],
  ])("switches to a date at 3 weeks: %s", (date, mode, label, tip) => {
    expect(describeTime(date, settings)).toEqual({ datetime: date, mode, label, tip });
  });

  it("reads an instant, with its time in the tip and the reader's zone", () => {
    expect(describeTime("2026-11-02T09:30:00Z", settings)).toEqual({
      datetime: "2026-11-02T09:30:00Z",
      label: "2 days ago",
      mode: "relative",
      tip: "Mon, Nov 2, 2026, 9:30 AM UTC",
    });
    expect(describeTime(now - 20 * day - 23 * 3_600_000, settings)?.label).toBe("2 weeks ago");
    expect(describeTime(now - 21 * day, settings)).toMatchObject({ label: "Oct 14", tip: "3 weeks ago · 12:00 PM UTC" });
    expect(describeTime("2026-11-02T09:30:00Z", { ...settings, timeZone: "Europe/Madrid" })?.tip).toBe("Mon, Nov 2, 2026, 10:30 AM GMT+1");
  });

  it.each(["2026-11-02T09:30:00.123456Z", "2026-11-02T09:30:00.123456+00:00", "2026-11-02T10:30:00.123456789+01:00"])(
    "reads an instant with more than 3 decimal places: %s",
    (at) => {
      expect(describeTime(at, settings)).toMatchObject({ datetime: "2026-11-02T09:30:00.123Z", label: "2 days ago", mode: "relative" });
    },
  );

  it("matches fresh Intl formatters across locales, styles, timezones, years, and wall times", () => {
    const cases = [
      { at: "2026-11-02T09:30:00Z", locale: "en-US", style: "long" as const, threshold: "3w", timeZone: "America/New_York" },
      { at: "2026-10-10T09:30:00Z", locale: "es-ES", style: "short" as const, threshold: "3w", timeZone: "Europe/Madrid" },
      { at: "2025-03-15T18:45:00Z", locale: "fr-FR", style: "narrow" as const, threshold: "3w", timeZone: "Asia/Tokyo" },
      { at: "2026-11-02 10:30:00", locale: "en-US", style: "long" as const, threshold: "1d", timeZone: "Europe/Madrid" },
      { at: "2025-10-13", locale: "ja-JP", style: "long" as const, threshold: "3w", timeZone: "Asia/Tokyo" },
    ];
    for (const c of cases) {
      const first = describeTime(c.at, { locale: c.locale, now, style: c.style, threshold: c.threshold, timeZone: c.timeZone });
      const second = describeTime(c.at, { locale: c.locale, now, style: c.style, threshold: c.threshold, timeZone: c.timeZone });
      expect(second).toEqual(first);
      expect(first).toBeDefined();
    }
    const absoluteSameYear = describeTime("2026-10-10T09:30:00Z", { locale: "es-ES", now, style: "short", threshold: "3w", timeZone: "Europe/Madrid" });
    expect(absoluteSameYear?.mode).toBe("absolute");
    expect(absoluteSameYear?.label).toBe(
      new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", timeZone: "Europe/Madrid" }).format(Date.parse("2026-10-10T09:30:00Z")),
    );
    const absolutePrevYear = describeTime("2025-03-15T18:45:00Z", { locale: "fr-FR", now, style: "narrow", threshold: "3w", timeZone: "Asia/Tokyo" });
    expect(absolutePrevYear?.mode).toBe("absolute");
    expect(absolutePrevYear?.label).toBe(
      new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Asia/Tokyo", year: "numeric" }).format(Date.parse("2025-03-15T18:45:00Z")),
    );
  });

  it("picks up process.env.TZ changes when timeZone is omitted", () => {
    process.env.TZ = "UTC";
    expect(describeTime("2026-10-13T23:30:00Z", { locale: "en", now })?.label).toBe("Oct 13");
    process.env.TZ = "Asia/Tokyo";
    expect(describeTime("2026-10-13T23:30:00Z", { locale: "en", now })?.label).toBe("Oct 14");
    process.env.TZ = "Europe/Madrid";
    expect(describeTime("2026-11-02T09:30:00Z", { locale: "en", now })?.tip).toBe("Mon, Nov 2, 2026, 10:30 AM GMT+1");
  });

  it("throws on invalid locale or timeZone without poisoning the cache", () => {
    expect(() => describeTime(now, { locale: "not_a_valid_locale!!!", now })).toThrow(RangeError);
    expect(() => describeTime(now, { now, timeZone: "Mars/Olympus_Mons" })).toThrow(RangeError);
    expect(describeTime("2026-11-02T09:30:00Z", settings)?.label).toBe("2 days ago");
  });

  it("keeps Intl formatter caches bounded under 1,000 distinct locale and timezone pairs", () => {
    const locales = [
      "en-US", "en-GB", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "zh-CN", "pt-BR", "it-IT",
      "nl-NL", "sv-SE", "pl-PL", "tr-TR", "ar-SA", "hi-IN", "uk-UA", "cs-CZ", "da-DK", "fi-FI",
    ];
    const zones = Intl.supportedValuesOf("timeZone").slice(0, 50);
    for (const locale of locales) {
      for (const tz of zones) {
        expect(describeTime("2026-11-02T09:30:00Z", { locale, now, timeZone: tz })).toBeDefined();
      }
    }
    const sizes = getDescribeTimeCacheSizes();
    expect(sizes.dateTime).toBeLessThanOrEqual(MAX_FORMATTER_CACHE_SIZE);
    expect(sizes.relativeTime).toBeLessThanOrEqual(MAX_FORMATTER_CACHE_SIZE);
    expect(sizes.dateTime).toBeGreaterThan(0);
    expect(sizes.relativeTime).toBeGreaterThan(0);
  });

  it("matches Intl UTC parts across leap years, year boundaries, DST dates, pre-1970 dates, and threshold edges with zero formatToParts calls", () => {
    const referenceUtc = (
      at: Date | string | number,
      opts: { locale: string; now: number; style: Intl.RelativeTimeFormatStyle; threshold: string; timeZone: string },
    ) => {
      const partsFmt = new Intl.DateTimeFormat("en-US", {
        day: "numeric",
        hour: "numeric",
        hourCycle: "h23",
        minute: "numeric",
        month: "numeric",
        second: "numeric",
        timeZone: opts.timeZone,
        year: "numeric",
      });
      const partsOf = (moment: number) => {
        const map = Object.fromEntries(partsFmt.formatToParts(moment).map((p) => [p.type, Number(p.value)]));
        return { day: map.day!, hour: map.hour!, minute: map.minute!, month: map.month!, second: map.second!, year: map.year! };
      };
      const nowParts = partsOf(opts.now);
      const nowOffset = Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day, nowParts.hour, nowParts.minute, nowParts.second) - Math.floor(opts.now / 1e3) * 1e3;
      const today = Math.floor((opts.now + nowOffset) / day);

      let whenAt: number;
      let wall = false;
      if (typeof at === "string") {
        const trimmed = at.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
          whenAt = Date.parse(`${trimmed}T00:00:00Z`);
          wall = true;
        }
        else if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
          whenAt = Date.parse(trimmed);
        }
        else {
          whenAt = Date.parse(`${trimmed.replace(" ", "T")}Z`);
        }
      }
      else {
        whenAt = new Date(at).getTime();
      }
      const distance = wall ? (whenAt / day - today) * day : whenAt - opts.now;
      const limit = opts.threshold === "none" ? Number.POSITIVE_INFINITY : Number(opts.threshold.slice(0, -1)) * (opts.threshold.endsWith("w") ? 7 * day : day);
      const size = wall ? Math.max(Math.abs(distance), day) : Math.abs(distance);
      const [unit, per]: [Intl.RelativeTimeFormatUnit, number] =
        size < 60_000 ? ["second", 1_000]
          : size < 3_600_000 ? ["minute", 60_000]
            : size < day ? ["hour", 3_600_000]
              : size < 7 * day ? ["day", day]
                : size < 30 * day ? ["week", 7 * day]
                  : size < 365 * day ? ["month", 30 * day]
                    : ["year", 365 * day];
      const words = new Intl.RelativeTimeFormat(opts.locale, { numeric: "auto", style: opts.style }).format(Math.trunc(distance / per) || 0, unit);
      const formatZone = wall ? "UTC" : opts.timeZone;
      const fmt = (formatOptions: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(opts.locale, { timeZone: formatZone, ...formatOptions }).format(whenAt);
      const absolute = Math.abs(distance) >= limit;
      const whenYear = wall ? new Date(whenAt).getUTCFullYear() : partsOf(whenAt).year;
      return {
        datetime: wall ? new Date(whenAt).toISOString().slice(0, 10) : new Date(whenAt).toISOString().replace(/\.000Z$/, "Z"),
        label: absolute
          ? fmt(whenYear === nowParts.year ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" })
          : words,
        mode: absolute ? "absolute" : "relative",
        tip: !absolute
          ? fmt(wall ? { day: "numeric", month: "short", weekday: "short", year: "numeric" } : { day: "numeric", hour: "numeric", minute: "2-digit", month: "short", timeZoneName: "short", weekday: "short", year: "numeric" })
          : wall
            ? words
            : `${words} · ${fmt({ hour: "numeric", minute: "2-digit", timeZoneName: "short" })}`,
      };
    };

    const edgeCases: Array<{ at: Date | string | number; now: number; locale: string; style: Intl.RelativeTimeFormatStyle; threshold: string; timeZone: string }> = [
      { at: "2024-02-29T23:59:59Z", locale: "en-US", now: Date.parse("2024-03-01T00:00:00Z"), style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "2024-02-29", locale: "en-US", now: Date.parse("2024-03-21T00:00:00Z"), style: "short", threshold: "3w", timeZone: "Etc/UTC" },
      { at: "2024-02-29T12:00:00Z", locale: "fr-FR", now: Date.parse("2025-02-28T12:00:00Z"), style: "narrow", threshold: "3w", timeZone: "UTC" },
      { at: "2025-12-31T23:59:59Z", locale: "en-US", now: Date.parse("2026-01-01T00:00:00Z"), style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "2025-12-31T23:59:59Z", locale: "en-US", now: Date.parse("2026-01-25T00:00:00Z"), style: "long", threshold: "3w", timeZone: "GMT" },
      { at: "2026-12-31T23:59:59Z", locale: "es-ES", now: Date.parse("2026-01-01T00:00:00Z"), style: "short", threshold: "3w", timeZone: "Etc/GMT" },
      { at: "2026-03-08T02:30:00", locale: "en-US", now: Date.parse("2026-03-10T12:00:00Z"), style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "2026-03-29 01:30:00", locale: "en-US", now: Date.parse("2026-05-01T12:00:00Z"), style: "long", threshold: "3w", timeZone: "utc" },
      { at: "2026-10-25T01:30:00Z", locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "2026-11-01 01:30:00", locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "1969-12-31T23:59:59.500Z", locale: "en-US", now: -500, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "1969-12-31", locale: "en-US", now: -500, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "1969-12-01T00:00:00Z", locale: "en-US", now: -500, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "1950-06-15T12:00:00Z", locale: "ja-JP", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: "1900-01-01T00:00:00Z", locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: now - 21 * day + 1, locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: now - 21 * day, locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: now - 21 * day - 1, locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: now + 21 * day - 1, locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
      { at: now + 21 * day, locale: "en-US", now, style: "long", threshold: "3w", timeZone: "UTC" },
    ];

    const expected = edgeCases.map((c) => referenceUtc(c.at, c));
    const formatToPartsSpy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    for (const [index, c] of edgeCases.entries()) {
      expect(describeTime(c.at, c)).toEqual(expected[index]);
    }
    expect(formatToPartsSpy).not.toHaveBeenCalled();
  });

  it("skips tip formatting when includeTip is false while preserving datetime, mode, and label", () => {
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
    try {
      const relativePlain = describeTime("2026-11-02T09:30:00Z", { ...settings, includeTip: false });
      expect(relativePlain).toEqual({
        datetime: "2026-11-02T09:30:00Z",
        label: "2 days ago",
        mode: "relative",
        tip: "",
      });
      expect(formatCalls).toBe(0);

      const absolutePlain = describeTime(now - 21 * day, { ...settings, includeTip: false });
      expect(absolutePlain).toEqual({
        datetime: "2026-10-14T12:00:00Z",
        label: "Oct 14",
        mode: "absolute",
        tip: "",
      });
      expect(formatCalls).toBe(1);

      expect(describeTime("2026-11-02T09:30:00Z", settings)?.tip).toBe("Mon, Nov 2, 2026, 9:30 AM UTC");
      expect(describeTime(now - 21 * day, settings)?.tip).toBe("3 weeks ago · 12:00 PM UTC");
    }
    finally {
      Object.defineProperty(Intl.DateTimeFormat.prototype, "format", descriptor);
    }
  });
});

const markup = (html: string) => html.replaceAll(/<!--.*?-->/g, "");

async function hydrate(at: number | string, options: { zone?: string, clock?: boolean, props?: Record<string, unknown> } = {}) {
  const clock = ref(now);
  const app = () => {
    const root = createSSRApp({ render: () => h(RelativeTime, { at, ...options.props }) });
    if (options.clock !== false) provideRelativeNow(clock, root);
    return root;
  };
  process.env.TZ = "UTC";
  const html = await renderToString(app());
  if (options.zone) process.env.TZ = options.zone;
  const warnings: string[] = [];
  vi.spyOn(console, "warn").mockImplementation((...args) => void warnings.push(args.map(String).join(" ")));
  vi.spyOn(console, "error").mockImplementation((...args) => void warnings.push(args.map(String).join(" ")));
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  const client = app();
  client.mount(container);
  mounted.push(client);
  const time = container.querySelector("time");
  if (!time) throw new Error("RelativeTime rendered no <time>.");
  return { clock, html: markup(html), mismatches: () => warnings.filter((line) => /hydration/i.test(line)), time };
}

describe("RelativeTime", () => {
  it("puts the full date in a closed tooltip once it mounts", async () => {
    const app = createSSRApp({ render: () => h(RelativeTime, { at: now - day }) });
    provideRelativeNow(ref(now), app);
    const html = await renderToString(app);
    expect(markup(html)).toContain(">yesterday</time>");
    expect(html).not.toContain("aria-describedby");
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    app.mount(container);
    mounted.push(app);
    await nextTick();
    const time = container.querySelector("time");
    const tooltip = document.getElementById(time?.getAttribute("aria-describedby") ?? "");
    expect(time?.hasAttribute("type")).toBe(false);
    expect(tooltip?.getAttribute("role")).toBe("tooltip");
    expect(tooltip?.hasAttribute("hidden")).toBe(true);
    expect(tooltip?.textContent).toContain("2026");
  });

  it("renders the words of the provided clock on the server", async () => {
    const html = await renderToString(createSSRApp({
      setup: () => provideRelativeNow(ref(now)),
      render: () => h(RelativeTime, { at: now - 5 * 60_000 }),
    }));
    expect(markup(html)).toBe('<time data-mode="relative" data-slot="relative-time" datetime="2026-11-04T11:55:00Z">5 minutes ago</time>');
  });

  it("renders an ISO time with microseconds as words on the server", async () => {
    const html = await renderToString(createSSRApp({
      setup: () => provideRelativeNow(ref(now)),
      render: () => h(RelativeTime, { at: "2026-11-02T09:30:00.123456Z", plain: true }),
    }));
    expect(markup(html)).toBe('<time data-slot="relative-time" data-mode="relative" datetime="2026-11-02T09:30:00.123Z">2 days ago</time>');
  });

  it.each(["", "unknown"])("renders the raw text of an unreadable time %j on the server", async (at) => {
    for (const clock of [true, false]) {
      const html = await renderToString(createSSRApp({
        setup: () => clock ? provideRelativeNow(ref(now)) : undefined,
        render: () => h(RelativeTime, { at }),
      }));
      expect(markup(html)).toBe(`<time data-slot="relative-time">${at}</time>`);
    }
  });

  it("takes the short and narrow words, another locale, and another threshold", async () => {
    expect((await hydrate("2026-10-24", { props: { format: "short" } })).time.textContent).toBe("last wk.");
    expect((await hydrate("2026-11-01", { props: { locale: "es" } })).time.textContent).toBe("hace 3 días");
    expect((await hydrate("2026-11-02", { props: { threshold: "1d" } })).time.textContent).toBe("Nov 2");
  });

  it("takes a static format from a template", async () => {
    const app = createSSRApp({ components: { RelativeTime }, render: compile('<RelativeTime at="2026-10-24" format="short" />') });
    provideRelativeNow(ref(now), app);
    expect(markup(await renderToString(app))).toContain(">last wk.</time>");
  });

  it("reads under a minute as now, before or after the clock", async () => {
    expect((await hydrate(now - 25_000)).time.textContent).toBe("now");
    expect((await hydrate(now + 4_000)).time.textContent).toBe("now");
    expect((await hydrate(now - 61_000)).time.textContent).toBe("1 minute ago");
  });

  it("hydrates a date in UTC, then shows it in the reader's zone", async () => {
    const { html, mismatches, time } = await hydrate("2026-10-13T23:30:00Z", { zone: "Asia/Tokyo" });
    expect(html).toContain(">Oct 13</time>");
    expect(mismatches()).toEqual([]);
    await nextTick();
    expect(time.textContent).toBe("Oct 14");
  });

  it("follows the clock", async () => {
    const { clock, time } = await hydrate(now - 5 * 60_000);
    clock.value += 60_000;
    await nextTick();
    expect(time.textContent).toBe("6 minutes ago");
  });

  it("gives the full date in the reader's zone once it mounts", async () => {
    const { html, time } = await hydrate(now - 2 * day, { zone: "Europe/Madrid" });
    expect(html).not.toContain("title");
    await nextTick();
    expect(document.getElementById(time.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Mon, Nov 2, 2026, 1:00 PM GMT+1");
  });

  it("leaves the tooltip out when plain", async () => {
    const { time } = await hydrate(now - 2 * day, { props: { plain: true } });
    await nextTick();
    expect(time.hasAttribute("aria-describedby")).toBe(false);
    expect(document.querySelector("[role=tooltip]")).toBeNull();
  });

  it("never loads @ui-sdk/vue/tooltip when plain", async () => {
    vi.resetModules();
    const loaded = vi.fn();
    vi.doMock("@ui-sdk/vue/tooltip", () => {
      loaded();
      throw new Error("plain RelativeTime must not load @ui-sdk/vue/tooltip");
    });
    try {
      const { RelativeTime: FreshRelativeTime } = await import("../src/components/relative-time.ts");
      const { provideRelativeNow: freshProvide } = await import("../src/headless/relative-time.ts");
      process.env.TZ = "UTC";
      const app = createSSRApp({ render: () => h(FreshRelativeTime, { at: now - 2 * day, plain: true }) });
      freshProvide(ref(now), app);
      const html = await renderToString(app);
      expect(markup(html)).toBe('<time data-slot="relative-time" data-mode="relative" datetime="2026-11-02T12:00:00Z">2 days ago</time>');
      const container = document.createElement("div");
      container.innerHTML = html;
      document.body.append(container);
      app.mount(container);
      mounted.push(app);
      await nextTick();
      expect(container.querySelector("time")?.textContent).toBe("2 days ago");
      expect(loaded).not.toHaveBeenCalled();
    }
    finally {
      vi.doUnmock("@ui-sdk/vue/tooltip");
      vi.resetModules();
    }
  });

  it("hydrates cleanly with a cold lazy tooltip chunk and opens the tooltip on hover and focus", async () => {
    process.env.TZ = "UTC";
    const ssrApp = createSSRApp({ render: () => h(RelativeTime, { at: now - 2 * day, tabindex: 0 }) });
    provideRelativeNow(ref(now), ssrApp);
    const html = await renderToString(ssrApp);
    expect(markup(html)).toBe('<time tabindex="0" data-mode="relative" data-slot="relative-time" datetime="2026-11-02T12:00:00Z">2 days ago</time>');

    vi.resetModules();
    const { RelativeTime: ColdRelativeTime } = await import("../src/components/relative-time.ts");
    const { provideRelativeNow: coldProvide } = await import("../src/headless/relative-time.ts");
    process.env.TZ = "Europe/Madrid";
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args) => void warnings.push(args.map(String).join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args) => void warnings.push(args.map(String).join(" ")));

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const client = createSSRApp({ render: () => h(ColdRelativeTime, { at: now - 2 * day, tabindex: 0 }) });
    coldProvide(ref(now), client);
    client.mount(container);
    mounted.push(client);

    await vi.waitFor(() => {
      const id = container.querySelector("time")?.getAttribute("aria-describedby");
      expect(id && document.getElementById(id)?.textContent).toBe("Mon, Nov 2, 2026, 1:00 PM GMT+1");
    });
    expect(warnings.filter((line) => /hydration/i.test(line))).toEqual([]);

    const time = container.querySelector("time");
    if (!time) throw new Error("RelativeTime rendered no <time>.");
    const tooltip = () => document.getElementById(time.getAttribute("aria-describedby") ?? "");
    expect(tooltip()?.hasAttribute("hidden")).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    time.focus();
    time.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await nextTick();
    expect(tooltip()?.hasAttribute("hidden")).toBe(false);
    expect(tooltip()?.textContent).toBe("Mon, Nov 2, 2026, 1:00 PM GMT+1");

    time.blur();
    time.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await nextTick();
    expect(tooltip()?.hasAttribute("hidden")).toBe(true);

    vi.useFakeTimers({ now, toFake: ["setTimeout", "clearTimeout"] });
    time.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    vi.advanceTimersByTime(600);
    await nextTick();
    expect(tooltip()?.hasAttribute("hidden")).toBe(false);
    expect(tooltip()?.textContent).toBe("Mon, Nov 2, 2026, 1:00 PM GMT+1");

    time.dispatchEvent(new PointerEvent("pointerleave", { clientX: 500, clientY: 500, pointerType: "mouse" }));
    vi.advanceTimersByTime(600);
    await nextTick();
    expect(tooltip()?.hasAttribute("hidden")).toBe(true);
  });

  it("renders the UTC date without a clock, then counts from the browser clock", async () => {
    vi.useFakeTimers({ now: now + 10 * 60_000, toFake: ["Date", "setInterval", "clearInterval"] });
    const { html, mismatches, time } = await hydrate(now, { clock: false });
    expect(html).toContain(">Nov 4, 2026</time>");
    expect(mismatches()).toEqual([]);
    await nextTick();
    expect(time.textContent).toBe("10 minutes ago");
    vi.advanceTimersByTime(60_000);
    await nextTick();
    expect(time.textContent).toBe("11 minutes ago");
  });
});

describe("the clock", () => {
  it("moves every 30 s while the page is visible, and catches up when it shows again", () => {
    vi.useFakeTimers({ now, toFake: ["Date", "setInterval", "clearInterval"] });
    let state: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
    const clock = ref(0);
    const stop = startRelativeClock(clock);
    expect(clock.value).toBe(now);

    vi.advanceTimersByTime(30_000);
    expect(clock.value).toBe(now + 30_000);

    state = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(5 * 60_000);
    expect(clock.value).toBe(now + 30_000);

    state = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(clock.value).toBe(now + 5.5 * 60_000);

    stop();
    vi.advanceTimersByTime(60_000);
    expect(clock.value).toBe(now + 5.5 * 60_000);
  });
});
