import { quiet } from "./quiet.mjs"

const field = position => `[data-slot="inline-edit"]:nth-of-type(${position}) [data-slot="inline-edit-field"]`
const root = (position, status) => `[data-slot="inline-edit"]:nth-of-type(${position})[data-status="${status}"]`
const value = (page, position, text) => page.waitForFunction(([selector, expected]) => document.querySelector(selector).value === expected, [field(position), text])
const said = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="live-announcer"]')?.textContent === expected, text)
const still = page => page.waitForFunction(() => document.getAnimations().length === 0)

const composed = async (page, position, expected) => {
  const text = await page.inputValue(field(position))
  if (text !== expected) throw new Error(`the field holds "${text}" during composition, not "${expected}"`)
}
const compose = async (page, position, before, parts) => {
  const session = await page.context().newCDPSession(page)
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  await page.focus(field(position))
  await page.keyboard.press("Control+End")
  for (const text of parts) {
    await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await composed(page, position, before + text)
  }
  return session
}

export default quiet([
  { name: "Tab to the title", run: page => page.keyboard.press("Tab") },
  { name: "typing makes it dirty", run: async (page) => { await page.fill(field(1), "Launch plan 2"); await page.waitForSelector('[data-slot="inline-edit"]:nth-of-type(1)[data-dirty]') } },
  { name: "Enter saves", run: async (page) => { await page.keyboard.press("Enter"); await page.waitForSelector(root(1, "saved")); await said(page, "Saved"); await value(page, 1, "Launch plan 2") } },
  { name: "the saved state ends", run: async (page) => { await page.waitForSelector(root(1, "idle")); await said(page, "") } },
  { name: "Escape puts the old text back", run: async (page) => { await page.fill(field(1), "Draft"); await page.keyboard.press("Escape"); await value(page, 1, "Launch plan 2"); await page.waitForSelector('[data-slot="inline-edit"]:nth-of-type(1):not([data-dirty])') } },
  { name: "a long title is invalid", run: async (page) => { await page.fill(field(1), "x".repeat(61)); await page.keyboard.press("Enter"); await page.waitForSelector(root(1, "invalid")); await page.waitForSelector('[data-slot="inline-edit-error"]'); await still(page) } },
  { name: "a refused save shows the error and Retry", run: async (page) => { await page.fill(field(1), "This will fail"); await page.keyboard.press("Enter"); await page.waitForSelector(root(1, "error")); await page.waitForSelector('[data-slot="inline-edit-retry"]'); await still(page) } },
  { name: "Retry saves the fixed text", run: async (page) => { await page.fill(field(1), "This will work"); await page.focus('[data-slot="inline-edit-field"][aria-label="Owner"]'); await page.waitForSelector(root(1, "saved")); await value(page, 1, "This will work"); await page.waitForSelector(root(1, "idle")); await said(page, "") } },
  { name: "the summary saves itself", run: async (page) => { await page.fill(field(2), "A short summary"); await page.waitForSelector(root(2, "saved")); await page.waitForSelector(root(2, "idle")); await said(page, "") } },
  { name: "an input method composes the title in several steps", run: async (page) => { const session = await compose(page, 1, "This will work", ["に", "にほ", "にほん"]); await session.send("Input.insertText", { text: "日本" }); await value(page, 1, "This will work日本"); await page.waitForSelector('[data-slot="inline-edit"]:nth-of-type(1)[data-dirty]') } },
  { name: "Enter saves the composed title", run: async (page) => { await page.keyboard.press("Enter"); await page.waitForSelector(root(1, "saved")); await value(page, 1, "This will work日本"); await page.waitForSelector(root(1, "idle")); await said(page, "") } },
  { name: "the summary does not save during composition", run: async (page) => { const session = await compose(page, 2, "A short summary", ["に", "にほ", "にほん"]); await page.waitForTimeout(1500); await composed(page, 2, "A short summaryにほん"); await page.waitForSelector(root(2, "idle")); await session.send("Input.insertText", { text: "日本" }); await value(page, 2, "A short summary日本"); await page.waitForSelector(root(2, "saved")); await page.waitForSelector(root(2, "idle")); await said(page, "") } },
  { name: "a parent that keeps its value", run: async (page) => { await page.fill(field(3), "Mine now"); await page.keyboard.press("Enter"); await page.waitForSelector(root(3, "saved")); await page.waitForSelector(root(3, "idle")); await said(page, "") } },
])
