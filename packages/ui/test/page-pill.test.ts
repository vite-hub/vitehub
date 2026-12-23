// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { h, ref } from "vue";
import { PagePill } from "../src/index.ts";
import { mountTest, renderSSR } from "./support/dom.ts";

it("keeps the main actions mounted as the contextual tab opens and closes", async () => {
  const design = ref(false);
  const edits = ref(2);
  const render = () => h(PagePill, { label: "Editor" }, {
    default: () => h("button", { "aria-pressed": design.value, onClick: () => { design.value = !design.value; } }, "Design"),
    tab: design.value ? () => h("button", { "aria-label": "Undo", onClick: () => edits.value-- }, h("svg")) : undefined,
  });
  expect(await renderSSR(render)).toContain("Design");
  const wrapper = mountTest(render);
  const bar = wrapper.get('[data-slot="page-pill"]');
  const button = bar.get("button");
  const tab = () => bar.find('[data-slot="page-pill-tab"]');
  expect(bar.attributes("aria-label")).toBe("Editor");
  expect(tab().exists()).toBe(false);
  await button.trigger("click");
  expect(button.attributes("aria-pressed")).toBe("true");
  await tab().get('[aria-label="Undo"]').trigger("click");
  expect(edits.value).toBe(1);
  await button.trigger("click");
  expect(tab().exists()).toBe(false);
  expect(bar.get("button").element).toBe(button.element);
});
