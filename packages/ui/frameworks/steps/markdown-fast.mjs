import { quiet } from "./quiet.mjs"
import { untilQuiet } from "./markdown-quiet.mjs"

const out = "[data-slot=\"example-fast-out\"]"

export const ready = async (page) => {
  await page.waitForSelector("[data-slot=\"example-fast\"]")
  await untilQuiet(page)
}

export default quiet([
  { name: "a chunk every 4 ms keeps rendering", run: async (page) => {
    await page.evaluate((selector) => {
      const target = document.querySelector(selector)
      window.seen = new Set()
      new MutationObserver(() => {
        if (target.querySelector("h1")) window.seen.add(target.textContent.length)
      }).observe(target, { characterData: true, childList: true, subtree: true })
    }, out)
    await page.click("[data-slot=\"example-start\"]")
    await page.waitForSelector("[data-feeding=\"true\"]")
    await page.waitForSelector("[data-feeding=\"false\"]")
    await untilQuiet(page)
    const seen = await page.evaluate(() => window.seen.size)
    if (seen < 4) throw new Error(`only ${seen} rendered states showed between the first chunk and the last`)
    const text = await page.textContent(out)
    if (!text.includes("A last line with bold text.")) throw new Error("the final text never showed")
  } },
  { name: "a parent that renders again with the same props neither parses nor remounts", run: async (page) => {
    await page.waitForSelector("[data-slot=\"example-again-out\"] [data-slot=\"probe\"]")
    await untilQuiet(page, 400)
    const read = () => page.evaluate(() => ({ mounts: window.mounts, parses: window.parses }))
    const before = await read()
    for (let turn = 1; turn <= 10; turn += 1) {
      await page.click("[data-slot=\"example-again\"]")
      await page.waitForSelector(`[data-slot="example-again"]:text-is("Render ${turn}")`)
      await untilQuiet(page, 150)
    }
    const after = await read()
    if (!before.parses || !before.mounts) throw new Error(`the counters did not run: ${JSON.stringify(before)}`)
    if (after.parses !== before.parses) throw new Error(`parsed ${after.parses - before.parses} more times`)
    if (after.mounts !== before.mounts) throw new Error(`mounted the block ${after.mounts - before.mounts} more times`)
  } },
])
