import type { TraceLineStatus } from "../trace/types.ts";

const labels: Record<string, string> = { cancelled: "Cancelled", completed: "Completed", failed: "Failed", running: "Working" };

export function formatDuration(ms: number): string {
  const whole = Math.round(ms);
  if (whole < 1_000) return `${whole}ms`;
  const elapsed = Math.max(ms, 1_000);
  const seconds = Math.floor(elapsed / 1_000);
  if (seconds < 10) return `${seconds}.${Math.floor((elapsed % 1_000) / 100)}s`;
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function lineStatus(status: string): TraceLineStatus | undefined {
  if (status === "failed") return "error";
  if (status === "running") return "running";
  return undefined;
}

export function describeStatus(status: string, duration: number | undefined): string {
  const label = Object.hasOwn(labels, status) ? labels[status] : String(status);
  return [label, duration === undefined ? undefined : formatDuration(duration)].filter(Boolean).join(" · ");
}

export function attributesOf(step: { attributes?: Record<string, unknown> }): Record<string, unknown> | undefined {
  try {
    const candidate = step.attributes;
    if (candidate && Object.keys(candidate).length > 0) return candidate;
    return undefined;
  }
  catch {
    try {
      return step.attributes;
    }
    catch {
      return undefined;
    }
  }
}
