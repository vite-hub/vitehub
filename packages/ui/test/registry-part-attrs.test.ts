// @vitest-environment happy-dom

import { mount } from "@vue/test-utils";
import { h, nextTick, ref } from "vue";
import { expect, it } from "vitest";
import { AttachmentTrigger } from "../registry/attachment/index.ts";
import { BubbleContent } from "../registry/bubble/index.ts";
import { HoldToDelete } from "../registry/hold-to-delete/index.ts";

it("forwards a disabled attribute added after the attachment trigger mounts", async () => {
  const disabled = ref(false);
  const wrapper = mount({
    render: () => h(AttachmentTrigger, disabled.value ? { disabled: true } : null),
  });
  const button = wrapper.get<HTMLButtonElement>("button");
  expect(button.element.disabled).toBe(false);

  disabled.value = true;
  await nextTick();
  expect(button.element.disabled).toBe(true);

  disabled.value = false;
  await nextTick();
  expect(button.element.disabled).toBe(false);
});

it("forwards attributes added after a custom bubble content element mounts", async () => {
  const highlighted = ref(false);
  const wrapper = mount({
    render: () => h(BubbleContent, highlighted.value ? { class: "highlighted" } : null, {
      render: ({ props }: { props: Record<string, unknown> }) => h("a", { ...props, href: "/docs" }, "Docs"),
    }),
  });
  const link = wrapper.get('a[data-slot="bubble-content"]');
  expect(link.classes()).not.toContain("highlighted");

  highlighted.value = true;
  await nextTick();
  expect(link.classes()).toContain("highlighted");
});

it("replaces the hold-to-delete icon without resetting the undo window", async () => {
  const alternate = ref(false);
  const wrapper = mount({
    render: () => h(HoldToDelete, { commit: () => {}, confirm: () => true }, {
      icon: () => alternate.value ? h("svg", { key: "alternate", "data-test": "alternate" }) : h("svg", { key: "initial", "data-test": "initial" }),
    }),
  }, { attrs: { "data-motion": "none" } });
  try {
    const button = wrapper.get("button");
    expect(button.find('[data-test="initial"]').exists()).toBe(true);
    await button.trigger("click");
    expect(button.attributes("data-status")).toBe("undo");
    alternate.value = true;
    await nextTick();
    expect(button.find('[data-test="initial"]').exists()).toBe(false);
    expect(button.find('[data-test="alternate"]').exists()).toBe(true);
    expect(button.attributes("data-status")).toBe("undo");
    await button.trigger("click");
    expect(button.attributes("data-status")).toBe("idle");
  }
  finally {
    wrapper.unmount();
  }
});
