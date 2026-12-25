import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const part = name => `[data-slot="example-${name}"]`
const prose = name => `${part(name)} [data-slot="markdown-editor"] .ProseMirror`
const output = (page, name) => page.textContent(`${part(name)} output`).then(value => JSON.parse(value))
const text = (page, name) => page.textContent(prose(name)).then(value => value.trim())
const until = (page, check, argument) => page.waitForFunction(check, argument, { timeout: 10_000 })
const typeAtEnd = async (page, name, content) => {
  await page.click(`${prose(name)} p:last-of-type, ${prose(name)} h1:last-child`)
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(content)
}
const paste = (page, name) => page.evaluate(async (selector) => {
  const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), char => char.charCodeAt(0))
  const transfer = new DataTransfer()
  transfer.items.add(new File([bytes], "pixel.png", { type: "image/png" }))
  document.querySelector(selector).dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }))
}, prose(name))
const keys = page => page.evaluate(() => window.givenEditor.state.plugins.map(plugin => plugin.spec.key?.key ?? "").filter(Boolean))

export const ready = page => page.waitForFunction(() => document.querySelectorAll('[data-slot="markdown-editor"] .ProseMirror').length === 6, undefined, { timeout: 60_000 })

export default quiet([
  {
    name: "typing in the editor reaches the parent",
    run: async (page) => {
      assert.equal(await text(page, "own"), "HelloWorld")
      await typeAtEnd(page, "own", "!")
      await until(page, () => document.querySelector('[data-slot="example-own-value"]').textContent.includes("World!"))
      assert.equal(await output(page, "own"), "# Hello\n\nWorld!\n")
    },
  },
  {
    name: "a new value from the parent reaches the editor",
    run: async (page) => {
      await page.click(`${part("own")} [data-slot="example-set"]`)
      await until(page, () => document.querySelector('[data-slot="example-own"] .ProseMirror').textContent.trim() === "From parent")
      assert.equal(await page.locator(`${prose("own")} h1`).count(), 1)
      assert.equal(await output(page, "own"), "# From parent\n")
    },
  },
  {
    name: "selecting text shows the toolbar, and Bold is applied and shown pressed",
    run: async (page) => {
      assert.equal(await page.locator(`${part("own")} [data-slot="toolbar"]`).count(), 0)
      await page.click(`${prose("own")} h1`)
      await page.keyboard.press("ControlOrMeta+A")
      await page.waitForSelector(`${part("own")} [data-slot="toolbar"]`)
      const bold = `${part("own")} [aria-label="Bold"]`
      assert.equal(await page.getAttribute(bold, "aria-pressed"), "false")
      await page.click(bold)
      await until(page, () => document.querySelector('[data-slot="example-own"] .ProseMirror strong'))
      await until(page, () => document.querySelector('[data-slot="example-own"] [aria-label="Bold"]').getAttribute("aria-pressed") === "true")
      assert.equal(await output(page, "own"), "# **From parent**\n")
    },
  },
  {
    name: "the slash opens the menu, typing filters it, the arrows and Enter pick, Escape closes",
    run: async (page) => {
      const menu = "[role=listbox]"
      const items = `${menu} [role=option]`
      const shown = () => [...document.querySelectorAll("[role=listbox]")].some(element => element.checkVisibility())
      await page.click(`${prose("own")} h1`)
      await page.keyboard.press("ControlOrMeta+End")
      await until(page, () => { const { empty, $head } = document.querySelector('[data-slot="example-own"] .ProseMirror').editor.state.selection; return empty && $head.parentOffset === $head.parent.content.size })
      await page.keyboard.press("Enter")
      await page.keyboard.type("/")
      await until(page, shown)
      await until(page, () => document.querySelectorAll("[role=listbox] [role=option]").length === 9)
      await page.keyboard.type("head")
      await until(page, () => document.querySelectorAll("[role=listbox] [role=option]").length === 3)
      assert.deepEqual(await page.locator(`${items} [data-slot="editor-suggestion-label"]`).allTextContents(), ["Heading 1", "Heading 2", "Heading 3"])
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("Enter")
      await until(page, () => ![...document.querySelectorAll("[role=listbox]")].some(element => element.checkVisibility()))
      await until(page, () => document.querySelectorAll('[data-slot="example-own"] .ProseMirror h2, [data-slot="example-own"] .ProseMirror h3').length === 1)
      await page.keyboard.type("/")
      await until(page, shown)
      await page.keyboard.press("Escape")
      await until(page, () => ![...document.querySelectorAll("[role=listbox]")].some(element => element.checkVisibility()))
      assert.ok((await text(page, "own")).endsWith("/"))
    },
  },
  {
    name: "a parent that refuses the value is asked, and the editor keeps what was typed",
    run: async (page) => {
      assert.equal(await text(page, "refused"), "Fixed")
      await typeAtEnd(page, "refused", "!")
      await until(page, () => JSON.parse(document.querySelector('[data-slot="example-refused-log"]').textContent).length > 0)
      assert.equal((await output(page, "refused")).at(-1), "Fixed!\n")
      assert.equal(await text(page, "refused"), "Fixed!")
    },
  },
  {
    name: "defaultValue starts the editor and later edits are reported",
    run: async (page) => {
      assert.equal(await text(page, "defaults"), "Draft")
      await typeAtEnd(page, "defaults", "!")
      await until(page, () => document.querySelector('[data-slot="example-defaults-log"]').textContent.includes("Draft!"))
      assert.equal((await output(page, "defaults")).at(-1), "Draft!\n")
      assert.equal(await text(page, "defaults"), "Draft!")
    },
  },
  {
    name: "the drag handle shows on hover and moves a block",
    run: async (page) => {
      const handle = `${part("drag")} [data-slot="editor-drag-handle"]`
      const moved = () => document.querySelector('[data-slot="example-drag-value"]').textContent.startsWith('"Second')
      for (let attempt = 0; attempt < 4 && !(await page.evaluate(moved)); attempt++) {
        await page.hover(`${prose("drag")} p:first-child`)
        await until(page, selector => getComputedStyle(document.querySelector(selector)).visibility === "visible", handle)
        const from = await page.locator(`${handle} button`).boundingBox()
        const to = await page.locator(`${prose("drag")} p:last-child`).boundingBox()
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
        await page.mouse.down()
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 4, { steps: 3 })
        await page.mouse.move(to.x + 20, to.y + to.height - 2, { steps: 12 })
        await page.mouse.up()
        await page.waitForFunction(moved, undefined, { timeout: 4_000 }).catch(() => undefined)
      }
      await until(page, moved)
      assert.equal(await output(page, "drag"), "Second\n\nFirst\n")
    },
  },
  {
    name: "an editor from the app is shown with the toolbar, and its edits are the app's own",
    run: async (page) => {
      assert.equal(await text(page, "given"), "Given")
      await typeAtEnd(page, "given", "!")
      assert.equal(await text(page, "given"), "Given!")
      assert.ok((await keys(page)).some(key => /bubbleMenu|dragHandle|upload/i.test(key)))
    },
  },
  {
    name: "a failed upload calls onError and leaves no placeholder",
    run: async (page) => {
      await page.click(`${prose("upload")} p`)
      await paste(page, "upload")
      await until(page, () => document.querySelector('[data-slot="example-upload-log"]').textContent.includes("Upload refused"))
      assert.equal(await page.locator(`${prose("upload")} .cue-upload`).count(), 0)
      assert.equal(await output(page, "upload"), "")
    },
  },
  {
    name: "an upload that changed later is the one used, and its URL is inserted",
    run: async (page) => {
      await page.click(`${part("upload")} [data-slot="example-working"]`)
      await page.click(`${prose("upload")} p`)
      await paste(page, "upload")
      await until(page, () => document.querySelector('[data-slot="example-upload-value"]').textContent.includes("data:image/png"))
      assert.equal(await page.locator(`${prose("upload")} .cue-upload`).count(), 0)
      assert.equal(await page.locator(`${prose("upload")} img`).count(), 1)
      assert.deepEqual(await output(page, "upload").then(value => value.includes("![")), true)
    },
  },
  {
    name: "unmounting the editor leaves no plugin and no handle on an editor from the app",
    run: async (page) => {
      const before = await keys(page)
      await page.click(`${part("given")} [data-slot="example-hide"]`)
      await until(page, () => !document.querySelector('[data-slot="example-given"] [data-slot="markdown-editor"]'))
      const after = await keys(page)
      assert.ok(before.length > after.length)
      assert.deepEqual(after.filter(key => /bubbleMenu|dragHandle|upload/i.test(key)), [])
      assert.equal(await page.locator(`[data-slot="example-given"] [data-slot="editor-drag-handle"]`).count(), 0)
    },
  },
])
