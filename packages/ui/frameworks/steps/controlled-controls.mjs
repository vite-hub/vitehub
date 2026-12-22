import assert from "node:assert/strict";
import { placed } from "../popup.mjs";

const sent = (page, form) => page.evaluate(label => [...new FormData(document.querySelector(`form[aria-label="${label}"]`))].map(([name, value]) => `${name}=${value}`), form);
const kept = ["switch=on", "checkbox=yes", "radio=beta", "select=beta", "combobox=beta", "date=2026-11-05", "time=09:30", "number=3", "tags=alpha", "tags=beta"];
const refused = (name, selector, keys) => ({
  name,
  run: async (page) => {
    await page.locator(`form[aria-label="refused"] ${selector}`).first().focus();
    for (const key of keys) await (typeof key === "string" ? page.keyboard.press(key) : key(page));
    assert.deepEqual(await sent(page, "refused"), kept);
  },
});

export default [
  refused("Space on the switch changes nothing", '[data-slot="switch"]', ["Space"]),
  refused("Space on the checkbox changes nothing", '[data-slot="checkbox"]', ["Space"]),
  refused("an arrow on the radio group changes nothing", '[data-slot="radio-group-radio"][aria-checked="true"]', ["ArrowUp"]),
  refused("choosing another option changes nothing", '[data-slot="select-trigger"]', ["Enter", page => placed(page, "select-content"), "Home", "Enter"]),
  refused("choosing another match changes nothing", '[data-slot="combobox-input"]', ["ArrowDown", page => placed(page, "combobox-content"), "Home", "Enter"]),
  refused("an arrow on the date changes nothing", '[data-slot="date-input-segment"]', ["ArrowUp"]),
  refused("an arrow on the time changes nothing", '[data-slot="time-input-segment"]', ["ArrowUp"]),
  refused("an arrow on the number changes nothing", '[data-slot="number-input-control"]', ["ArrowUp"]),
  refused("adding and removing a tag changes nothing", '[data-slot="tags-input-input"]', ["z", "Enter", "Backspace", "Backspace"]),
  refused("choosing another day changes nothing", '[data-slot="calendar-day"][tabindex="0"]', ["ArrowRight", "Enter"]),
  {
    name: "the parent sets every value to null",
    run: async (page) => {
      assert.deepEqual(await sent(page, "cleared"), ["radio=beta", "select=beta", "combobox=beta", "date=2026-11-05", "time=09:30", "number=3"]);
      await page.getByRole("button", { name: "Clear" }).click();
      await page.waitForFunction(() => !document.querySelector('form[aria-label="cleared"] [aria-selected="true"]'));
      assert.deepEqual((await sent(page, "cleared")).filter(pair => !pair.endsWith("=")), []);
    },
  },
];
