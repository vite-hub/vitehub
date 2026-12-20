// @vitest-environment happy-dom

import { defineComponent, h } from "vue";
import { describe, expect, it, vi } from "vitest";
import { renderSSR } from "./support/dom.ts";

vi.mock("../src/internal/pierre-code-view.ts", () => ({
  PierreCodeView: defineComponent({ render: () => h("div", "code view loaded") }),
  PierreDiff: defineComponent({
    props: { patch: String },
    render() {
      return h("div", { "data-pierre-diff": "" }, this.patch);
    },
  }),
  PierreFile: defineComponent({ render: () => h("div", "file loaded") }),
  PierreUnresolvedFile: defineComponent({ render: () => h("div", "unresolved file loaded") }),
}));

import { PatchDiff } from "../src/components/code-view.ts";

describe("lazy code views", () => {
  it("resolves the same adapter while rendering on the server", async () => {
    const html = await renderSSR(() => h(PatchDiff, { patch: "server.patch" }));
    expect(html).toContain("server.patch");
    expect(html).toContain("data-pierre-diff");
  });
});
