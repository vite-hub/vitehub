import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("@vite-hub/ui", () => ({ CopyButton: { render: () => null } }));

import type { ResizableStorage } from "@ui-sdk/vue/resizable";
import { rekaLayoutStorage } from "../src/console/runtime/components/console-session-trace-layout";
import Trace from "../src/console/runtime/components/console-session-trace.vue";
import type { AgentInvocationView } from "../src/console/runtime/components/invocation/types";

function memoryStorage(entries: Record<string, string> = {}) {
  const values = new Map(Object.entries(entries));
  const storage: ResizableStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
  return { storage, values };
}

describe("Console session trace layout", () => {
  it("reads the layout that Nuxt UI saved, in panel order", () => {
    const { storage } = memoryStorage({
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
    const { storage, values } = memoryStorage({
      "reka:vitehub-session-trace-layout": JSON.stringify({ waterfall: { expandToSizes: {}, layout: [100] } }),
    });
    const layouts = rekaLayoutStorage("vitehub-session-trace-layout", ["waterfall", "detail"], () => storage);

    layouts.setItem("ui-sdk-resizable:vitehub-session-trace-layout", JSON.stringify({ "waterfall,detail": [70, 30] }));

    expect([...values.keys()]).toEqual(["reka:vitehub-session-trace-layout"]);
    expect(JSON.parse(values.get("reka:vitehub-session-trace-layout") ?? "")).toEqual({
      waterfall: { expandToSizes: {}, layout: [100] },
      "detail,waterfall": { expandToSizes: {}, layout: [70, 30] },
    });
    expect(JSON.parse(layouts.getItem("") ?? "")).toEqual({ waterfall: [100], "waterfall,detail": [70, 30] });
  });

  it("ignores saved values that are not layouts", () => {
    const { storage } = memoryStorage({ "reka:trace": "not json" });
    const layouts = rekaLayoutStorage("trace", ["waterfall", "detail"], () => storage);

    expect(layouts.getItem("")).toBe("{}");
    layouts.setItem("", JSON.stringify({ waterfall: ["wide"] }));
    expect(layouts.getItem("")).toBe("{}");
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
