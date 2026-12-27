import { quiet } from "./quiet.mjs"

const button = '[data-slot="hold-to-delete"]:not([data-icon-only])'
const item = '[data-slot="example-hold-to-delete-item"]'
const status = (page, value) => page.waitForSelector(`${button}[data-status="${value}"]`)
const press = async (page) => {
  const box = await page.locator(button).boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
}

export default quiet([
  { name: "a short press does not delete", run: async (page) => { await press(page); await status(page, "holding"); await page.mouse.up(); await status(page, "idle"); await page.waitForSelector(item, { state: "visible" }) } },
  { name: "a full hold hides the item and offers Undo", run: async (page) => { await press(page); await status(page, "undo"); await page.mouse.up(); await page.waitForSelector(item, { state: "hidden" }) } },
  { name: "Undo brings the item back", run: async (page) => { await page.click(button); await status(page, "idle"); await page.waitForSelector(item, { state: "visible" }) } },
  { name: "a short key press does not delete", run: async (page) => { await page.focus(button); await page.keyboard.down("Enter"); await status(page, "holding"); await page.keyboard.up("Enter"); await status(page, "idle") } },
  { name: "a held key deletes", run: async (page) => { await page.keyboard.down(" "); await status(page, "undo"); await page.keyboard.up(" "); await page.waitForSelector(item, { state: "hidden" }) } },
  { name: "the record changes while Undo shows", run: async (page) => { await page.click('button:has-text("Next file")'); await status(page, "undo") } },
  { name: "the delete commits the record it started with", run: async (page) => { await status(page, "idle"); await page.waitForFunction(selector => document.querySelector(selector).textContent.startsWith("Deleted"), item); const text = await page.textContent(item); if (text !== "Deleted draft.md") throw new Error(`the commit ran for "${text}", not for "Deleted draft.md"`) } },
])
