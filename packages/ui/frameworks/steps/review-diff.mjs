import { rendered } from "./pierre.mjs"

export const ready = rendered("patch-diff")

const diff = page => page.locator("[data-slot=\"patch-diff\"]").first()

async function pick(page, line, modifiers = []) {
  await diff(page).locator("[data-line]").nth(line).hover()
  await diff(page).locator("[data-utility-button]").first().click({ modifiers })
  await page.mouse.move(0, 0)
}

export default [
  { name: "select a line", run: async (page) => {
    await pick(page, 1)
    await page.waitForFunction(() => document.querySelector("[data-slot=\"patch-diff\"]").shadowRoot.querySelector("[data-selected-line]"), undefined, { timeout: 5000 })
  } },
  { name: "Shift+click another line", run: page => pick(page, 3, ["Shift"]) },
  { name: "collapse the file", run: page => page.locator("[data-slot=\"review-diff-file-header\"]").first().click() },
  { name: "open the file", run: async (page) => {
    await page.keyboard.press("Enter")
    await ready(page)
    await page.waitForFunction(() => document.querySelector("[data-slot=\"patch-diff\"]").shadowRoot.querySelector("[data-selected-line]"), undefined, { timeout: 5000 })
  } },
]
