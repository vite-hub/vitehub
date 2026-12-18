// @vitest-environment happy-dom
import { renderToString } from "@vue/server-renderer";
import { mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { createSSRApp, defineComponent, h, nextTick, ref } from "vue";
import {
  PrimitiveRailLayout,
  PrimitiveRailSidebar,
  usePrimitiveRailExpansion,
  usePrimitiveRailLayout,
  type PrimitiveRailLayoutContext,
} from "../src/primitive-rail.ts";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the sidebar of a page in the layout and tells the rail about it", async () => {
  const page = ref(true);
  let layout: PrimitiveRailLayoutContext | undefined;
  const Rail = defineComponent(() => {
    layout = usePrimitiveRailLayout();
    return () => h("nav", "Rail");
  });
  const wrapper = mount(() => h(PrimitiveRailLayout, null, {
    rail: () => h(Rail),
    default: () => page.value ? [h(PrimitiveRailSidebar, null, () => h("ul", "Tables")), h("main", "Rows")] : h("main", "Overview"),
  }), { attachTo: document.body });
  await nextTick();
  await nextTick();

  expect(layout?.sidebar.value).toBe(true);
  expect(wrapper.get(".vh-rail-layout__sidebar").text()).toBe("Tables");
  expect(wrapper.get(".vh-rail-layout__content").text()).toBe("Rows");

  page.value = false;
  await nextTick();
  expect(layout?.sidebar.value).toBe(false);
  expect(wrapper.find(".vh-rail-layout__sidebar").exists()).toBe(false);
});

it("follows a sidebar slot that comes and goes", async () => {
  const section = ref(false);
  let layout: PrimitiveRailLayoutContext | undefined;
  const Rail = defineComponent(() => {
    layout = usePrimitiveRailLayout();
    return () => h("nav", "Rail");
  });
  const wrapper = mount(() => h(PrimitiveRailLayout, null, {
    rail: () => h(Rail),
    ...(section.value ? { sidebar: () => h("ul", "Tables") } : {}),
    default: () => h("main", "Rows"),
  }), { attachTo: document.body });
  expect(layout?.sidebar.value).toBe(false);

  section.value = true;
  await nextTick();
  expect(layout?.sidebar.value).toBe(true);
  expect(wrapper.get(".vh-rail-layout__sidebar").text()).toBe("Tables");

  section.value = false;
  await nextTick();
  expect(layout?.sidebar.value).toBe(false);
  expect(wrapper.find(".vh-rail-layout__sidebar").exists()).toBe(false);
});

it("keeps the sidebar of a page in place outside a layout and in the server render", async () => {
  const wrapper = mount(() => h("section", [h(PrimitiveRailSidebar, null, () => h("ul", "Tables"))]), { attachTo: document.body });
  expect(wrapper.get("section [data-slot='primitive-rail-sidebar']").text()).toBe("Tables");

  const html = await renderToString(createSSRApp({
    render: () => h(PrimitiveRailLayout, null, { default: () => [h(PrimitiveRailSidebar, null, () => h("ul", "Tables")), h("main", "Rows")] }),
  }));
  expect(html).toContain("<ul>Tables</ul>");
  expect(html).toContain("<main>Rows</main>");
});

it("opens the sidebar of a drawer layout beside the rail and gives the page back on Escape", async () => {
  const open = ref(false);
  const wrapper = mount(() => h(PrimitiveRailLayout, { drawer: true, open: open.value, "onUpdate:open": (value: boolean) => { open.value = value; } }, {
    sidebar: () => [h("a", { href: "/user" }, "user"), h("a", { href: "/session", "aria-current": "page" }, "session")],
    default: () => h("button", { type: "button", id: "opener" }, "Tables"),
  }), { attachTo: document.body });
  const layout = wrapper.get(".vh-rail-layout");
  const content = wrapper.get(".vh-rail-layout__content");
  expect(layout.attributes("data-open")).toBeUndefined();
  expect(content.attributes("inert")).toBeUndefined();

  const opener = wrapper.get("#opener").element as HTMLElement;
  opener.focus();
  open.value = true;
  await nextTick();
  await nextTick();
  expect(layout.attributes("data-open")).toBe("");
  expect(content.attributes("inert")).toBeDefined();
  expect(document.activeElement?.textContent).toBe("session");

  const inPopup = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.addEventListener("keydown", event => event.preventDefault(), { once: true });
  document.body.dispatchEvent(inPopup);
  expect(open.value).toBe(true);

  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await nextTick();
  await nextTick();
  expect(open.value).toBe(false);
  expect(document.activeElement).toBe(opener);

  open.value = true;
  await nextTick();
  await wrapper.get("button[aria-label='Close']").trigger("click");
  expect(open.value).toBe(false);
});

it("expands a rail after the pointer rests on it and closes it when a page is chosen", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const disabled = ref(false);
  const Rail = defineComponent(() => {
    const rail = usePrimitiveRailExpansion({ item: ".item", disabled: () => disabled.value });
    return () => h("nav", { ...rail.events, "data-open": rail.expanded.value ? "" : undefined }, h("a", { class: "item", href: "#files" }, "Files"));
  });
  const wrapper = mount(Rail, { attachTo: document.body });
  const nav = wrapper.get("nav");
  const enter = async () => {
    await nav.trigger("pointerenter", { pointerType: "mouse" });
    vi.advanceTimersByTime(250);
    await nextTick();
  };

  await nav.trigger("pointerenter", { pointerType: "mouse" });
  expect(nav.attributes("data-open")).toBeUndefined();
  vi.advanceTimersByTime(250);
  await nextTick();
  expect(nav.attributes("data-open")).toBe("");

  await wrapper.get(".item").trigger("click");
  expect(nav.attributes("data-open")).toBeUndefined();
  await nav.trigger("pointerleave", { pointerType: "mouse" });
  await enter();
  expect(nav.attributes("data-open")).toBe("");

  disabled.value = true;
  await nextTick();
  expect(nav.attributes("data-open")).toBeUndefined();
});
