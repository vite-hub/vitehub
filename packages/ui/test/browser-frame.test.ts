// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { type DefineComponent, h, nextTick } from "vue";
import { BrowserFrame as BrowserFrameSFC, type BrowserFramePage, type BrowserFrameProps } from "../src/index.ts";
import { mountTest, type ResizeObserverCallback, stubResizeObserver } from "./support/dom.ts";

const BrowserFrame = BrowserFrameSFC as DefineComponent<BrowserFrameProps>;

function frame(props: BrowserFrameProps = {}, slots: Record<string, () => unknown> = {}) {
  stubResizeObserver();
  return mountTest(BrowserFrame, { props, slots: { default: () => h("iframe", { title: "Page" }), ...slots } });
}
const page = (wrapper: ReturnType<typeof frame>) => wrapper.get('[data-slot="device-frame-page"]');
const button = (wrapper: ReturnType<typeof frame>, label: string) => wrapper.get(`[data-slot="browser-frame-button"][aria-label="${label}"]`);

it("shows the address and emits reload, and reload waits while the page loads", async () => {
  const wrapper = frame({ url: "example.com/blog" });
  expect(wrapper.get('[data-slot="browser-frame-url"]').text()).toBe("example.com/blog");
  await button(wrapper, "Reload").trigger("click");
  expect(wrapper.emitted("reload")).toHaveLength(1);
  await wrapper.setProps({ loading: true });
  expect(button(wrapper, "Reload").attributes()).toMatchObject({ "aria-busy": "true", "aria-disabled": "true" });
  await button(wrapper, "Reload").trigger("click");
  expect(wrapper.emitted("reload")).toHaveLength(1);
});

it("sizes the same page to a phone and back", async () => {
  const wrapper = frame();
  const iframe = wrapper.get("iframe").element;
  expect(page(wrapper).attributes("style")).toBeUndefined();
  await button(wrapper, "Mobile").trigger("click");
  expect(wrapper.emitted("update:viewport")).toEqual([["mobile"]]);
  expect(button(wrapper, "Mobile").attributes("aria-pressed")).toBe("true");
  expect(page(wrapper).attributes("style")).toContain("width: 393px");
  expect(wrapper.find('[data-slot="device-frame-toolbar"]').exists()).toBe(false);
  await button(wrapper, "Desktop").trigger("click");
  expect(page(wrapper).attributes("style")).toBeUndefined();
  expect(wrapper.get("iframe").element).toBe(iframe);
});

it("gives the page its viewport, size in CSS pixels, and scale", async () => {
  let resized: ResizeObserverCallback = () => {};
  stubResizeObserver((callback) => { resized = callback; });
  let seen: BrowserFramePage | undefined;
  const wrapper = mountTest(BrowserFrame, { slots: { default: (scope: BrowserFramePage) => { seen = scope; return h("iframe", { title: "Page" }); } } });
  resized([{ contentRect: { width: 800, height: 426 } }]);
  await nextTick();
  expect(seen).toEqual({ viewport: "desktop", width: 800, height: 426, scale: 1 });
  await button(wrapper, "Mobile").trigger("click");
  expect(seen).toEqual({ viewport: "mobile", width: 393, height: 852, scale: 0.5 });
});

it("starts from the default viewport and rulers when they are not bound", async () => {
  const wrapper = frame({ defaultViewport: "mobile", defaultRulers: true });
  expect(page(wrapper).attributes("style")).toContain("width: 393px");
  expect(wrapper.find('[data-slot="device-frame-ruler"]').exists()).toBe(true);
  await button(wrapper, "Desktop").trigger("click");
  expect(page(wrapper).attributes("style")).toBeUndefined();
});

it("draws rulers with the page size and a tick for each breakpoint that fits", async () => {
  const wrapper = frame({ viewport: "mobile", breakpoints: [{ label: "Small", width: 320 }, { label: "Wide", width: 1024 }] });
  expect(wrapper.find('[data-slot="device-frame-ruler"]').exists()).toBe(false);
  await button(wrapper, "Rulers").trigger("click");
  expect(wrapper.emitted("update:rulers")).toEqual([[true]]);
  expect(button(wrapper, "Rulers").attributes("aria-pressed")).toBe("true");
  expect(wrapper.get('[data-slot="device-frame-ruler-readout"]').text()).toBe("393 × 852");
  expect(wrapper.findAll('[data-axis="x"] [data-slot="device-frame-ruler-mark"]').map((mark) => mark.text())).toEqual(["100", "200", "300"]);
  const ticks = wrapper.findAll('[data-slot="device-frame-ruler-breakpoint"]');
  expect(ticks).toHaveLength(1);
  expect(ticks[0]!.attributes("data-within")).toBe("");
});

it("links to the page in a new tab only when it has an href", async () => {
  const wrapper = frame();
  expect(wrapper.find('[aria-label="Open in a new tab"]').exists()).toBe(false);
  await wrapper.setProps({ href: "https://example.com/blog" });
  expect(button(wrapper, "Open in a new tab").attributes()).toMatchObject({ href: "https://example.com/blog", target: "_blank", rel: "noopener" });
});

it("shows only the listed controls, and no bar when there are none", async () => {
  const wrapper = frame({ controls: ["dots", "address"], url: "example.com" }, {
    "address-leading": () => h("i", { "data-test": "lead" }),
    "address-trailing": () => h("b", { "data-test": "badge" }, "Draft"),
    start: () => h("button", { "data-test": "start", type: "button" }, "Back"),
    actions: () => h("span", { "data-test": "actions" }),
    end: () => h("span", { "data-test": "end" }),
  });
  const bar = wrapper.get('[data-slot="browser-frame-bar"]');
  expect(bar.attributes()).toMatchObject({ role: "group", "aria-label": "Browser" });
  expect(wrapper.findAll('[data-slot="browser-frame-button"]')).toHaveLength(0);
  expect(Array.from(bar.element.children, (child) => child.getAttribute("data-slot") ?? child.getAttribute("data-test"))).toEqual(["browser-frame-dots", "start", "browser-frame-address", "actions", "end"]);
  expect(Array.from(wrapper.get('[data-slot="browser-frame-address"]').element.children, (child) => child.getAttribute("data-test") ?? child.getAttribute("data-slot"))).toEqual(["lead", "browser-frame-url", "badge"]);
  await wrapper.setProps({ controls: [] });
  expect(wrapper.find('[data-slot="browser-frame-bar"]').exists()).toBe(true);
  wrapper.unmount();
  const bare = frame({ controls: [] });
  expect(bare.find('[data-slot="browser-frame-bar"]').exists()).toBe(false);
  expect(bare.find("iframe").exists()).toBe(true);
});
