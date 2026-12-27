// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { createSSRApp, nextTick } from "vue";
import { renderToString } from "vue/server-renderer";
import { chartNearest, chartSteps, chartValuesByX } from "../registry/line-chart/core.ts";
import { LineChart, lineChartTicks } from "../src/components/line-chart.ts";
import type { LineChartProps } from "../src/components/line-chart.ts";

const slot = (name: string) => `[data-slot="line-chart-${name}"]`;
const props: LineChartProps = {
  label: "Storage left",
  max: 100,
  series: [{ id: "a", label: "All files", area: true, dashedFrom: 20, points: [{ x: 0, y: 100 }, { x: 10, y: 80 }, { x: 20, y: 40 }, { x: 30, y: 0 }, { x: 30, y: 100 }, { x: 40, y: 90 }] }],
  format: value => `${value}%`,
  formatX: x => `Hour ${x}`,
};

describe("lineChartTicks", () => {
  it("uses round steps from zero and handles an empty range", () => {
    expect(lineChartTicks(0.46)).toEqual([0, 0.2, 0.4, 0.6]);
    expect(lineChartTicks(0.003)).toEqual([0, 0.001, 0.002, 0.003]);
    expect(lineChartTicks(1_234_567)).toEqual([0, 500_000, 1_000_000, 1_500_000]);
    expect(lineChartTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(lineChartTicks(0)).toEqual([0]);
  });
});

describe("LineChart", () => {
  it("draws the past solid with an area and the projection dotted from the same point", () => {
    const chart = mount(LineChart, { props });
    const [solid, dashed] = chart.findAll(slot("line")).map(line => line.attributes("d"));
    expect(solid).toBe("M0.000,0.000L25.000,20.000L50.000,60.000");
    expect(dashed).toBe("M50.000,60.000L75.000,100.000L75.000,0.000L100.000,10.000");
    expect(chart.find("path[fill]").attributes("d")).toBe(`${solid}L50,100L0,100Z`);
  });

  it("starts the projection between two points without adding a reading, and never across a gap", async () => {
    const points = [{ x: 0, y: 0 }, { x: 10, y: 10 }];
    const chart = mount(LineChart, { props: { label: "A", max: 10, series: [{ id: "a", label: "A", area: true, dashedFrom: 5, points }] } });
    const paths = () => chart.findAll(slot("line")).map(line => line.attributes("d"));
    expect(paths()).toEqual(["M0.000,100.000L50.000,50.000", "M50.000,50.000L100.000,0.000"]);
    expect(chart.find("path[fill]").attributes("d")).toBe("M0.000,100.000L50.000,50.000L50,100L0,100Z");
    expect(chart.find(slot("cursor")).attributes("max")).toBe("1");
    await chart.setProps({ series: [{ id: "a", label: "A", dashedFrom: 15, points: [...points, { x: 20, y: null }, { x: 30, y: 0 }, { x: 40, y: 10 }] }] });
    expect(paths()).toEqual(["M0.000,100.000L25.000,0.000", "M75.000,100.000L100.000,0.000"]);
  });

  it("removes stale dots when isolated points at the same x spread apart", async () => {
    const series = (xs: number[]) => [{ id: "a", label: "A", points: xs.flatMap(x => [{ x, y: 50 }, { x, y: null }]) }];
    const chart = mount(LineChart, { props: { ...props, series: series([1, 1]) } });
    expect(chart.findAll(slot("dot"))).toHaveLength(2);
    await chart.setProps({ series: series([0, 1, 2]) });
    expect(chart.findAll(slot("dot")).map(dot => dot.attributes("style"))).toEqual([
      expect.stringContaining("--line-chart-x: 0%"),
      expect.stringContaining("--line-chart-x: 50%"),
      expect.stringContaining("--line-chart-x: 100%"),
    ]);
  });

  it("breaks the line at an unknown value and shows a lone point as a dot", () => {
    const chart = mount(LineChart, { props: { ...props, series: [{ id: "a", label: "A", points: [{ x: 0, y: 50 }, { x: 1, y: null }, { x: 2, y: 100 }, { x: 4, y: 0 }] }] } });
    expect(chart.find(slot("line")).attributes("d")).toBe("M0.000,50.000M50.000,0.000L100.000,100.000");
    expect(chart.findAll(slot("dot")).map(dot => dot.attributes("style"))).toEqual([expect.stringContaining("--line-chart-x: 0%; --line-chart-y: 50%")]);
  });

  it("shows isolated readings on both sides of a forecast gap", () => {
    const points = [{ x: 0, y: 1 }, { x: 1, y: null }, { x: 2, y: 3 }];
    const chart = mount(LineChart, { props: { ...props, series: [{ id: "a", label: "A", dashedFrom: 0, points }] } });
    expect(chart.findAll(slot("dot")).map(dot => dot.attributes("style"))).toEqual([
      expect.stringContaining("--line-chart-x: 0%; --line-chart-y: 99%"),
      expect.stringContaining("--line-chart-x: 100%; --line-chart-y: 97%"),
    ]);
  });

  it("moves the tooltip with the pointer and hides it when the pointer leaves", async () => {
    const flushFrame = async () => {
      await new Promise(resolve => requestAnimationFrame(resolve));
      await nextTick();
    };
    const chart = mount(LineChart, { props });
    const plot = chart.find(slot("plot"));
    plot.element.getBoundingClientRect = () => new DOMRect(100, 0, 200, 100);
    expect(chart.find(slot("tooltip")).exists()).toBe(false);
    await plot.trigger("pointermove", { clientX: 160 });
    await flushFrame();
    expect(chart.find(slot("tooltip")).text()).toBe("Hour 10All files80%");
    await plot.trigger("pointermove", { clientX: 252 });
    await flushFrame();
    expect(chart.find(slot("tooltip")).text()).toBe("Hour 30All files100%");
    await plot.trigger("pointerleave");
    expect(chart.find(slot("tooltip")).exists()).toBe(false);
  });

  it("coalesces burst pointermoves into one animation frame and cancels on pointerleave", async () => {
    const frames: FrameRequestCallback[] = [];
    const stubRaf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const stubCancel = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => undefined);
    try {
      const chart = mount(LineChart, { props });
      const plot = chart.find(slot("plot"));
      const rect = vi.fn(() => new DOMRect(100, 0, 200, 100));
      plot.element.getBoundingClientRect = rect;
      await plot.trigger("pointermove", { clientX: 120 });
      await plot.trigger("pointermove", { clientX: 160 });
      await plot.trigger("pointermove", { clientX: 252 });
      expect(frames).toHaveLength(1);
      expect(rect).not.toHaveBeenCalled();
      frames.shift()!(16);
      await nextTick();
      expect(rect).toHaveBeenCalledTimes(1);
      expect(chart.find(slot("tooltip")).text()).toBe("Hour 30All files100%");

      await plot.trigger("pointermove", { clientX: 160 });
      expect(frames).toHaveLength(1);
      await plot.trigger("pointerleave");
      expect(stubCancel).toHaveBeenCalled();
      expect(chart.find(slot("tooltip")).exists()).toBe(false);
    }
    finally {
      stubRaf.mockRestore();
      stubCancel.mockRestore();
    }
  });

  it("handles 150,000 points without stack overflow and binary-searches nearest x with tie-breaking", () => {
    const points = Array.from({ length: 150_000 }, (_, i) => ({ x: i, y: i === 149_999 ? 950 : i % 100 }));
    const steps = chartSteps([{ id: "big", label: "Big", points }]);
    expect(steps.at(-1)).toBeGreaterThanOrEqual(950);

    const xs = [0, 10, 20, 30, 40];
    expect(chartNearest(xs, -5)).toBe(0);
    expect(chartNearest(xs, 0)).toBe(0);
    expect(chartNearest(xs, 37.5)).toBe(2);
    expect(chartNearest(xs, 50)).toBe(2);
    expect(chartNearest(xs, 105)).toBe(4);
    expect(chartNearest([], 50)).toBe(0);
    expect(chartNearest([5], 50)).toBe(0);

    const byX = chartValuesByX(props.series);
    expect(byX.get(30)?.[0]?.value).toBe(100);
  });

  it("reads each point from the keyboard, starting where the projection starts", async () => {
    const chart = mount(LineChart, { props });
    const cursor = chart.find<HTMLInputElement>(slot("cursor"));
    expect(cursor.attributes("aria-valuetext")).toBe("Hour 20, All files 40%");
    await cursor.trigger("focus");
    expect(chart.find(slot("tooltip")).text()).toContain("Hour 20");
    await cursor.setValue(4);
    expect(cursor.attributes("aria-valuetext")).toBe("Hour 40, All files 90%");
    await cursor.trigger("blur");
    expect(chart.find(slot("tooltip")).exists()).toBe(false);
  });

  it("keeps the keyboard cursor on the last point when the series gets shorter", async () => {
    const chart = mount(LineChart, { props });
    const cursor = chart.find<HTMLInputElement>(slot("cursor"));
    await cursor.setValue(4);
    await chart.setProps({ series: [{ id: "a", label: "All files", points: [{ x: 0, y: 100 }, { x: 10, y: 80 }] }] });
    expect(chart.find(slot("cursor")).attributes("aria-valuetext")).toBe("Hour 10, All files 80%");
    expect(chart.find(slot("tooltip")).text()).toContain("Hour 10");
  });

  it("places bands, lines and dots on the shared axes", () => {
    const chart = mount(LineChart, {
      props: { ...props, bands: [{ from: 30, to: 40, tone: "error" }], markers: [{ x: 20, label: "Now" }, { x: 30, dashed: true }, { x: 30, y: 0, tone: "error" }], ticks: [{ x: 0, label: "Mon" }, { x: 20, label: "Tue" }] },
    });
    expect(chart.find(slot("band")).attributes()).toMatchObject({ "data-tone": "error", "style": "--line-chart-x: 75%; --line-chart-end: 100%;" });
    expect(chart.findAll(slot("rule"))).toHaveLength(2);
    expect(chart.find(slot("label")).text()).toBe("Now");
    expect(chart.find(`${slot("dot")}[data-tone="error"]`).attributes("style")).toContain("--line-chart-x: 75%; --line-chart-y: 100%");
    expect(chart.findAll(slot("tick")).map(tick => tick.attributes("data-side"))).toEqual(["end", undefined]);
  });

  it("renders on the server and without points", async () => {
    expect(await renderToString(createSSRApp(LineChart, { ...props }))).toContain("Hour 20, All files 40%");
    const empty = mount(LineChart, { props: { label: "Empty", series: [] } });
    expect(empty.find(slot("cursor")).exists()).toBe(false);
    expect(empty.find(slot("values")).text()).toBe("0");
  });
});
