import { LineChart } from "../../.generated/react/components/vitehub/line-chart/index.ts";
import type { LineChartSeries } from "../../.generated/react/components/vitehub/line-chart/index.ts";
import { day, now, points, reset, ticks, time } from "../../../registry/example-line-chart/data.ts";

const two: LineChartSeries[] = [
  { id: "a", label: "Reads", points: [{ x: 0, y: 10 }, { x: 1, y: 40 }, { x: 2, y: 25 }, { x: 3, y: 60 }] },
  { id: "b", label: "Writes", color: "rebeccapurple", points: [{ x: 0, y: 5 }, { x: 1, y: null }, { x: 2, y: 30 }, { x: 3, y: 20 }] },
];

export function LineChartStatesExample() {
  return (
    <div data-slot="example-line-chart" style={{ maxWidth: "32rem" }}>
      <div data-slot="example-full">
        <LineChart
          label="Storage left"
          description="30% is left now."
          series={[{ id: "storage", label: "Storage left", points, area: true, dashedFrom: now }]}
          max={100}
          ticks={ticks}
          bands={[{ from: now, to: 7 * day, tone: "warning" }]}
          markers={[{ x: now, label: "Now", side: "start" }, { x: reset, label: "Reset", dashed: true, tone: "error" }, { x: now, y: 30, color: "var(--chart-1)" }]}
          format={(value) => `${value}%`}
          formatX={time}
          className="example-class"
        />
      </div>
      <div data-slot="example-two"><LineChart label="Reads and writes" series={two} legend /></div>
      <div data-slot="example-tooltip">
        <LineChart label="Custom tooltip" series={two} tooltip={({ x, values }) => <b data-slot="example-tip">{`x ${x}: ${values.map(({ series, value }) => `${series.id}=${value}`).join(" ")}`}</b>} />
      </div>
      <div data-slot="example-single"><LineChart label="One point" series={[{ id: "s", label: "Single", points: [{ x: 5, y: 12 }] }]} /></div>
      <div data-slot="example-none"><LineChart label="No points" series={[{ id: "n", label: "Empty", points: [] }]} /></div>
      <div data-slot="example-no-series"><LineChart label="No series" series={[]} /></div>
      <div data-slot="example-equal"><LineChart label="Equal values" series={[{ id: "e", label: "Flat", points: [{ x: 0, y: 7 }, { x: 1, y: 7 }, { x: 2, y: 7 }] }]} /></div>
      <div data-slot="example-zero"><LineChart label="All zero" series={[{ id: "z", label: "Zero", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }]} /></div>
      <div data-slot="example-gap">
        <LineChart label="A gap" series={[{ id: "g", label: "Gap", area: true, points: [{ x: 0, y: 3 }, { x: 1, y: 8 }, { x: 2, y: null }, { x: 3, y: 5 }, { x: 4, y: null }, { x: 5, y: 9 }, { x: 6, y: 2 }] }]} ticks={[{ x: 0, label: "start" }, { x: 6, label: "end" }]} />
      </div>
    </div>
  );
}
