import type { VNodeChild } from "vue";

export type LineChartTone = "neutral" | "success" | "warning" | "error" | "info";

export interface LineChartPoint {
  x: number;
  y: number | null;
}

export interface LineChartSeries {
  id: string;
  label: string;
  points: readonly LineChartPoint[];
  color?: string;
  area?: boolean;
  dashedFrom?: number;
}

export interface LineChartTick {
  x: number;
  label: string;
}

export interface LineChartBand {
  from: number;
  to: number;
  tone?: LineChartTone;
}

export interface LineChartMarker {
  x: number;
  y?: number;
  label?: string;
  side?: "start" | "end";
  tone?: LineChartTone;
  color?: string;
  dashed?: boolean;
}

export interface LineChartValue {
  series: LineChartSeries;
  value: number;
}

export interface LineChartProps {
  label: string;
  description?: string;
  series: readonly LineChartSeries[];
  max?: number;
  ticks?: readonly LineChartTick[];
  bands?: readonly LineChartBand[];
  markers?: readonly LineChartMarker[];
  legend?: boolean;
  format?: (value: number) => string;
  formatX?: (x: number) => string;
}

export interface LineChartSlots {
  tooltip?: (props: { x: number; values: LineChartValue[] }) => VNodeChild;
}
