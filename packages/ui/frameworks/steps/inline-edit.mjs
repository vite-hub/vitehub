import { quiet } from "./quiet.mjs"

const field = position => `[data-slot="inline-edit"]:nth-of-type(${position}) [data-slot="inline-edit-field"]`
const root = (position, status) => `[data-slot="inline-edit"]:nth-of-type(${position})[data-status="${status}"]`
const value = (page, position, text) => page.waitForFunction(([selector, expected]) => document.querySelector(selector).value === expected, [field(position), text])
const said = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="live-announcer"]')?.textContent === expected, text)
const still = page => page.waitForFunction(() => document.getAnimations().length === 0)

export default quiet([
  { name: "Tab to the title", run: page => page.keyboard.press("Tab") },
  { name: "typing makes it dirty", run: async (page) => { await page.fill(field(1), "Launch plan 2"); await page.waitForSelector('[data-slot="inline-edit"]:nth-of-type(1)[data-dirty]') } },
  { name: "Enter saves", run: async (page) => { await page.keyboard.press("Enter"); await page.waitForSelector(root(1, "saved")); await said(page, "Saved"); await value(page, 1, "Launch plan 2") } },
  { name: "the saved state ends", run: async (page) => { await page.waitForSelector(root(1, "idle")); await said(page, "") } },
  { name: "Escape puts the old text back", run: async (page) => { await page.fill(field(1), "Draft"); await page.keyboard.press("Escape"); await value(page, 1, "Launch plan 2"); await page.waitForSelector('[data-slot="inline-edit"]:nth-of-type(1):not([data-dirty])') } },
  { name: "a long title is invalid", run: async (page) => { await page.fill(field(1), "x".repeat(61)); await page.keyboard.press("Enter"); await page.waitForSelector(root(1, "invalid")); await page.waitForSelector('[data-slot="inline-edit-error"]'); await still(page) } },
  { name: "a refused save shows the error and Retry", run: async (page) => { await page.fill(field(1), "This will fail"); await page.keyboard.press("Enter"); await page.waitForSelector(root(1, "error")); await page.waitForSelector('[data-slot="inline-edit-retry"]'); await still(page) } },
  { name: "Retry saves the fixed text", run: async (page) => { await page.fill(field(1), "This will work"); await page.focus('[data-slot="inline-edit-field"][aria-label="Owner"]'); await page.waitForSelector(root(1, "saved")); await value(page, 1, "This will work"); await page.waitForSelector(root(1, "idle")); await said(page, "") } },
  { name: "composition keeps each update until the summary can save", run: async (page) => {
    const summary = page.locator(field(2))
    await summary.focus()
    await summary.dispatchEvent("compositionstart")
    for (const text of ["に", "日本"]) {
      await summary.evaluate((element, next) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set
        setter.call(element, next)
        element.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, data: next }))
      }, text)
      if (await summary.inputValue() !== text) throw new Error("Composition text was lost")
      if (await page.locator(root(2, "idle") + ":not([data-dirty])").count() !== 1) throw new Error("Composition changed the draft early")
    }
    await summary.dispatchEvent("compositionend", { data: "日本" })
    await page.waitForSelector(root(2, "saved"))
    await value(page, 2, "日本")
    await page.waitForSelector(root(2, "idle"))
    await said(page, "")
  } },
  { name: "the summary saves itself", run: async (page) => { await page.fill(field(2), "A short summary"); await page.waitForSelector(root(2, "saved")); await page.waitForSelector(root(2, "idle")); await said(page, "") } },
  { name: "a parent that keeps its value", run: async (page) => { await page.fill(field(3), "Mine now"); await page.keyboard.press("Enter"); await page.waitForSelector(root(3, "saved")); await page.waitForSelector(root(3, "idle")); await said(page, "") } },
])
