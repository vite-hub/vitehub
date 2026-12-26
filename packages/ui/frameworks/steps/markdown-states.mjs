import { quiet } from "./quiet.mjs"
import { untilQuiet } from "./markdown-quiet.mjs"

const document = "[data-slot=\"example-document\"]"
const still = "[data-slot=\"example-still\"]"
const copy = root => `${root} [data-slot="copy-button"]`
const written = () => window.written

export const served = ["data-comark-typeset"]

export const ready = async (page) => {
  await page.waitForSelector(`${document} [data-slot="markdown-image-unavailable"]`)
  await page.waitForSelector(`${document} [data-slot="code-block"]`)
  await page.waitForSelector("[data-slot=\"example-caller\"] [data-slot=\"caller-pre\"]")
  await untilQuiet(page)
  const shared = await page.evaluate(() => {
    const styles = [...window.document.querySelectorAll("style[data-comark-typeset]")]
    return styles.length >= 2 && styles.filter(style => style.textContent).length <= 1 && window.document.adoptedStyleSheets.length === 1
  })
  if (!shared) throw new Error("Markdown documents did not share their styles")
}

export default quiet([
  { name: "copy leaves out the removed lines", run: async (page) => {
    await page.context().grantPermissions(["clipboard-write"])
    await (await page.context().newCDPSession(page)).send("Emulation.setFocusEmulationEnabled", { enabled: true })
    await page.evaluate(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard)
      navigator.clipboard.writeText = async (text) => {
        await write(text)
        window.written = text
      }
    })
    await page.locator(copy(document)).first().click()
    await page.waitForSelector(`${copy(document)}[data-copied]`)
    const text = await page.evaluate(written)
    if (text !== "new\nafter\nsame") throw new Error(`the clipboard got ${JSON.stringify(text)}`)
    await page.waitForSelector(`${copy(document)}:not([data-copied])`)
    await untilQuiet(page, 400)
  } },
  { name: "the image preview opens", run: async (page) => {
    await page.click(`${document} [data-markdown-image][data-slot="dialog-trigger"], ${document} button[data-markdown-image]`)
    await page.waitForSelector("[data-slot=\"markdown-image-full\"]")
    await untilQuiet(page, 400)
  } },
  { name: "Escape closes the preview and focus goes back", run: async (page) => {
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-slot=\"markdown-image-full\"]", { state: "detached" })
    await untilQuiet(page, 400)
    const back = await page.evaluate(() => document.activeElement?.hasAttribute("data-markdown-image") ?? false)
    if (!back) throw new Error("focus did not return to the image trigger")
  } },
  { name: "a broken image says so", run: async (page) => {
    await page.click("[data-slot=\"example-missing-button\"]")
    await page.waitForSelector("[data-slot=\"example-missing\"] button[data-markdown-image] [data-slot=\"markdown-image-unavailable\"]:text-is(\"Image unavailable\")")
  } },
  { name: "an unsafe address shows the label, not an image", run: async (page) => {
    if (await page.locator(`${document} img[src^="javascript"]`).count()) throw new Error("an unsafe address became an image")
    if (!(await page.locator(`${document} span[data-slot="markdown-image-unavailable"]:text-is("Unsafe address")`).count())) throw new Error("the label is missing")
  } },
  { name: "a caller pre replaces the block", run: async (page) => {
    if (await page.locator("[data-slot=\"example-caller\"] [data-slot=\"code-block\"]").count()) throw new Error("the built-in block is still there")
    await page.waitForSelector("[data-slot=\"example-caller\"] [data-slot=\"caller-pre\"] figcaption:text-is(\"ts\")")
  } },
  { name: "motion off: a copy inside data-motion none draws no animation frames", run: async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" })
    for (const root of [document, still]) await page.waitForSelector(`${copy(root)}:not([data-copied])`)
    const styleWrites = root => page.evaluate(selector => new Promise((resolve) => {
      const host = document.querySelector(selector)
      let writes = 0
      const observer = new MutationObserver((list) => {
        writes += list.length
      })
      observer.observe(host, { attributeFilter: ["style"], attributes: true, subtree: true })
      host.querySelector("[data-slot=\"copy-button\"]").click()
      setTimeout(() => {
        observer.disconnect()
        resolve(writes)
      }, 600)
    }), root)
    const inside = await styleWrites(still)
    const outside = await styleWrites(document)
    await page.emulateMedia({ reducedMotion: "reduce" })
    for (const root of [document, still]) await page.waitForSelector(`${copy(root)}:not([data-copied])`)
    await untilQuiet(page, 400)
    if (inside !== 0) throw new Error(`${inside} style writes inside data-motion none`)
    if (outside === 0) throw new Error("the check cannot tell motion on from motion off")
  } },
  { name: "the html plugin is refused with UI_R0002", run: async (page) => {
    await page.click("[data-slot=\"example-html-button\"]")
    await page.waitForSelector("[data-slot=\"example-error\"]")
    const message = await page.textContent("[data-slot=\"example-error\"]")
    if (!message.includes("UI_R0002")) throw new Error(`the error was ${JSON.stringify(message)}`)
  } },
])
