<script lang="ts">
  import { TraceRun, type TraceRunData } from "../../.generated/svelte/components/vitehub/trace-run/index.ts";

  const empty: TraceRunData = { id: "empty", status: "running", steps: [] };
  const mixed: TraceRunData = {
    id: "mixed",
    status: "failed",
    durationMs: 65_000,
    steps: [
      { id: "plain", name: "No attributes", status: "completed", durationMs: 12 },
      { id: "blank", name: "Empty attributes", status: "completed", attributes: {} },
      { id: "attributes", name: "With attributes", status: "running", durationMs: 4_200, attributes: { query: "select 1", rows: 3, nested: { ok: true } } },
      { id: "cancelled", name: "Cancelled step", status: "cancelled", durationMs: 999 },
      { id: "unknown", name: "Unknown status", status: "paused" },
      { id: "failed", name: "Failed step", status: "failed", durationMs: 2_500_000, attributes: { error: "timeout" } },
    ],
  };
  const unknown: TraceRunData = { id: "unknown", status: "queued", steps: [{ id: "only", name: "Only step", status: "queued" }] };
  const custom: TraceRunData = { id: "custom", status: "completed", durationMs: 10, steps: [{ id: "first", name: "First", status: "completed" }, { id: "second", name: "Second", status: "failed" }] };
</script>

<div data-slot="example-trace-run-states" style="max-width: 32rem">
  <div data-slot="example-empty"><TraceRun run={empty} defaultOpen /></div>
  <div data-slot="example-mixed"><TraceRun run={mixed} defaultOpen /></div>
  <div data-slot="example-unknown"><TraceRun run={unknown} defaultOpen /></div>
  <div data-slot="example-closed"><TraceRun run={mixed} class="example-class" /></div>
  <div data-slot="example-custom">
    <TraceRun run={custom} defaultOpen>
      {#snippet title({ run })}<b data-slot="example-title">Run {run.id} ({run.steps.length})</b>{/snippet}
      {#snippet step({ step })}<i data-slot="example-step">{step.name}: {step.status}</i>{/snippet}
    </TraceRun>
  </div>
</div>
