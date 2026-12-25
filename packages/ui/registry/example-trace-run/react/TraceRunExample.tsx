import { TraceRun } from "../../trace-run/react/index.ts";
import type { TraceRunData } from "../../trace-run/react/index.ts";

const run: TraceRunData = {
  id: "run_8f2c",
  status: "completed",
  durationMs: 1840,
  steps: [
    { id: "read", name: "Read the schedule", status: "completed", durationMs: 12 },
    { id: "send", name: "Send the digest", status: "completed", durationMs: 1828, attributes: { to: "team@example.com", items: 4 } },
  ],
};

export function TraceRunExample() {
  return (
    <div data-slot="example-trace-run" style={{ maxWidth: "32rem" }}>
      <TraceRun run={run} />
    </div>
  );
}
