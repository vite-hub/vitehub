import type { AgentInvocationRecord, AgentInvocationSummary, AgentInvocations } from "@vite-hub/agent";
import {
  agentUsagePeriod,
  agentUsageRow,
  matchesAgentUsageQuery,
  summarizeAgentUsage,
  type AgentUsagePeriod,
  type AgentUsageQuery,
  type AgentUsageRow,
  type AgentUsageSummary,
} from "@vite-hub/agent/usage";
import { viteHubErrorDiagnostics } from "../../error-diagnostics.ts";
import { consoleHttpError } from "../../console/runtime/server/http-error.ts";

export {
  agentUsageCursor as usageCursor,
  invocationUsage,
  parseAgentUsageStatus as parseConsoleUsageStatus,
  parseAgentUsageWindow as parseConsoleUsageWindow,
} from "@vite-hub/agent/usage";

export type { AgentUsageQuery as UsageQuery } from "@vite-hub/agent/usage";

/** Keep every page inside the first request's date window and filter scope. */
export function usageQueryWindow(options: AgentUsageQuery): AgentUsagePeriod {
  const period = agentUsagePeriod(options);
  if (!("problem" in period)) return period;
  if (period.problem === "cursor") {
    throw consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0115({ message: "Invalid usage cursor" }));
  }
  const message = period.problem === "window" ? "Invalid usage window" : "Invalid usage timestamp";
  throw consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0072({ message }));
}

function legacyUsageObservationNames(summaries: readonly AgentInvocationSummary[]): string[] {
  const names = new Set<string>(["agent.invocation.finish", "agent.usage.recorded", "otlp.usage"]);
  for (const summary of summaries) {
    if (summary.origin === "otlp") {
      names.add("agent.model.call.finish");
      names.add("agent.model.call.error");
      names.add("agent.invocation.error");
    }
    if (summary.status === "cancelled") names.add("agent.invocation.cancelled");
    if (summary.status === "failed") names.add("agent.invocation.error");
  }
  return [...names];
}

const usageTimestampOffsetBufferMs = 24 * 60 * 60 * 1_000;

export async function createUsageSummary(
  invocations: AgentInvocations,
  options: AgentUsageQuery = {},
): Promise<AgentUsageSummary> {
  const period = usageQueryWindow(options);
  const updatedSince = new Date(Date.parse(period.from) - usageTimestampOffsetBufferMs).toISOString();
  const rows: AgentUsageRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await invocations.list({
      ...(options.agentName ? { agentName: options.agentName } : {}),
      ...(options.status ? { status: options.status } : {}),
      ...(cursor === undefined ? {} : { cursor }),
      updatedSince,
      limit: 100,
    });
    const selected: { row: AgentUsageRow; summary: AgentInvocationSummary }[] = [];
    const legacy: AgentInvocationSummary[] = [];
    for (const summary of page.invocations) {
      const row = agentUsageRow(summary);
      if (!matchesAgentUsageQuery(row, options, period)) continue;
      selected.push({ row, summary });
      if (summary.usageIncomplete === undefined) legacy.push(summary);
    }
    let byId: Map<string, AgentInvocationRecord> | undefined;
    if (legacy.length > 0) {
      const legacyIds = legacy.map((summary) => summary.id);
      const observationNames = legacyUsageObservationNames(legacy);
      const records = typeof invocations.getMany === "function"
        ? await invocations.getMany(legacyIds, { observationNames })
        : (await Promise.all(legacyIds.map((id) => invocations.get(id, { observationNames })))).filter(
            (record): record is AgentInvocationRecord => record !== undefined,
          );
      byId = new Map(records.map((record) => [record.id, record]));
    }
    for (const { row, summary } of selected) {
      if (summary.usageIncomplete !== undefined) {
        rows.push(row);
      } else {
        const record = byId?.get(summary.id);
        rows.push(record ? agentUsageRow(record) : row);
      }
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
  return summarizeAgentUsage(rows, options, period);
}
