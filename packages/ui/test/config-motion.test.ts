// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { createApp, h } from "vue";
import { createViteHubUI } from "../src/config.ts";

it("animates an appear element on the first client render", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp({ render: () => h("div", { "data-motion-appear": "" }, "Hello") });
  app.use(createViteHubUI()).mount(root);
  try {
    const element = root.querySelector<HTMLElement>("[data-motion-appear]")!;
    const setProperty = vi.spyOn(element.style, "setProperty");
    await vi.waitFor(() => expect(setProperty).toHaveBeenCalledWith("opacity", "0"));
  } finally {
    app.unmount();
    root.remove();
  }
});
