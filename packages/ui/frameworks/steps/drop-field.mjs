import { quiet } from "./quiet.mjs"

const field = '[data-slot="drop-field"]'
const names = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="example-drop-field-files"]').textContent === expected, text)
const label = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="drop-field-label"]').textContent === expected, text)
const drag = async (page, types, files) => {
  const transfer = await page.evaluateHandle((list) => {
    const data = new DataTransfer()
    for (const name of list) data.items.add(new File(["x"], name, { type: "image/png" }))
    return data
  }, files)
  if (!files.length) await transfer.evaluate(data => data.setData("text/plain", "words"))
  for (const type of types) await page.dispatchEvent(field, type, { dataTransfer: transfer })
}

export default quiet([
  { name: "Tab to the field", run: page => page.keyboard.press("Tab") },
  { name: "picked files are listed", run: async (page) => { await page.setInputFiles('[data-slot="drop-field-input"]', [{ name: "one.png", mimeType: "image/png", buffer: Buffer.from("x") }, { name: "two.png", mimeType: "image/png", buffer: Buffer.from("x") }]); await names(page, "one.png, two.png") } },
  { name: "a dragged file asks to release", run: async (page) => { await drag(page, ["dragenter", "dragover"], ["photo.png"]); await label(page, "Release to upload"); await page.waitForSelector(`${field}[data-over]`) } },
  { name: "the dropped file is listed", run: async (page) => { await drag(page, ["drop"], ["photo.png"]); await names(page, "photo.png"); await label(page, "Drop files to upload") } },
  { name: "dragged text is refused", run: async (page) => { await drag(page, ["dragenter", "dragover", "drop"], []); await page.waitForTimeout(200); await names(page, "photo.png"); await page.waitForSelector(`${field}:not([data-over])`) } },
])
