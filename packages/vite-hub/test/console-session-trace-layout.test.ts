import { ingestOtlpTraces } from "@vite-hub/agent";
import { createMemoryAgentInvocationStore } from "@vite-hub/agent/server";
import subagents from "../../../playground/console/otlp-subagents.json" with { type: "json" };
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("@vite-hub/ui", () => ({ CopyButton: { render: () => null }, RollNumber: { render: () => null } }));

import { rekaLayoutStorage } from "../src/console/runtime/components/console-session-trace-layout";
import Trace from "../src/console/runtime/components/console-session-trace.vue";
import type { AgentInvocationView } from "../src/console/runtime/components/invocation/types";
import { memoryStorage } from "./support/console-harness.ts";

describe("Console session trace layout", () => {
  it("reads the layout that Nuxt UI saved, in panel order", () => {
    const storage = memoryStorage({
      "reka:vitehub-session-trace-layout": JSON.stringify({
        "detail,waterfall": { expandToSizes: {}, layout: [58.2, 41.8] },
        waterfall: { expandToSizes: {}, layout: [100] },
        "detail,other": { expandToSizes: {}, layout: [50, 50] },
      }),
    });
    const layouts = rekaLayoutStorage("vitehub-session-trace-layout", ["waterfall", "detail"], () => storage);

    expect(JSON.parse(layouts.getItem("ui-sdk-resizable:vitehub-session-trace-layout") ?? "")).toEqual({
      "waterfall,detail": [58.2, 41.8],
      waterfall: [100],
    });
  });

  it("writes the Nuxt UI key and format, and keeps other entries", () => {
    const storage = memoryStorage({
      "reka:vitehub-session-trace-layout": JSON.stringify({ waterfall: { expandToSizes: {}, layout: [100] } }),
    });
    const layouts = rekaLayoutStorage("vitehub-session-trace-layout", ["waterfall", "detail"], () => storage);

    layouts.setItem("ui-sdk-resizable:vitehub-session-trace-layout", JSON.stringify({ "waterfall,detail": [70, 30] }));

    expect([...storage.values.keys()]).toEqual(["reka:vitehub-session-trace-layout"]);
    expect(JSON.parse(storage.values.get("reka:vitehub-session-trace-layout") ?? "")).toEqual({
      waterfall: { expandToSizes: {}, layout: [100] },
      "detail,waterfall": { expandToSizes: {}, layout: [70, 30] },
    });
    expect(JSON.parse(layouts.getItem("") ?? "")).toEqual({ waterfall: [100], "waterfall,detail": [70, 30] });
  });

  it("ignores saved values that are not layouts", () => {
    const storage = memoryStorage({ "reka:trace": "not json" });
    const layouts = rekaLayoutStorage("trace", ["waterfall", "detail"], () => storage);

    expect(layouts.getItem("")).toBe("{}");
    layouts.setItem("", JSON.stringify({ waterfall: ["wide"] }));
    expect(layouts.getItem("")).toBe("{}");
  });

  it("keeps nested agent lifecycles independent of the completed run", async () => {
    const store = createMemoryAgentInvocationStore();
    const result = await ingestOtlpTraces(store, subagents);
    if (!result.ok) throw new Error("Invalid subagent fixture");
    const run = await store.get(result.runIds[0]!);
    if (!run) throw new Error("Missing subagent run");
    const render = (invocation: AgentInvocationView) =>
      renderToString(createSSRApp({ render: () => h(Trace, { invocation }) }));
    const html = await render(run);
    const rows = html.split("</button>");
    expect(rows.find(row => row.includes("invoke_agent source-checker"))).toContain("7.6s");
    expect(rows.find(row => row.includes("invoke_agent citation-checker"))).toContain("5s");

    const failed = await render({
      ...run,
      observations: run.observations.map(event =>
        event.name === "agent.subagent.finish" && event.attributes?.["gen_ai.agent.name"] === "citation-checker"
          ? { ...event, name: "agent.subagent.error" }
          : event,
      ),
    });
    expect(failed.split("</button>").find(row => row.includes("invoke_agent citation-checker"))).toContain('data-status="failed"');
    expect(failed.split("</button>").find(row => row.includes("invoke_agent research-lead"))).toContain(
      'data-status="completed"',
    );

    const partial = await render({
      ...run,
      observations: run.observations.filter(event => event.name.startsWith("agent.subagent.")),
    });
    expect(partial.split("</button>").find(row => row.includes("invoke_agent research-lead"))).toContain("14.2s");
  });

  it("shows the full failed OTLP interval when a child ends after the root", async () => {
    const invocation: AgentInvocationView = {
      createdAt: "2026-11-30T10:00:00.500Z",
      failedAt: "2026-11-30T10:00:05.000Z",
      completedAt: "2026-11-30T10:00:06.000Z",
      id: "otlp_split",
      observations: [],
      origin: "otlp",
      status: "failed",
      traceId: "split",
      updatedAt: "2026-11-30T10:00:06.000Z",
    };
    const html = await renderToString(createSSRApp({ render: () => h(Trace, { invocation }) }));
    expect(html).toContain("5.5s");
  });

  it("renders the waterfall and detail panels with a vertical handle", async () => {
    const invocation: AgentInvocationView = {
      agentName: "support",
      createdAt: "2026-11-30T10:00:00.000Z",
      id: "inv_1",
      observations: [],
      status: "completed",
      traceId: "trace_1",
      updatedAt: "2026-11-30T10:00:02.000Z",
    };
    const html = await renderToString(createSSRApp({ render: () => h(Trace, { invocation }) }));

    expect(html).toContain('id="session-trace-layout"');
    expect(html).toContain('data-orientation="vertical"');
    expect(html).toContain('id="waterfall"');
    expect(html).toContain('id="detail"');
    expect(html).toContain('role="separator"');
    expect(html).toContain('id="session-trace-layout-handle-0"');
    expect(html).toContain("session-trace__detail");
  });
});
