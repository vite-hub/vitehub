<script setup lang="ts">
import { LineChart } from "@vite-hub/ui";
import type { LineChartPoint } from "@vite-hub/ui";

const day = 24;
const now = 4 * day;
const reset = 5.5 * day;
const past: LineChartPoint[] = [100, 92, 90, 71, 64, 58, 41, 36, 30].map((y, index) => ({ x: index * day / 2, y }));
const points: LineChartPoint[] = [...past, { x: reset, y: 9 }, { x: reset, y: 100 }, { x: 7 * day, y: 78 }];
const ticks = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, index) => ({ x: (index + 0.5) * day, label }));

const time = (x: number) => `${ticks[Math.min(6, Math.floor(x / day))]!.label} ${String(x % day).padStart(2, "0")}:00`;
</script>

<template>
  <LineChart
    label="Storage left"
    description="30% is left now. About 9% is left at the reset."
    :series="[{ id: 'storage', label: 'Storage left', points, area: true, dashedFrom: now }]"
    :max="100"
    :ticks="ticks"
    :bands="[{ from: now, to: 7 * day }]"
    :markers="[{ x: now, label: 'Now', side: 'start' }, { x: reset, label: 'Reset', dashed: true }, { x: now, y: 30, color: 'var(--chart-1)' }]"
    :format="value => `${value}%`"
    :format-x="time"
    class="w-full"
  />
</template>
