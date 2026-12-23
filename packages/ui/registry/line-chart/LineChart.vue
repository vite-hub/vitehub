<script setup lang="ts">
import "../core/vitehub.css";
import "./line-chart.css";
import { computed, ref, useId } from "vue";
import { lineChartTicks } from "./ticks.ts";
import type { LineChartPoint, LineChartProps, LineChartSeries, LineChartSlots } from "./types.ts";

defineOptions({ name: "LineChart" });

const props = withDefaults(defineProps<LineChartProps>(), {
  ticks: () => [],
  bands: () => [],
  markers: () => [],
  format: (value: number) => value.toLocaleString("en"),
  formatX: (x: number) => x.toLocaleString("en"),
});
defineSlots<LineChartSlots>();

const id = useId();
const xs = computed(() => [...new Set(props.series.flatMap(series => series.points.map(point => point.x)))].sort((a, b) => a - b));
const steps = computed(() => lineChartTicks(props.max ?? Math.max(0, ...props.series.flatMap(series => series.points.map(point => point.y ?? 0)))));

function left(x: number): number {
  const from = xs.value[0] ?? 0;
  const span = (xs.value.at(-1) ?? 0) - from;
  return span ? Math.min(100, Math.max(0, (x - from) / span * 100)) : 50;
}
function top(y: number): number {
  const max = steps.value.at(-1);
  return max ? 100 - y / max * 100 : 100;
}
const color = (series: LineChartSeries) => series.color ?? `var(--chart-${props.series.indexOf(series) % 5 + 1}, currentColor)`;

function runs(points: readonly LineChartPoint[]) {
  const result: { x: number; y: number }[][] = [[]];
  for (const { x, y } of points) {
    if (y === null) result.push([]);
    else result.at(-1)!.push({ x: left(x), y: top(y) });
  }
  return result.filter(run => run.length);
}
const path = (run: { x: number; y: number }[]) => run.map(({ x, y }, index) => `${index ? "L" : "M"}${x.toFixed(3)},${y.toFixed(3)}`).join("");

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

const lines = computed(() => props.series.map((series) => {
  const [before, after] = splitWhereDashedStarts(series);
  const solid = runs(before);
  const dashed = runs(after);
  return {
    series,
    solid: solid.map(path).join(""),
    dashed: dashed.map(path).join(""),
    area: series.area ? solid.map(run => `${path(run)}L${run.at(-1)!.x},100L${run[0]!.x},100Z`).join("") : "",
    dots: [...solid, ...dashed].flatMap(run => run.length === 1 ? run : []),
  };
}));

const active = ref<number>();
const rest = computed(() => nearest(left(props.series[0]?.dashedFrom ?? Infinity)));
const index = computed(() => Math.min(active.value ?? rest.value, xs.value.length - 1));
const current = computed(() => {
  const x = xs.value[index.value];
  if (x === undefined) return;
  const values = props.series.flatMap((series) => {
    const value = series.points.findLast(point => point.x === x)?.y ?? null;
    return value === null ? [] : [{ series, value }];
  });
  return { x, values, text: [props.formatX(x), ...values.map(({ series, value }) => `${series.label} ${props.format(value)}`)].join(", ") };
});

function nearest(position: number): number {
  let best = 0;
  xs.value.forEach((x, index) => {
    if (Math.abs(left(x) - position) <= Math.abs(left(xs.value[best]!) - position)) best = index;
  });
  return best;
}
function point(event: PointerEvent) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const bounds = event.currentTarget.getBoundingClientRect();
  active.value = nearest((event.clientX - bounds.left) / bounds.width * 100);
}
function step(event: Event) {
  if (event.target instanceof HTMLInputElement) active.value = event.target.valueAsNumber;
}
</script>

