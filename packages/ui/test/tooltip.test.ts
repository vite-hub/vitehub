// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { h } from "vue";
import { ViteHubTooltip } from "../src/ui-sdk/components.ts";

it("closes a visible tooltip when disabled and does not reopen it until the next hover", async () => {
  vi.useFakeTimers();
  const view = mount(ViteHubTooltip, {
    attachTo: document.body,
    props: { delay: 150, text: "Search" },
    slots: { default: () => h("button", "Search") },
  });
  const visible = () => document.querySelector('[data-slot="tooltip-content"][data-open]');
  try {
    await view.get("button").trigger("pointerenter", { pointerType: "mouse" });
    await vi.advanceTimersByTimeAsync(150);
    expect(visible()?.textContent).toBe("Search");
    await view.setProps({ disabled: true });
    expect(visible()).toBeNull();
    await view.setProps({ disabled: false });
    expect(visible()).toBeNull();
  }
  finally {
    view.unmount();
    vi.useRealTimers();
  }
});
