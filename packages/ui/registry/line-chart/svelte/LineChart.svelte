<script lang="ts">
  import "../../core/vitehub.css";
  import "../line-chart.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { chartColor, chartCurrent, chartLeft, chartLines, chartPointed, chartRest, chartSteps, chartTop, chartValuesByX, chartXs, formatChartNumber } from "../core.ts";
  import type { LineChartProps, LineChartSeries, LineChartSlots } from "../types.ts";

  let { label, description, series, max, ticks = [], bands = [], markers = [], legend, format = formatChartNumber, formatX = formatChartNumber, tooltip, ...rest }: SvelteProps<LineChartProps, NoEmits, LineChartSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();

  const id = $props.id();
  let active = $state<number>();
  const xs = $derived(chartXs(series));
  const steps = $derived(chartSteps(series, max));
  const valuesByX = $derived(chartValuesByX(series));
  const left = (x: number) => chartLeft(xs, x);
  const top = (y: number) => chartTop(steps, y);
  const color = (item: LineChartSeries) => chartColor(series, item);
  const lines = $derived(chartLines(series, xs, steps));
  const restIndex = $derived(chartRest(series, xs));
  const index = $derived(Math.min(active ?? restIndex, xs.length - 1));
  const current = $derived(chartCurrent(series, xs, index, format, formatX, valuesByX));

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

  $effect(() => cancelMove);

  function point(event: PointerEvent & { currentTarget: HTMLElement }) {
    cancelMove();
    active = chartPointed(xs, event.clientX, event.currentTarget.getBoundingClientRect());
  }
  function move(event: PointerEvent & { currentTarget: HTMLElement }) {
    pendingClientX = event.clientX;
    pendingTarget = event.currentTarget;
    if (moveFrame) return;
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      const target = pendingTarget;
      pendingTarget = undefined;
      if (target) active = chartPointed(xs, pendingClientX, target.getBoundingClientRect());
    });
  }
  function leave() {
    cancelMove();
    active = undefined;
  }
</script>

<div {...rest} data-slot="line-chart" role="group" aria-label={label}>
  {#if legend}
    <div data-slot="line-chart-legend" aria-hidden="true">
      {#each series as item (item.id)}<span data-slot="line-chart-key" style:--line-chart-color={color(item)}>{item.label}</span>{/each}
    </div>
  {/if}
  {#if markers.some((marker) => marker.label)}
    <div data-slot="line-chart-labels" aria-hidden="true">
      {#each markers as marker, position (position)}
        {#if marker.label}
          <span data-slot="line-chart-label" data-side={marker.side ?? (left(marker.x) > 50 ? "start" : "end")} data-tone={marker.tone} style:--line-chart-x="{left(marker.x)}%" style:--line-chart-color={marker.color}>{marker.label}</span>
        {/if}
      {/each}
    </div>
  {/if}
  <div data-slot="line-chart-values" aria-hidden="true">
    {#each steps as value (value)}<span>{format(value)}</span>{/each}
  </div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div data-slot="line-chart-plot" onpointerdown={point} onpointermove={move} onpointerleave={leave}>
    {#each bands as band, position (position)}
      <span data-slot="line-chart-band" data-tone={band.tone} style:--line-chart-x="{left(band.from)}%" style:--line-chart-end="{left(band.to)}%"></span>
    {/each}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {#each steps as value (value)}<line data-slot="line-chart-grid" x1="0" x2="100" y1={top(value)} y2={top(value)} />{/each}
      {#each lines as line, position (line.series.id)}
        <g style:--line-chart-color={color(line.series)}>
          {#if line.area}
            <linearGradient id="{id}-{position}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" data-slot="line-chart-fade" />
              <stop offset="1" data-slot="line-chart-fade" data-end="" />
            </linearGradient>
            <path d={line.area} fill="url(#{id}-{position})" />
          {/if}
          <path d={line.solid} data-slot="line-chart-line" />
          {#if line.dashed}<path d={line.dashed} data-slot="line-chart-line" data-dashed="" />{/if}
        </g>
      {/each}
    </svg>
    {#each lines as line (line.series.id)}
      {#each line.dots as dot}
        <span data-slot="line-chart-dot" style:--line-chart-x="{dot.x}%" style:--line-chart-y="{dot.y}%" style:--line-chart-color={color(line.series)}></span>
      {/each}
    {/each}
    {#each markers as marker, position (position)}
      <span
        data-slot={marker.y === undefined ? "line-chart-rule" : "line-chart-dot"}
        data-tone={marker.tone}
        data-dashed={marker.dashed ? "" : undefined}
        style:--line-chart-x="{left(marker.x)}%"
        style:--line-chart-y={marker.y === undefined ? undefined : `${top(marker.y)}%`}
        style:--line-chart-color={marker.color}
      ></span>
    {/each}
    {#if current}
      <input
        type="range"
        data-slot="line-chart-cursor"
        min="0"
        max={xs.length - 1}
        value={index}
        aria-label={label}
        aria-describedby={description ? `${id}-description` : undefined}
        aria-valuetext={current.text}
        onfocus={() => (active ??= restIndex)}
        onblur={() => (active = undefined)}
        oninput={(event) => (active = event.currentTarget.valueAsNumber)}
      />
    {/if}
    {#if current && active !== undefined}
      <div data-slot="line-chart-crosshair" style:--line-chart-x="{left(current.x)}%" aria-hidden="true">
        {#each current.values as { series: item, value } (item.id)}
          <span data-slot="line-chart-dot" style:--line-chart-y="{top(value)}%" style:--line-chart-color={color(item)}></span>
        {/each}
        <div data-slot="line-chart-tooltip" data-side={left(current.x) > 50 ? "start" : "end"}>
          {#if tooltip}
            {@render tooltip({ x: current.x, values: current.values })}
          {:else}
            <span data-slot="line-chart-tooltip-title">{formatX(current.x)}</span>{#each current.values as { series: item, value } (item.id)}<span data-slot="line-chart-tooltip-row"><span data-slot="line-chart-key" style:--line-chart-color={color(item)}>{item.label}</span><span data-slot="line-chart-tooltip-value">{format(value)}</span></span>{/each}
          {/if}
        </div>
      </div>
    {/if}
  </div>
  {#if ticks.length}
    <div data-slot="line-chart-ticks" aria-hidden="true">
      {#each ticks as tick (tick.x)}
        <span data-slot="line-chart-tick" data-side={left(tick.x) <= 0 ? "end" : left(tick.x) >= 100 ? "start" : undefined} style:--line-chart-x="{left(tick.x)}%">{tick.label}</span>
      {/each}
    </div>
  {/if}
  {#if description}<p id="{id}-description" data-slot="line-chart-description">{description}</p>{/if}
</div>
