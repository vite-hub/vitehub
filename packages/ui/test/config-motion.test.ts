// @vitest-environment happy-dom
import { renderToString } from "@vue/server-renderer";
import { expect, it, onTestFinished, vi } from "vitest";
import { createApp, createSSRApp, h } from "vue";
import { createViteHubUI, createViteHubUIWithDeferredMotion, useViteHubUIIcons, useViteHubUIMotionEnabled } from "../src/config.ts";

it("animates an appear element on the first client render", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp({ render: () => h("div", { "data-motion-appear": "" }, "Hello") });
  app.use(createViteHubUI()).mount(root);
  onTestFinished(() => {
    app.unmount();
    root.remove();
  });
  const element = root.querySelector<HTMLElement>("[data-motion-appear]")!;
  const setProperty = vi.spyOn(element.style, "setProperty");
  await vi.waitFor(() => expect(setProperty).toHaveBeenCalledWith("opacity", "0"));
});

it("loads motion lazily in createViteHubUIWithDeferredMotion and stops cleanly on unmount", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp({
    setup() {
      const enabled = useViteHubUIMotionEnabled();
      const icons = useViteHubUIIcons();
      return () => h("div", { "data-enabled": String(enabled), "data-copy": icons.value.copy });
    },
  });
  app.use(createViteHubUIWithDeferredMotion({ icons: { copy: "i-lucide-clipboard" }, motion: { press: "opt-in" } })).mount(root);
  onTestFinished(() => {
    app.unmount();
    root.remove();
  });
  expect(app.directive("ring")).toBeDefined();
  expect(root.firstElementChild?.getAttribute("data-enabled")).toBe("true");
  expect(root.firstElementChild?.getAttribute("data-copy")).toBe("i-lucide-clipboard");

  const pressModeKey = Symbol.for("vite-hub.motion.press-mode");
  await vi.waitFor(() => expect(Reflect.get(globalThis, pressModeKey)).toBe("opt-in"));

  const inserted = document.createElement("div");
  inserted.setAttribute("data-motion-appear", "");
  const setProperty = vi.spyOn(inserted.style, "setProperty");
  root.append(inserted);
  await vi.waitFor(() => expect(setProperty).toHaveBeenCalledWith("opacity", "0"));
});

it("does not install motion after unmount or when motion is false in createViteHubUIWithDeferredMotion", async () => {
  const pressModeKey = Symbol.for("vite-hub.motion.press-mode");
  Reflect.set(globalThis, pressModeKey, "buttons");

  const root = document.createElement("div");
  document.body.append(root);
  const cancelled = createApp({ render: () => h("div") });
  cancelled.use(createViteHubUIWithDeferredMotion({ motion: { press: "all" } })).mount(root);
  cancelled.unmount();

  const disabled = createApp({
    setup() {
      const enabled = useViteHubUIMotionEnabled();
      return () => h("div", String(enabled));
    },
  });
  disabled.use(createViteHubUIWithDeferredMotion({ motion: false })).mount(root);
  onTestFinished(() => {
    disabled.unmount();
    root.remove();
  });
  expect(root.textContent).toBe("false");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(Reflect.get(globalThis, pressModeKey)).toBe("buttons");
});

it("renders identically on SSR with createViteHubUIWithDeferredMotion", async () => {
  const app = createSSRApp({
    setup() {
      const enabled = useViteHubUIMotionEnabled();
      return () => h("span", String(enabled));
    },
  });
  app.use(createViteHubUIWithDeferredMotion());
  expect(app.directive("ring")).toBeDefined();
  expect(await renderToString(app)).toBe("<span>true</span>");
});
