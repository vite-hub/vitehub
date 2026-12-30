<script setup lang="ts">
import { LineChart } from "../line-chart/index.ts";
import { day, now, points, reset, ticks, time } from "./data.ts";
</script>

<template>
  <div data-slot="example-line-chart">
    <LineChart
      label="Storage left"
      description="30% is left now."
      :series="[{ id: 'storage', label: 'Storage left', points, area: true, dashedFrom: now }]"
      :max="100"
      :ticks
      :bands="[{ from: now, to: 7 * day, tone: 'warning' }]"
      :markers="[{ x: now, label: 'Now', side: 'start' }, { x: reset, label: 'Reset', dashed: true, tone: 'error' }, { x: now, y: 30, color: 'var(--chart-1)' }]"
      :format="value => `${value}%`"
      :format-x="time"
    />
  </div>
</template>
