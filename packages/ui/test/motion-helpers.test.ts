// @vitest-environment happy-dom
import { renderToString } from "@vue/server-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createSSRApp, h, nextTick, ref } from "vue";
import { MorphText, type MotionRenderProps, RollNumber } from "../src/components/motion.ts";
import { morphText, rollNumber, ring } from "../src/motion.ts";
import { diffDigits } from "../src/motion/helpers/number.ts";
import { diffText } from "../src/motion/helpers/text.ts";
import { cubicBezier } from "../src/motion/helpers/tween.ts";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("diffText", () => {
  it("keeps the shared start, lets the other old letters go, and types the new ones", () => {
    expect(diffText("Publish", "Publishing")).toEqual({ kept: "Publish", gone: "", typed: "ing" });
    expect(diffText("Publishing", "Published")).toEqual({ kept: "Publish", gone: "ing", typed: "ed" });
    expect(diffText("Published", "Publish")).toEqual({ kept: "Publish", gone: "ed", typed: "" });
    expect(diffText("Copy page", "Copied")).toEqual({ kept: "Cop", gone: "y page", typed: "ied" });
    expect(diffText("Copy", "Copy")).toEqual({ kept: "Copy", gone: "", typed: "" });
    expect(diffText("", "Save")).toEqual({ kept: "", gone: "", typed: "Save" });
  });

  it("counts letters, not UTF-16 units", () => {
    expect(diffText("Done 👍", "Done 👎")).toEqual({ kept: "Done ", gone: "👍", typed: "👎" });
  });

  it("keeps a Thai consonant and its marks together", () => {
    expect(diffText("ส่วน", "สวน")).toEqual({ kept: "", gone: "ส่วน", typed: "สวน" });
    expect(diffText("ความเป็นส่วนตัว", "ความเป็นส่วนตัวของคุณ")).toEqual({ kept: "ความเป็นส่วนตัว", gone: "", typed: "ของคุณ" });
    expect(diffText("ข้อมูล", "ข้าม")).toEqual({ kept: "ข้", gone: "อมูล", typed: "าม" });
  });

  it("keeps an emoji joined with ZWJ together", () => {
    expect(diffText("Team 👨‍👩‍👧", "Team 👨")).toEqual({ kept: "Team ", gone: "👨‍👩‍👧", typed: "👨" });
    expect(diffText("🏳️‍🌈 on", "🏳️ on")).toEqual({ kept: "", gone: "🏳️‍🌈 on", typed: "🏳️ on" });
  });
});

describe("diffDigits", () => {
  it("lists only the columns that change, counted from the units", () => {
    expect(diffDigits("12", "13")).toEqual([{ index: 0, from: "2", to: "3" }]);
    expect(diffDigits("1,204", "1,214")).toEqual([{ index: 1, from: "0", to: "1" }]);
    expect(diffDigits("128", "128")).toEqual([]);
  });

  it("adds a column on the left when the number gets longer, and removes it when it gets shorter", () => {
    expect(diffDigits("99", "100")).toEqual([
      { index: 0, from: "9", to: "0" },
      { index: 1, from: "9", to: "0" },
      { index: 2, from: "", to: "1" },
    ]);
    expect(diffDigits("100", "99")).toEqual([
      { index: 0, from: "0", to: "9" },
      { index: 1, from: "0", to: "9" },
      { index: 2, from: "1", to: "" },
    ]);
  });
});

