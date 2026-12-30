import type { LineChartPoint } from "../line-chart/types.ts";

export const day = 24;
export const now = 4 * day;
export const reset = 5.5 * day;
const past: LineChartPoint[] = [100, 92, 90, 71, 64, 58, 41, 36, 30].map((y, index) => ({ x: index * day / 2, y }));
export const points: LineChartPoint[] = [...past, { x: reset, y: 9 }, { x: reset, y: 100 }, { x: 7 * day, y: 78 }];
export const ticks = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, index) => ({ x: (index + 0.5) * day, label }));
export const time = (x: number) => `${ticks[Math.min(6, Math.floor(x / day))]!.label} ${String(x % day).padStart(2, "0")}:00`;
