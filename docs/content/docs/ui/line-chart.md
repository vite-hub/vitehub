---
title: Line Chart
description: "Lines over time with a tooltip, a dotted projection, shaded ranges and markers."
navigation.order: 18
navigation.group: Parts
icon: i-lucide-chart-line
---

`LineChart` draws one or more lines over a shared horizontal axis. A tooltip follows the pointer and the arrow keys. The chart is SVG and HTML with no chart library, and it renders on the server.

::example{name="LineChartExample" height=18}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="line-chart"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it from `vite-hub/ui`:

```ts
import { LineChart } from "vite-hub/ui";
```

## Usage

A series has an `id`, a `label` and `points` sorted by `x`. Use a timestamp for `x` when the axis is time. The horizontal axis goes from the first point to the last point of all series:

```vue
<script setup lang="ts">
import { LineChart, type LineChartPoint } from "vite-hub/ui";

const { points } = defineProps<{ points: LineChartPoint[] }>();
const time = new Intl.DateTimeFormat("en", { weekday: "short", hour: "numeric", timeZone: "UTC" });
</script>

<template>
  <LineChart label="Requests per hour" :series="[{ id: 'requests', label: 'Requests', points, area: true }]" :format-x="x => time.format(x)" />
</template>
```

A point with `y: null` is unknown, not zero, and breaks the line. Two points with the same `x` draw a step.

Set `dashedFrom` on a series to draw a projection. The line is solid up to that `x` and dotted after it. `area` fills the solid part only.

`bands` shade a range behind the lines. `markers` draw a vertical line at `x`, or a dot when the marker also has a `y`:

```vue
<LineChart
  label="Storage left"
  :series="[{ id: 'storage', label: 'Storage left', points, dashedFrom: now }]"
  :max="100"
  :bands="[{ from: empty, to: end, tone: 'error' }]"
  :markers="[{ x: now, label: 'Now' }, { x: empty, y: 0, tone: 'error' }]"
/>
```

The chart is 12rem high. Set another height with a class, such as `class="h-40"`. The default color of a series comes from the `--chart-1` to `--chart-5` variables of the theme.

The tooltip lists each series that has a value at that `x`. Use the `tooltip` slot for your own content:

```vue
<LineChart label="Storage left" :series="series">
  <template #tooltip="{ x, values }">
    <strong>{{ values[0]?.value }}%</strong> on {{ day(x) }}
  </template>
</LineChart>
```

## Helpers

| Function                        | Returns    | Description                                                                                  |
| ------------------------------- | ---------- | -------------------------------------------------------------------------------------------- |
| `lineChartTicks(peak, count?)` | `number[]` | Axis values from zero to at least `peak`, with a step of 1, 2 or 5. The default is 4 steps. |

## Accessibility

The root is a group with the name `label`. The plot has one range input, so Tab reaches the chart once and the arrow keys, Home and End move through the points. A screen reader hears the values of the current point. `description` gives a summary for readers who cannot see the lines. Show the same data as text or a table when a reader needs every value.

## API Reference

### LineChart

Renders a `div` with `data-slot="line-chart"`. Slot: `tooltip`, with `x` and `values`.

#### Props

| Prop          | Type                         | Default  | Description                                                                                                               |
| ------------- | ---------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `label`       | `string`                     | Required | The accessible name of the chart.                                                                                         |
| `description` | `string`                     |          | A short text alternative, such as the range and the peak.                                                                 |
| `series`      | `readonly LineChartSeries[]` | Required | The lines, with `id`, `label`, `points`, `color`, `area` and `dashedFrom`.                                                |
| `max`         | `number`                     |          | The top of the vertical axis, rounded up to a tick. Without it, the axis ends at the highest value, rounded up to a tick. |
| `ticks`       | `readonly LineChartTick[]`   | `[]`     | The labels of the horizontal axis, as `{ x, label }`.                                                                     |
| `bands`       | `readonly LineChartBand[]`   | `[]`     | Shaded ranges, as `{ from, to, tone }`.                                                                                   |
| `markers`     | `readonly LineChartMarker[]` | `[]`     | Vertical lines and dots, with `x`, `y`, `label`, `side`, `tone`, `color` and `dashed`.                                    |
| `legend`      | `boolean`                    | `false`  | Shows the label of each series above the plot.                                                                            |
| `format`      | `(value: number) => string`  |          | Formats a value on the axis and in the tooltip. Without it, numbers use the English format.                               |
| `formatX`     | `(x: number) => string`      |          | Formats `x` in the tooltip. Without it, numbers use the English format.                                                   |

## Related

See [Activity Timeline](/docs/ui/activity-timeline) and [Relative Time](/docs/ui/relative-time).
