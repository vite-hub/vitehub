<script setup lang="ts">
import "../core/vitehub.css";
import "./line-chart.css";
import { computed, onBeforeUnmount, ref, useId } from "vue";
import { chartColor, chartCurrent, chartLeft, chartLines, chartPointed, chartRest, chartSteps, chartTop, chartValuesByX, chartXs, formatChartNumber } from "./core.ts";
import type { LineChartProps, LineChartSeries, LineChartSlots } from "./types.ts";

defineOptions({ name: "LineChart" });

const props = withDefaults(defineProps<LineChartProps>(), {
  ticks: () => [],
  bands: () => [],
  markers: () => [],
  format: formatChartNumber,
  formatX: formatChartNumber,
});
defineSlots<LineChartSlots>();

const id = useId();
const xs = computed(() => chartXs(props.series));
const steps = computed(() => chartSteps(props.series, props.max));
const valuesByX = computed(() => chartValuesByX(props.series));
const left = (x: number) => chartLeft(xs.value, x);
const top = (y: number) => chartTop(steps.value, y);
const color = (series: LineChartSeries) => chartColor(props.series, series);
const lines = computed(() => chartLines(props.series, xs.value, steps.value));

const active = ref<number>();
const rest = computed(() => chartRest(props.series, xs.value));
const index = computed(() => Math.min(active.value ?? rest.value, xs.value.length - 1));
const current = computed(() => chartCurrent(props.series, xs.value, index.value, props.format, props.formatX, valuesByX.value));

let moveFrame = 0;
let pendingClientX = 0;
let pendingTarget: HTMLElement | undefined;

function cancelMove() {
  if (moveFrame) {
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
  }
  pendingTarget = undefined;
}

onBeforeUnmount(cancelMove);

function point(event: PointerEvent) {
  cancelMove();
  if (event.currentTarget instanceof HTMLElement) active.value = chartPointed(xs.value, event.clientX, event.currentTarget.getBoundingClientRect());
}
function move(event: PointerEvent) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  pendingClientX = event.clientX;
  pendingTarget = event.currentTarget;
  if (moveFrame) return;
  moveFrame = requestAnimationFrame(() => {
    moveFrame = 0;
    const target = pendingTarget;
    pendingTarget = undefined;
    if (target) active.value = chartPointed(xs.value, pendingClientX, target.getBoundingClientRect());
  });
}
function leave() {
  cancelMove();
  active.value = undefined;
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
    <div data-slot="line-chart-plot" @pointerdown="point" @pointermove="move" @pointerleave="leave">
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
        <span v-for="(dot, index) in line.dots" :key="index" data-slot="line-chart-dot" :style="{ '--line-chart-x': `${dot.x}%`, '--line-chart-y': `${dot.y}%`, '--line-chart-color': color(line.series) }" />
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
