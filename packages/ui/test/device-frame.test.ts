// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { type DefineComponent, h, nextTick } from "vue";
import { DeviceFrame as DeviceFrameSFC, DeviceFrameToolbar, type DeviceFrameProps, type DeviceFrameSize } from "../src/index.ts";
import { mountTest, stubAnimationFrames, stubResizeObserver, type ResizeObserverCallback } from "./support/dom.ts";

const DeviceFrame = DeviceFrameSFC as DefineComponent<DeviceFrameProps>;

afterEach(() => { localStorage.clear(); });

function frame(props: DeviceFrameProps = {}, slots: Record<string, () => unknown> = {}) {
  stubResizeObserver();
  return mountTest(DeviceFrame, { props, slots: { default: () => h("iframe", { title: "Page" }), ...slots } });
}
const page = (wrapper: ReturnType<typeof frame>) => wrapper.get('[data-slot="device-frame-page"]');

it("shows the content full size until device mode is on", async () => {
  const wrapper = frame();
  expect(wrapper.find("[role='toolbar']").exists()).toBe(false);
  expect(page(wrapper).attributes("style")).toBeUndefined();
});

it("sizes the page to the device and keeps the same element when it turns off", async () => {
  const wrapper = frame({ defaultValue: { on: true } });
  const iframe = wrapper.get("iframe").element;
  expect(page(wrapper).attributes("style")).toContain("width: 393px");
  expect(page(wrapper).attributes("style")).toContain("height: 852px");
  await wrapper.get("[aria-label='Leave device mode']").trigger("click");
  expect(wrapper.find("[role='toolbar']").exists()).toBe(false);
  expect(wrapper.get("iframe").element).toBe(iframe);
});

it("picks a device, rotates, and sets a breakpoint width", async () => {
  const wrapper = frame({ defaultValue: { on: true } });
  await wrapper.get("select").setValue("ipad");
  expect(page(wrapper).attributes("style")).toContain("width: 820px");
  await wrapper.get('[data-slot="device-frame-button"]').trigger("click");
  expect(page(wrapper).attributes("style")).toContain("width: 1180px");
  await wrapper.get("[aria-label='Tablet, 768 pixels wide']").trigger("click");
  expect(wrapper.get("[aria-label='Tablet, 768 pixels wide']").attributes("aria-pressed")).toBe("true");
  expect((wrapper.get("select").element as HTMLSelectElement).value).toBe("custom");
});

it("emits every change and holds a controlled size until the parent accepts it", async () => {
  const size: DeviceFrameSize = { on: true, id: "iphone", width: 393, height: 852, zoom: null };
  const wrapper = frame({ modelValue: size });
  await wrapper.get("[aria-label='Width']").setValue("500");
  expect(wrapper.emitted("update:modelValue")?.[0]?.[0]).toMatchObject({ id: "custom", width: 500, height: 852 });
  expect(page(wrapper).attributes("style")).toContain("width: 393px");
  await wrapper.setProps({ modelValue: { ...size, width: 500, id: "custom" } });
  expect(page(wrapper).attributes("style")).toContain("width: 500px");
});

it("keeps an uncontrolled size in local storage", async () => {
  const first = frame({ storageKey: "test:device", defaultValue: { on: true } });
  await first.get("select").setValue("laptop");
  first.unmount();
  const second = frame({ storageKey: "test:device" });
  await nextTick();
  expect(page(second).attributes("style")).toContain("width: 1280px");
});

it("clamps typed sizes and resizes from a focused edge with the arrow keys", async () => {
  const wrapper = frame({ defaultValue: { on: true } });
  await wrapper.get("[aria-label='Width']").setValue("10");
  expect(page(wrapper).attributes("style")).toContain("width: 240px");
  await wrapper.get("[aria-label='Drag to change the width']").trigger("keydown", { key: "ArrowRight", shiftKey: true });
  expect(page(wrapper).attributes("style")).toContain("width: 290px");
  await wrapper.get("[aria-label='Drag to change the height']").trigger("keydown", { key: "ArrowUp" });
  expect(page(wrapper).attributes("style")).toContain("height: 842px");
});

