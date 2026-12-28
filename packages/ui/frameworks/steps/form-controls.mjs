import assert from "node:assert/strict";
import { placed } from "../popup.mjs";

const sent = (page, form) => page.evaluate(label => [...new FormData(document.querySelector(`form[aria-label="${label}"]`))].map(([name, value]) => `${name}=${value}`), form);
const filled = ["switch=on", "checkbox=yes", "radio=beta", "select=beta", "combobox=beta", "comboboxes=alpha", "comboboxes=beta", "date=2026-11-05", "time=09:30", "number=3", "tags=alpha", "tags=beta"];
const changed = ["radio=alpha", "select=alpha", "combobox=alpha", "comboboxes=beta", "date=2026-12-05", "time=10:30", "number=4", "tags=alpha", "tags=beta", "tags=z"];
const change = (name, selector, keys) => ({
  name,
  run: async (page) => {
    await page.locator(`form[aria-label="value"] ${selector}`).first().focus();
    for (const key of keys) await (typeof key === "string" ? page.keyboard.press(key) : key(page));
  },
});
const reset = (page, cancelled) => page.evaluate((cancelled) => {
  const form = document.querySelector('form[aria-label="value"]');
  if (cancelled) form.addEventListener("reset", event => event.preventDefault(), { once: true });
  form.reset();
}, cancelled);

export default [
  { name: "the form with values sends each value", run: async page => assert.deepEqual(await sent(page, "value"), filled) },
  { name: "the empty form sends no chosen value", run: async page => assert.deepEqual((await sent(page, "empty")).filter(pair => !pair.endsWith("=")), []) },
  { name: "the disabled form sends nothing", run: async page => assert.deepEqual(await sent(page, "disabled"), []) },
  { name: "Tab to the first switch", run: page => page.keyboard.press("Tab") },
  { name: "Space turns it off, and the form drops it", run: async (page) => { await page.keyboard.press("Space"); assert.deepEqual(await sent(page, "value"), filled.slice(1)); } },
  {
    name: "the caller's ref focuses the tags input",
    run: async (page) => {
      await page.getByRole("button", { name: "Focus the tags" }).click();
      assert.deepEqual(await page.evaluate(() => [document.activeElement?.closest("form")?.getAttribute("aria-label"), document.activeElement?.dataset.slot]), ["value", "tags-input-input"]);
    },
  },
  change("Space turns the checkbox off", '[data-slot="checkbox"]', ["Space"]),
  change("an arrow picks the other radio", '[data-slot="radio-group-radio"][aria-checked="true"]', ["ArrowUp"]),
  change("the select takes the first option", '[data-slot="select-trigger"]', ["Enter", page => placed(page, "select-content"), "Home", "Enter"]),
  change("the combobox takes the first match", '[data-slot="combobox-input"]', ["ArrowDown", page => placed(page, "combobox-content"), "Home", "Enter"]),
  change("the other combobox drops the first match", '[data-slot="combobox-input"] >> nth=1', ["ArrowDown", page => placed(page, "combobox-content"), "Home", "Enter", "Escape"]),
  change("an arrow changes the date", '[data-slot="date-input-segment"]', ["ArrowUp"]),
  change("an arrow changes the time", '[data-slot="time-input-segment"]', ["ArrowUp"]),
  change("an arrow changes the number", '[data-slot="number-input-control"]', ["ArrowUp"]),
  change("typing adds a tag", '[data-slot="tags-input-input"]', ["z", "Enter"]),
  { name: "every control sends its new value", run: async page => assert.deepEqual(await sent(page, "value"), changed) },
  { name: "a reset that a listener cancels", run: page => reset(page, true) },
  { name: "the cancelled reset keeps every change", run: async page => assert.deepEqual(await sent(page, "value"), changed) },
  { name: "the form resets", run: page => reset(page, false) },
  { name: "the reset restores the starting values", run: async page => assert.deepEqual(await sent(page, "value"), filled) },
];