describe("cubicBezier", () => {
  it("follows the CSS curve, including an overshoot", () => {
    const ease = cubicBezier(0.42, 0, 1, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeCloseTo(0.3153, 3);
    const overshoot = cubicBezier(0.3, 1.5, 0.5, 1);
    expect(Math.max(...Array.from({ length: 50 }, (_, index) => overshoot(index / 50)))).toBeGreaterThan(1);
  });
});

describe("the helpers with no motion", () => {
  it("keeps the current text and count when the #render slot replaces the root tag", async () => {
    const tag = ref("span");
    const value = ref(2);
    const render = ({ props, children }: MotionRenderProps) => h(tag.value, props, [children]);
    const wrapper = mount(() => h("div", { "data-motion": "none" }, [
      h(MorphText, { text: value.value === 2 ? "Save" : "Saved" }, { render }),
      h(RollNumber, { value: value.value }, { render }),
    ]), { attachTo: document.body });
    value.value = 3;
    await nextTick();
    expect(wrapper.text()).toBe("Saved3");
    tag.value = "strong";
    await nextTick();
    expect(wrapper.findAll("strong").map(node => node.text())).toEqual(["Saved", "3"]);
    wrapper.unmount();
  });

  it("set the change at once on an element that is not on the page", () => {
    const label = document.createElement("span");
    label.textContent = "Copy";
    morphText(label, "Copied");
    expect(label.textContent).toBe("Copied");
    const count = document.createElement("span");
    rollNumber(count, 12);
    rollNumber(count, 13);
    expect(count.textContent).toBe("13");
  });

  it("set the change at once inside data-motion=\"none\", and do not ring", () => {
    document.body.innerHTML = `<div data-motion="none"><button><span id="label">Publish</span></button><span id="count">9</span></div>`;
    const label = document.querySelector<HTMLElement>("#label")!;
    morphText(label, "Publishing");
    expect(label.textContent).toBe("Publishing");
    expect(label.childNodes).toHaveLength(1);
    const count = document.querySelector<HTMLElement>("#count")!;
    rollNumber(count, 10, value => value.toLocaleString("en"));
    expect(count.textContent).toBe("10");
    const button = document.querySelector("button")!;
    ring(button);
    expect(button.style.boxShadow).toBe("");
  });
});

describe("RollNumber lazy motion loading", () => {
  it("does not load the number helper on SSR, initial mount, or updates under data-motion=\"none\"", async () => {
    vi.resetModules();
    const loaded = vi.fn();
    vi.doMock("../src/motion/helpers/number.ts", () => {
      loaded();
      throw new Error("RollNumber must not load the number helper before an animated value change");
    });
    try {
      const { default: FreshRollNumber } = await import("../registry/motion/RollNumber.vue");
      const html = await renderToString(createSSRApp({ render: () => h(FreshRollNumber, { value: 41 }) }));
      expect(html).toContain(">41</span>");
      expect(loaded).not.toHaveBeenCalled();

      const value = ref(41);
      const wrapper = mount(() => h("div", { "data-motion": "none" }, [
        h(FreshRollNumber, { value: value.value }),
      ]), { attachTo: document.body });
      await nextTick();
      expect(wrapper.text()).toBe("41");
      expect(loaded).not.toHaveBeenCalled();

      value.value = 42;
      await nextTick();
      expect(wrapper.text()).toBe("42");
      expect(loaded).not.toHaveBeenCalled();
      wrapper.unmount();
    }
    finally {
      vi.doUnmock("../src/motion/helpers/number.ts");
      vi.resetModules();
    }
  });

  it("loads the number helper on value change, coalesces rapid updates, and ignores resolution after unmount", async () => {
    vi.resetModules();
    const deferred = Promise.withResolvers<{ rollNumber: typeof rollNumber }>();
    const motionCalls: Array<{ text: string; value: number }> = [];
    const mockRollNumber = vi.fn((element: HTMLElement, value: number, format: (value: number) => string = String) => {
      const next = format(value);
      motionCalls.push({ text: next, value });
      element.textContent = next;
    });
    vi.doMock("../src/motion/helpers/number.ts", () => deferred.promise);
    try {
      const { default: FreshRollNumber } = await import("../registry/motion/RollNumber.vue");
      const value = ref(10);
      const wrapper = mount(() => h(FreshRollNumber, { value: value.value }), { attachTo: document.body });
      const unmountingValue = ref(1);
      const unmounting = mount(() => h(FreshRollNumber, { value: unmountingValue.value }), { attachTo: document.body });
      await nextTick();
      expect(wrapper.text()).toBe("10");

      value.value = 11;
      await nextTick();
      value.value = 12;
      await nextTick();
      expect(wrapper.text()).toBe("10");

      unmountingValue.value = 2;
      await nextTick();
      unmounting.unmount();

      deferred.resolve({ rollNumber: mockRollNumber });
      await vi.waitFor(() => expect(wrapper.text()).toBe("12"));
      expect(motionCalls).toEqual([
        { text: "10", value: 10 },
        { text: "12", value: 12 },
      ]);

      value.value = 13;
      await nextTick();
      expect(wrapper.text()).toBe("13");
      expect(motionCalls.at(-1)).toEqual({ text: "13", value: 13 });
      wrapper.unmount();
    }
    finally {
      vi.doUnmock("../src/motion/helpers/number.ts");
      vi.resetModules();
    }
  });

  it("falls back to plain text without an unhandled rejection if the motion chunk fails to load", async () => {
    vi.resetModules();
    let attempt = 0;
    const motionCalls: Array<{ text: string; value: number }> = [];
    const mockRollNumber = vi.fn((element: HTMLElement, value: number, format: (value: number) => string = String) => {
      const next = format(value);
      motionCalls.push({ text: next, value });
      element.textContent = next;
    });
    vi.doMock("../src/motion/helpers/number.ts", () => {
      attempt++;
      if (attempt === 1) return Promise.reject(new Error("chunk failed"));
      return { rollNumber: mockRollNumber };
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const { default: FreshRollNumber } = await import("../registry/motion/RollNumber.vue");
      const value = ref(10);
      const wrapper = mount(() => h(FreshRollNumber, { value: value.value }), { attachTo: document.body });
      const unmountingValue = ref(1);
      const unmounting = mount(() => h(FreshRollNumber, { value: unmountingValue.value }), { attachTo: document.body });
      await nextTick();
      expect(wrapper.text()).toBe("10");

      value.value = 11;
      unmountingValue.value = 2;
      await nextTick();
      unmounting.unmount();

      await vi.waitFor(() => expect(wrapper.text()).toBe("11"));
      expect(unhandled).toEqual([]);
      expect(motionCalls).toEqual([]);

      value.value = 12;
      await nextTick();
      await vi.waitFor(() => expect(wrapper.text()).toBe("12"));
      expect(motionCalls).toEqual([
        { text: "11", value: 11 },
        { text: "12", value: 12 },
      ]);
      expect(unhandled).toEqual([]);
      wrapper.unmount();
    }
    finally {
      process.off("unhandledRejection", onUnhandled);
      vi.doUnmock("../src/motion/helpers/number.ts");
      vi.resetModules();
    }
  });
});
