import { describe, expect, it } from "vitest";

import {
  formatTraceTokens,
  slowestTraceSpan,
  traceHarness,
  traceStartBoundaryMs,
  traceTotals,
  traceTree,
} from "../src/console/runtime/components/console-session-trace-model";

type Span = Parameters<typeof traceTree>[0][number] &
  Parameters<typeof traceTotals>[0][number] & { name: string };

let sequence = 0;
function span(name: string, fields: Partial<Span> & Pick<Span, "operation">): Span {
  sequence += 1;
  return { durationMs: 100, name, sequence, startMs: sequence * 1000, status: "completed", ...fields };
}

const root = span("run", { durationMs: 9000, operation: "invoke_agent", spanId: "root", startMs: 0 });
const lead = span("chat sonnet", { inputTokens: 900, operation: "chat", model: "sonnet", outputTokens: 40, parentSpanId: "root", spanId: "lead" });
const helper = span("invoke_agent helper", { durationMs: 4000, operation: "invoke_agent", parentSpanId: "root", spanId: "helper" });
const helperChat = span("chat haiku", { cacheReadTokens: 500, durationMs: 3000, inputTokens: 700, model: "haiku", operation: "chat", outputTokens: 20, parentSpanId: "helper", spanId: "helperChat" });
const nested = span("invoke_agent nested", { operation: "invoke_agent", parentSpanId: "helper", spanId: "nested" });
const nestedTool = span("execute_tool grep", { durationMs: 3500, operation: "execute_tool", parentSpanId: "nested", spanId: "nestedTool", status: "failed" });

describe("Console session trace tree", () => {
  it("nests spans by parent id, depth first, children by start", () => {
    const { rows } = traceTree([nestedTool, helperChat, root, nested, helper, lead]);
    expect(rows.map(({ depth, span }) => `${depth} ${span.name}`)).toEqual([
      "0 run",
      "1 chat sonnet",
      "1 invoke_agent helper",
      "2 chat haiku",
      "2 invoke_agent nested",
      "3 execute_tool grep",
    ]);
  });

  it("hangs a span with an unknown parent under the run root, so native and ingested spans mix", () => {
    const native = span("execute_tool read", { operation: "execute_tool" });
    const orphan = span("chat opus", { operation: "chat", parentSpanId: "missing", spanId: "orphan" });
    const { rows } = traceTree([root, native, orphan]);
    expect(rows.map(({ depth, span }) => `${depth} ${span.name}`)).toEqual([
      "0 run",
      "1 execute_tool read",
      "1 chat opus",
    ]);
  });

  it("keeps every span when parent ids form a cycle", () => {
    const left = span("left", { operation: "invoke_agent", parentSpanId: "right", spanId: "left" });
    const right = span("right", { operation: "execute_tool", parentSpanId: "left", spanId: "right" });
    const { rows, subtree } = traceTree([root, left, right]);
    expect(rows).toHaveLength(3);
    expect(traceTotals(subtree(left)).toolCalls).toBe(1);
  });

  it("rolls totals up the subtree of a subagent", () => {
    const { subtree } = traceTree([root, lead, helper, helperChat, nested, nestedTool]);
    expect(traceTotals(subtree(helper))).toEqual({
      cacheReadTokens: 500,
      errors: 1,
      inputTokens: 700,
      llmCalls: 1,
      models: ["haiku"],
      outputTokens: 20,
      subagents: 2,
      toolCalls: 1,
    });
    expect(traceTotals(subtree(root)).models).toEqual(["sonnet", "haiku"]);
    expect(traceTotals(subtree(root)).subagents).toBe(2);
  });

  it("picks the slowest step, never an agent run", () => {
    expect(slowestTraceSpan([root, lead, helper, helperChat, nestedTool])).toBe(nestedTool);
    expect(slowestTraceSpan([root, helper])).toBeUndefined();
  });

  it("names the harness of an ingested run from its span names", () => {
    const named = (name: string) => [{ attributes: { "otlp.span.name": name } }];
    expect(traceHarness({ origin: "otlp" }, named("claude_code.llm_request"))).toBe("claude-code");
    expect(traceHarness({ origin: "otlp" }, named("ai.streamText"))).toBe("ai-sdk");
    expect(traceHarness({ agentName: "pi", origin: "otlp" }, named("chat gpt"))).toBe("pi");
    expect(traceHarness({ origin: "otlp" }, named("invoke_agent"))).toBe("otlp");
    expect(traceHarness({ origin: "console" }, named("claude_code.tool"))).toBeUndefined();
  });

  it("writes short token counts", () => {
    expect([0, 947, 1_000, 1_250, 2_000_000].map(formatTraceTokens)).toEqual(["0", "947", "1K", "1.3K", "2M"]);
  });

  it("handles empty, self-parenting, and corrupt spans and large boundary arrays without stack overflow", () => {
    expect(traceTree([]).rows).toEqual([]);
    const selfParent = span("self", { operation: "execute_tool", parentSpanId: "self-id", spanId: "self-id" });
    const missingIds = span("missing", { operation: "chat", parentSpanId: undefined, spanId: undefined });
    const built = traceTree([selfParent, missingIds]);
    expect(built.rows).toHaveLength(2);
    expect(built.subtree(selfParent)).toEqual([selfParent]);

    const largeStarts = Array.from({ length: 150_000 }, (_, index) => 1_000_000 + index);
    expect(traceStartBoundaryMs(2_000_000, largeStarts)).toBe(1_000_000);
    expect(Number.isNaN(traceStartBoundaryMs(100, [50, Number.NaN, 10]))).toBe(true);
  });
});
