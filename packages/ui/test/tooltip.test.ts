// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { h } from "vue";
import { ViteHubTooltip } from "../src/ui-sdk/components.ts";
import { fakeTimers, mountTest } from "./support/dom.ts";

it("closes a visible tooltip when disabled and does not reopen it until the next hover", async () => {
  fakeTimers();
  const view = mountTest(ViteHubTooltip, {
    attachTo: document.body,
    props: { delay: 150, text: "Search" },
    slots: { default: () => h("button", "Search") },
  });
  const visible = () => document.querySelector('[data-slot="tooltip-content"][data-open]');
  await view.get("button").trigger("pointerenter", { pointerType: "mouse" });
  await vi.advanceTimersByTimeAsync(150);
  expect(visible()?.textContent).toBe("Search");
  await view.setProps({ disabled: true });
  expect(visible()).toBeNull();
  await view.setProps({ disabled: false });
  expect(visible()).toBeNull();
});
