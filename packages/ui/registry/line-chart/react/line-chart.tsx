"use client";

import "../../core/vitehub.css";
import "../line-chart.css";
import { useId, useState } from "react";
import type { CSSProperties, HTMLAttributes, PointerEvent } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { chartColor, chartCurrent, chartLeft, chartLines, chartPointed, chartRest, chartSteps, chartTop, chartXs } from "../core.ts";
import type { LineChartProps as LineChartContract, LineChartSeries, LineChartSlots } from "../types.ts";

export type LineChartProps = ReactProps<LineChartContract, NoEmits, LineChartSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

const vars = (values: Record<string, string | undefined>): CSSProperties => values;
const formatNumber = (value: number) => value.toLocaleString("en");

export function LineChart({ label, description, series, max, ticks = [], bands = [], markers = [], legend, format = formatNumber, formatX = formatNumber, tooltip, ...rest }: LineChartProps) {
  const id = useId();
  const [active, setActive] = useState<number>();
  const xs = chartXs(series);
  const steps = chartSteps(series, max);
  const left = (x: number) => chartLeft(xs, x);
  const top = (y: number) => chartTop(steps, y);
  const color = (item: LineChartSeries) => chartColor(series, item);
  const lines = chartLines(series, xs, steps);
  const resting = chartRest(series, xs);
  const index = Math.min(active ?? resting, xs.length - 1);
  const current = chartCurrent(series, xs, index, format, formatX);
  const point = (event: PointerEvent<HTMLDivElement>) => setActive(chartPointed(xs, event.clientX, event.currentTarget.getBoundingClientRect()));
  return (
    <div {...rest} data-slot="line-chart" role="group" aria-label={label}>
      {legend && (
        <div data-slot="line-chart-legend" aria-hidden="true">
          {series.map((item) => <span key={item.id} data-slot="line-chart-key" style={vars({ "--line-chart-color": color(item) })}>{item.label}</span>)}
        </div>
      )}
      {markers.some((marker) => marker.label) && (
        <div data-slot="line-chart-labels" aria-hidden="true">
          {markers.map((marker, position) => marker.label && (
            <span key={position} data-slot="line-chart-label" data-side={marker.side ?? (left(marker.x) > 50 ? "start" : "end")} data-tone={marker.tone} style={vars({ "--line-chart-x": `${left(marker.x)}%`, "--line-chart-color": marker.color })}>{marker.label}</span>
          ))}
        </div>
      )}
      <div data-slot="line-chart-values" aria-hidden="true">
        {steps.map((value) => <span key={value}>{format(value)}</span>)}
      </div>
      <div data-slot="line-chart-plot" onPointerDown={point} onPointerMove={point} onPointerLeave={() => setActive(undefined)}>
        {bands.map((band, position) => <span key={`band-${position}`} data-slot="line-chart-band" data-tone={band.tone} style={vars({ "--line-chart-x": `${left(band.from)}%`, "--line-chart-end": `${left(band.to)}%` })} />)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {steps.map((value) => <line key={value} data-slot="line-chart-grid" x1="0" x2="100" y1={top(value)} y2={top(value)} />)}
          {lines.map((line, position) => (
            <g key={line.series.id} style={vars({ "--line-chart-color": color(line.series) })}>
              {line.area && (
                <>
                  <linearGradient id={`${id}-${position}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" data-slot="line-chart-fade" />
                    <stop offset="1" data-slot="line-chart-fade" data-end="" />
                  </linearGradient>
                  <path d={line.area} fill={`url(#${id}-${position})`} />
                </>
              )}
              <path d={line.solid} data-slot="line-chart-line" />
              {line.dashed && <path d={line.dashed} data-slot="line-chart-line" data-dashed="" />}
            </g>
          ))}
        </svg>
        {lines.map((line) => line.dots.map((dot, index) => <span key={`${line.series.id}-${index}`} data-slot="line-chart-dot" style={vars({ "--line-chart-x": `${dot.x}%`, "--line-chart-y": `${dot.y}%`, "--line-chart-color": color(line.series) })} />))}
        {markers.map((marker, position) => (
          <span
            key={`marker-${position}`}
            data-slot={marker.y === undefined ? "line-chart-rule" : "line-chart-dot"}
            data-tone={marker.tone}
            data-dashed={marker.dashed ? "" : undefined}
            style={vars({ "--line-chart-x": `${left(marker.x)}%`, "--line-chart-y": marker.y === undefined ? undefined : `${top(marker.y)}%`, "--line-chart-color": marker.color })}
          />
        ))}
        {current && (
          <input
            type="range"
            data-slot="line-chart-cursor"
            min="0"
            max={xs.length - 1}
            value={index}
            aria-label={label}
            aria-describedby={description ? `${id}-description` : undefined}
            aria-valuetext={current.text}
            onFocus={() => setActive(active ?? resting)}
            onBlur={() => setActive(undefined)}
            onChange={(event) => setActive(event.currentTarget.valueAsNumber)}
          />
        )}
        {current && active !== undefined && (
          <div data-slot="line-chart-crosshair" style={vars({ "--line-chart-x": `${left(current.x)}%` })} aria-hidden="true">
            {current.values.map(({ series: item, value }) => <span key={item.id} data-slot="line-chart-dot" style={vars({ "--line-chart-y": `${top(value)}%`, "--line-chart-color": color(item) })} />)}
            <div data-slot="line-chart-tooltip" data-side={left(current.x) > 50 ? "start" : "end"}>
              {tooltip === undefined
                ? (
                  <>
                    <span data-slot="line-chart-tooltip-title">{formatX(current.x)}</span>
                    {current.values.map(({ series: item, value }) => (
                      <span key={item.id} data-slot="line-chart-tooltip-row">
                        <span data-slot="line-chart-key" style={vars({ "--line-chart-color": color(item) })}>{item.label}</span>
                        <span data-slot="line-chart-tooltip-value">{format(value)}</span>
                      </span>
                    ))}
                  </>
                )
                : renderSlot(tooltip, { x: current.x, values: current.values })}
            </div>
          </div>
        )}
      </div>
      {ticks.length > 0 && (
        <div data-slot="line-chart-ticks" aria-hidden="true">
          {ticks.map((tick) => <span key={tick.x} data-slot="line-chart-tick" data-side={left(tick.x) <= 0 ? "end" : left(tick.x) >= 100 ? "start" : undefined} style={vars({ "--line-chart-x": `${left(tick.x)}%` })}>{tick.label}</span>)}
        </div>
      )}
      {description && <p id={`${id}-description`} data-slot="line-chart-description">{description}</p>}
    </div>
  );
}
