// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";
import { h } from "vue";
import { DocumentHeader, DocumentHeaderRow } from "../src/components/document-header.ts";

it("shows primary metadata, actions, and expands secondary metadata on demand", async () => {
  const wrapper = mount(DocumentHeader, {
    props: { title: "Product" },
    slots: {
      actions: () => h("button", { type: "button" }, "Publish"),
      default: () => h(DocumentHeaderRow, { label: "Status" }, () => "Changed · Saved 5h ago"),
      more: () => h(DocumentHeaderRow, { label: "File" }, () => "content/pages/product.md"),
    },
  });

  expect(wrapper.get("h1").text()).toBe("Product");
  expect(wrapper.get("[data-slot='document-header-actions']").text()).toContain("Publish");
  const toggle = wrapper.get("[data-slot='document-header-toggle']");
  expect(toggle.element.closest('[data-slot="document-header-actions"]')?.textContent).toContain("Publish");
  expect(toggle.attributes("aria-expanded")).toBe("false");
  expect(wrapper.attributes("data-expanded")).toBeUndefined();

  await toggle.trigger("click");
  expect(toggle.attributes("aria-expanded")).toBe("true");
  expect(wrapper.attributes("data-expanded")).toBe("");
  expect(wrapper.text()).toContain("content/pages/product.md");
  wrapper.unmount();
});
