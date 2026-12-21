// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { h, nextTick, ref } from "vue";
import { PagePill } from "../src/index.ts";
import { mountTest, renderSSR } from "./support/dom.ts";

it("keeps the main actions mounted as the contextual tab opens and closes", async () => {
  const design = ref(false);
  const edits = ref(2);
  const render = () => h(PagePill, { label: "Editor" }, {
    default: () => h("button", { "aria-pressed": design.value, onClick: () => { design.value = !design.value; } }, "Design"),
    tab: design.value ? () => h("button", { onClick: () => edits.value-- }, "Undo") : undefined,
  });
  expect(await renderSSR(render)).toContain('data-slot="page-pill"');
  const wrapper = mountTest(render);
  await nextTick();
  const root = wrapper.get('[data-slot="page-pill"]').element.shadowRoot!;
  const button = root.querySelector<HTMLButtonElement>('[slot="actions"] button')!;
  const tab = () => root.querySelector<HTMLButtonElement>('[slot="tab"] button');
  expect(button.closest("[edge]")?.shadowRoot?.querySelector('[role="toolbar"]')?.getAttribute("aria-label")).toBe("Editor");
  expect(tab()).toBeNull();
  button.click();
  await nextTick();
  expect(button.getAttribute("aria-pressed")).toBe("true");
  tab()!.click();
  expect(edits.value).toBe(1);
  button.click();
  await nextTick();
  expect(tab()).toBeNull();
  expect(root.querySelector("button")).toBe(button);
  wrapper.unmount();
  expect(root.querySelector("[edge]")).toBeNull();
});