<template>
  <div data-slot="line-chart" role="group" :aria-label="label">
    <div v-if="legend" data-slot="line-chart-legend" aria-hidden="true">
      <span v-for="item in series" :key="item.id" data-slot="line-chart-key" :style="{ '--line-chart-color': color(item) }">{{ item.label }}</span>
    </div>
    <div v-if="markers.some(marker => marker.label)" data-slot="line-chart-labels" aria-hidden="true">
      <template v-for="(marker, index) in markers" :key="index">
        <span
          v-if="marker.label"
          data-slot="line-chart-label"
          :data-side="marker.side ?? (left(marker.x) > 50 ? 'start' : 'end')"
          :data-tone="marker.tone"
          :style="{ '--line-chart-x': `${left(marker.x)}%`, '--line-chart-color': marker.color }"
        >{{ marker.label }}</span>
      </template>
    </div>
    <div data-slot="line-chart-values" aria-hidden="true">
      <span v-for="value in steps" :key="value">{{ format(value) }}</span>
    </div>
    <div data-slot="line-chart-plot" @pointerdown="point" @pointermove="point" @pointerleave="active = undefined">
      <span
        v-for="(band, index) in bands"
        :key="`band-${index}`"
        data-slot="line-chart-band"
        :data-tone="band.tone"
        :style="{ '--line-chart-x': `${left(band.from)}%`, '--line-chart-end': `${left(band.to)}%` }"
      />
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line v-for="value in steps" :key="value" data-slot="line-chart-grid" x1="0" x2="100" :y1="top(value)" :y2="top(value)" />
        <g v-for="(line, index) in lines" :key="line.series.id" :style="{ '--line-chart-color': color(line.series) }">
          <template v-if="line.area">
            <linearGradient :id="`${id}-${index}`" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" data-slot="line-chart-fade" />
              <stop offset="1" data-slot="line-chart-fade" data-end />
            </linearGradient>
            <path :d="line.area" :fill="`url(#${id}-${index})`" />
          </template>
          <path :d="line.solid" data-slot="line-chart-line" />
          <path v-if="line.dashed" :d="line.dashed" data-slot="line-chart-line" data-dashed />
        </g>
      </svg>
      <template v-for="line in lines" :key="line.series.id">
        <span v-for="dot in line.dots" :key="dot.x" data-slot="line-chart-dot" :style="{ '--line-chart-x': `${dot.x}%`, '--line-chart-y': `${dot.y}%`, '--line-chart-color': color(line.series) }" />
      </template>
      <span
        v-for="(marker, index) in markers"
        :key="`marker-${index}`"
        :data-slot="marker.y === undefined ? 'line-chart-rule' : 'line-chart-dot'"
        :data-tone="marker.tone"
        :data-dashed="marker.dashed ? '' : undefined"
        :style="{ '--line-chart-x': `${left(marker.x)}%`, '--line-chart-y': marker.y === undefined ? undefined : `${top(marker.y)}%`, '--line-chart-color': marker.color }"
      />
      <input
        v-if="current"
        type="range"
        data-slot="line-chart-cursor"
        min="0"
        :max="xs.length - 1"
        :value="index"
        :aria-label="label"
        :aria-describedby="description ? `${id}-description` : undefined"
        :aria-valuetext="current.text"
        @focus="active ??= rest"
        @blur="active = undefined"
        @input="step"
      >
      <div v-if="current && active !== undefined" data-slot="line-chart-crosshair" :style="{ '--line-chart-x': `${left(current.x)}%` }" aria-hidden="true">
        <span v-for="{ series: item, value } in current.values" :key="item.id" data-slot="line-chart-dot" :style="{ '--line-chart-y': `${top(value)}%`, '--line-chart-color': color(item) }" />
        <div data-slot="line-chart-tooltip" :data-side="left(current.x) > 50 ? 'start' : 'end'">
          <slot name="tooltip" :x="current.x" :values="current.values">
            <span data-slot="line-chart-tooltip-title">{{ formatX(current.x) }}</span>
            <span v-for="{ series: item, value } in current.values" :key="item.id" data-slot="line-chart-tooltip-row">
              <span data-slot="line-chart-key" :style="{ '--line-chart-color': color(item) }">{{ item.label }}</span>
              <span data-slot="line-chart-tooltip-value">{{ format(value) }}</span>
            </span>
          </slot>
        </div>
      </div>
    </div>
    <div v-if="ticks.length" data-slot="line-chart-ticks" aria-hidden="true">
      <span
        v-for="tick in ticks"
        :key="tick.x"
        data-slot="line-chart-tick"
        :data-side="left(tick.x) <= 0 ? 'end' : left(tick.x) >= 100 ? 'start' : undefined"
        :style="{ '--line-chart-x': `${left(tick.x)}%` }"
      >{{ tick.label }}</span>
    </div>
    <p v-if="description" :id="`${id}-description`" data-slot="line-chart-description">{{ description }}</p>
  </div>
</template>
