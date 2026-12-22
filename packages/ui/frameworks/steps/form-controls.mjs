import assert from "node:assert/strict";

const sent = (page, form) => page.evaluate(label => [...new FormData(document.querySelector(`form[aria-label="${label}"]`))].map(([name, value]) => `${name}=${value}`), form);
const filled = ["switch=on", "checkbox=yes", "radio=beta", "select=beta", "combobox=beta", "comboboxes=alpha", "comboboxes=beta", "date=2026-11-05", "time=09:30", "number=3", "tags=alpha", "tags=beta"];

export default [
  { name: "the form with values sends each value", run: async page => assert.deepEqual(await sent(page, "value"), filled) },
  { name: "the empty form sends no chosen value", run: async page => assert.deepEqual((await sent(page, "empty")).filter(pair => !pair.endsWith("=")), []) },
  { name: "the disabled form sends nothing", run: async page => assert.deepEqual(await sent(page, "disabled"), []) },
  { name: "Tab to the first switch", run: page => page.keyboard.press("Tab") },
  { name: "Space turns it off, and the form drops it", run: async (page) => { await page.keyboard.press("Space"); assert.deepEqual(await sent(page, "value"), filled.slice(1)); } },
];
