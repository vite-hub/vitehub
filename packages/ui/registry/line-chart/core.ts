import { lineChartTicks } from "./ticks.ts";
import type { LineChartPoint, LineChartSeries, LineChartValue } from "./types.ts";

interface Run {
  x: number;
  y: number;
}

export interface LineChartLine {
  series: LineChartSeries;
  solid: string;
  dashed: string;
  area: string;
  dots: Run[];
}

export interface LineChartCurrent {
  x: number;
  values: LineChartValue[];
  text: string;
}

const numberFormat = new Intl.NumberFormat("en");

export function formatChartNumber(value: number): string {
  return numberFormat.format(value);
}

export function chartXs(series: readonly LineChartSeries[]): number[] {
  const unique = new Set<number>();
  for (const item of series) {
    for (const point of item.points) unique.add(point.x);
  }
  return [...unique].sort((a, b) => a - b);
}

export function chartSteps(series: readonly LineChartSeries[], max?: number): number[] {
  if (max !== undefined) return lineChartTicks(max);
  let highest = 0;
  for (const item of series) {
    for (const point of item.points) {
      const y = point.y;
      if (y !== null && y > highest) highest = y;
    }
  }
  return lineChartTicks(highest);
}

export function chartValuesByX(series: readonly LineChartSeries[]): Map<number, LineChartValue[]> {
  const byX = new Map<number, LineChartValue[]>();
  for (const item of series) {
    const latest = new Map<number, number | null>();
    for (const point of item.points) latest.set(point.x, point.y);
    for (const [x, value] of latest) {
      if (value === null) continue;
      let list = byX.get(x);
      if (!list) {
        list = [];
        byX.set(x, list);
      }
      list.push({ series: item, value });
    }
  }
  return byX;
}

export function chartLeft(xs: readonly number[], x: number): number {
  const from = xs[0] ?? 0;
  const span = (xs.at(-1) ?? 0) - from;
  return span ? Math.min(100, Math.max(0, (x - from) / span * 100)) : 50;
}

export function chartTop(steps: readonly number[], y: number): number {
  const max = steps.at(-1);
  return max ? 100 - y / max * 100 : 100;
}

export function chartColor(series: readonly LineChartSeries[], item: LineChartSeries): string {
  return item.color ?? `var(--chart-${series.indexOf(item) % 5 + 1}, currentColor)`;
}

function runs(xs: readonly number[], steps: readonly number[], points: readonly LineChartPoint[]): Run[][] {
  const result: Run[][] = [[]];
  for (const { x, y } of points) {
    if (y === null) result.push([]);
    else result.at(-1)!.push({ x: chartLeft(xs, x), y: chartTop(steps, y) });
  }
  return result.filter(run => run.length);
}

const path = (run: Run[]) => run.map(({ x, y }, index) => `${index ? "L" : "M"}${x.toFixed(3)},${y.toFixed(3)}`).join("");

function splitWhereDashedStarts({ points, dashedFrom = Infinity }: LineChartSeries): [LineChartPoint[], LineChartPoint[]] {
  const split = points.findIndex(point => point.x > dashedFrom);
  if (split < 0) return [[...points], []];
  const solid = points.slice(0, split);
  const dashed = points.slice(split);
  const from = solid.at(-1);
  const to = dashed[0]!;
  if (!from || from.y === null || to.y === null) return [solid, dashed];
  const cut = { x: dashedFrom, y: from.y + (to.y - from.y) * (dashedFrom - from.x) / (to.x - from.x) };
  return [from.x === dashedFrom ? solid : [...solid, cut], [cut, ...dashed]];
}

export function chartLines(series: readonly LineChartSeries[], xs: readonly number[], steps: readonly number[]): LineChartLine[] {
  return series.map((item) => {
    const [before, after] = splitWhereDashedStarts(item);
    const solid = runs(xs, steps, before);
    const dashed = runs(xs, steps, after);
    return {
      series: item,
      solid: solid.map(path).join(""),
      dashed: dashed.map(path).join(""),
      area: item.area ? solid.map(run => `${path(run)}L${run.at(-1)!.x},100L${run[0]!.x},100Z`).join("") : "",
      dots: [...solid, ...dashed].flatMap(run => run.length === 1 ? run : []),
    };
  });
}

export function chartNearest(xs: readonly number[], position: number): number {
  const count = xs.length;
  if (count <= 1) return 0;
  const from = xs[0];
  const last = xs[count - 1];
  if (from === undefined || last === undefined) return 0;
  const span = last - from;
  if (!span) return count - 1;
  const target = from + position * span / 100;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const value = xs[mid];
    if (value !== undefined && value <= target) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) {
    let right = 0;
    while (right + 1 < count && xs[right + 1] === from) right++;
    return right;
  }
  if (lo >= count) return count - 1;
  const left = lo - 1;
  let right = lo;
  const rightBase = xs[lo];
  while (right + 1 < count && xs[right + 1] === rightBase) right++;
  const leftValue = xs[left];
  const rightValue = xs[right];
  if (leftValue === undefined || rightValue === undefined) return left;
  return Math.abs(chartLeft(xs, rightValue) - position) <= Math.abs(chartLeft(xs, leftValue) - position) ? right : left;
}

export function chartRest(series: readonly LineChartSeries[], xs: readonly number[]): number {
  return chartNearest(xs, chartLeft(xs, series[0]?.dashedFrom ?? Infinity));
}

export function chartPointed(xs: readonly number[], clientX: number, bounds: { left: number; width: number }): number {
  return chartNearest(xs, (clientX - bounds.left) / bounds.width * 100);
}

export function chartCurrent(series: readonly LineChartSeries[], xs: readonly number[], index: number, format: (value: number) => string, formatX: (x: number) => string, valuesByX?: ReadonlyMap<number, LineChartValue[]>): LineChartCurrent | undefined {
  const x = xs[index];
  if (x === undefined) return;
  const values = valuesByX
    ? (valuesByX.get(x) ?? [])
    : series.flatMap((item) => {
        const value = item.points.findLast(point => point.x === x)?.y ?? null;
        return value === null ? [] : [{ series: item, value }];
      });
  return { x, values, text: [formatX(x), ...values.map(({ series: item, value }) => `${item.label} ${format(value)}`)].join(", ") };
}