it("shows the content without the bar while disabled, and keeps the size", async () => {
  const wrapper = frame({ defaultValue: { on: true }, disabled: true });
  expect(wrapper.find("[role='toolbar']").exists()).toBe(false);
  await wrapper.setProps({ disabled: false });
  await nextTick();
  expect(wrapper.find("[role='toolbar']").exists()).toBe(true);
});

it("sizes the page without its own bar when the toolbar slot is empty", async () => {
  const wrapper = frame({ defaultValue: { on: true } }, { toolbar: () => [] });
  expect(wrapper.find("[role='toolbar']").exists()).toBe(false);
  expect(page(wrapper).attributes("style")).toContain("width: 393px");
});

it("takes its own toolbar with content at the start and the end", async () => {
  const wrapper = frame({ defaultValue: { on: true } }, {
    toolbar: () => h(DeviceFrameToolbar, { label: "Screen" }, {
      start: () => h("span", { "data-test": "start" }, "Start"),
      end: () => h("button", { "data-test": "end", type: "button" }, "Share"),
    }),
  });
  const bar = wrapper.get('[data-slot="device-frame-toolbar"]');
  expect(bar.attributes("aria-label")).toBe("Screen");
  expect(bar.element.firstElementChild?.getAttribute("data-test")).toBe("start");
  expect(wrapper.get('[data-slot="device-frame-end"] [data-test="end"]').text()).toBe("Share");
  await wrapper.get("select").setValue("ipad");
  expect(page(wrapper).attributes("style")).toContain("width: 820px");
});

it("fits the page to the room once per frame, however often the room changes", async () => {
  let resized: ResizeObserverCallback = () => {};
  stubResizeObserver((callback) => { resized = callback; });
  const raf = stubAnimationFrames();
  const wrapper = mountTest(DeviceFrame, { props: { defaultValue: { on: true } }, slots: { default: () => h("iframe", { title: "Page" }) } });

  resized([{ contentRect: { width: 800, height: 852 } }]);
  await nextTick();
  expect(raf.queue).toHaveLength(0);
  resized([{ contentRect: { width: 800, height: 639 } }]);
  resized([{ contentRect: { width: 800, height: 426 } }]);
  await nextTick();
  expect(page(wrapper).attributes("style")).toContain("scale(1)");
  expect(raf.queue).toHaveLength(1);

  raf.tick();
  await nextTick();
  expect(page(wrapper).attributes("style")).toContain("scale(0.5)");
});

it("flushes pending rAF drag updates and persists once on lostpointercapture", async () => {
  stubResizeObserver();
  const raf = stubAnimationFrames();
  const setItem = vi.spyOn(localStorage, "setItem");
  const wrapper = mountTest(DeviceFrame, {
    props: { defaultValue: { on: true }, storageKey: "test:drag-lost" },
    slots: { default: () => h("iframe", { title: "Page" }) },
  });
  await nextTick();
  const handle = wrapper.get('[data-slot="device-frame-handle"][data-edge="x"]').element as HTMLElement;
  handle.setPointerCapture = () => {};
  setItem.mockClear();

  handle.dispatchEvent(new PointerEvent("pointerdown", { clientX: 200, clientY: 100, pointerId: 1, bubbles: true }));
  handle.dispatchEvent(new PointerEvent("pointermove", { clientX: 225, clientY: 100, pointerId: 1, bubbles: true }));
  handle.dispatchEvent(new PointerEvent("pointermove", { clientX: 250, clientY: 100, pointerId: 1, bubbles: true }));
  await nextTick();
  expect(setItem).not.toHaveBeenCalled();

  raf.tick();
  await nextTick();
  expect(page(wrapper).attributes("style")).toContain("width: 493px");
  expect(setItem).not.toHaveBeenCalled();

  handle.dispatchEvent(new PointerEvent("pointermove", { clientX: 275, clientY: 100, pointerId: 1, bubbles: true }));
  handle.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1, bubbles: true }));
  await nextTick();
  expect(page(wrapper).attributes("style")).toContain("width: 543px");
  expect(setItem).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem("test:drag-lost")!)).toMatchObject({ width: 543, height: 852 });
});
