import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const part = name => `[data-slot="example-${name}"]`
const block = (name, index) => `${part(name)} .ProseMirror > :nth-child(${index + 1})`
const shown = (name, path) => `${part(name)} [data-slot="editor-preview-preview"] [data-source-path="${path}"]`
const state = page => page.textContent(`${part("bound")} output`).then(value => JSON.parse(value))
const until = (page, check, argument) => page.waitForFunction(check, argument, { timeout: 10_000 })
const has = (page, selector, name) => until(page, ([selector, name]) => document.querySelector(selector)?.hasAttribute(name), [selector, name])
const lacks = (page, selector, name) => until(page, ([selector, name]) => !document.querySelector(selector)?.hasAttribute(name), [selector, name])
const framed = (page, selector, name) => until(page, ([selector, name]) => document.querySelector('[data-slot="example-frame"] iframe')?.contentDocument?.querySelector(selector)?.hasAttribute(name), [selector, name])
const caret = async (page, name, index) => {
  const selector = `${part(name)} .ProseMirror`
  await page.evaluate(([selector, index]) => {
    const editor = document.querySelector(selector).editor
    const child = editor.view.dom.children[index]
    editor.commands.focus(editor.view.posAtDOM(child, 0) + child.textContent.length)
  }, [selector, index])
  await until(page, selector => document.querySelector(selector) === document.activeElement, selector)
}
const over = (page, selector) => page.evaluate(selector => document.querySelector(selector).dispatchEvent(new PointerEvent("pointerover", { bubbles: true })), selector)
const leave = (page, selector) => page.evaluate(selector => document.querySelector(selector).dispatchEvent(new PointerEvent("pointerleave")), selector)
const preview = name => `${part(name)} [data-slot="editor-preview-preview"]`
const editorPane = name => `${part(name)} [data-slot="editor-preview-editor-scroll"]`
const away = async (page) => {
  await page.mouse.move(0, 0)
  for (const name of ["bound", "frame", "custom", "switch"]) {
    await leave(page, preview(name))
    await leave(page, editorPane(name))
  }
}

export const ready = async page => {
  await page.waitForFunction(() => document.querySelectorAll(".ProseMirror").length === 4 && document.querySelector('[data-slot="example-frame"] iframe')?.contentDocument?.querySelector("[data-source-hovered]"), undefined, { timeout: 60_000 })
  await until(page, selector => {
    const pane = document.querySelector(selector)
    const block = pane.querySelector(".ProseMirror > :nth-child(3)")
    const reveal = pane.querySelector('[data-slot="editor-preview-reveal"]')
    if (!block || !reveal) return false
    const top = block.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop
    return top > 0 && reveal.style.getPropertyValue("--vh-editor-preview-top") === `${top}px`
  }, editorPane("frame"))
}

export default quiet([
  {
    name: "typing updates the preview and the parent",
    run: async (page) => {
      await framed(page, '[data-source-path="1"]', "data-source-hovered")
      await caret(page, "bound", 4)
      await page.keyboard.type(" More")
      await until(page, () => document.querySelector('[data-slot="example-bound"] [data-source-path="4"]')?.textContent === "Third. More")
      assert.match((await state(page)).markdown, /Third\. More/)
      await away(page)
    },
  },
  {
    name: "the caret marks its block active, and Reveal marks the preview block",
    run: async (page) => {
      await caret(page, "bound", 2)
      await until(page, () => JSON.parse(document.querySelector('[data-slot="example-bound"] output').textContent).active === "2")
      await has(page, shown("bound", 2), "data-source-active")
      await page.click(`${part("bound")} [data-slot="editor-preview-reveal"]`)
      await has(page, shown("bound", 2), "data-source-revealed")
      await lacks(page, shown("bound", 2), "data-source-revealed")
    },
  },
  {
    name: "hovering a preview block marks the editor block, and Edit focuses it",
    run: async (page) => {
      await over(page, shown("bound", 3))
      await has(page, block("bound", 3), "data-source-hovered")
      assert.equal((await state(page)).hovered, "3")
      await page.click(`${part("bound")} [data-slot="editor-preview-edit"]`)
      await until(page, () => JSON.parse(document.querySelector('[data-slot="example-bound"] output').textContent).active === "3")
      await away(page)
      await until(page, () => !document.querySelector('[data-slot="example-bound"] [data-slot="editor-preview-edit"]'))
    },
  },
  {
    name: "hovering an editor block marks the preview block only",
    run: async (page) => {
      await over(page, block("bound", 1))
      await has(page, shown("bound", 1), "data-source-hovered")
      assert.equal(await page.locator(`${block("bound", 1)}[data-source-hovered]`).count(), 0)
      await away(page)
      await lacks(page, shown("bound", 1), "data-source-hovered")
    },
  },
  {
    name: "Enter on a linked preview block focuses the editor block",
    run: async (page) => {
      await page.focus(shown("bound", 0))
      await page.keyboard.press("Enter")
      await until(page, () => JSON.parse(document.querySelector('[data-slot="example-bound"] output').textContent).active === "0")
      await away(page)
    },
  },
  {
    name: "the exposed methods reveal and focus a block",
    run: async (page) => {
      await page.click(`${part("bound")} [data-slot="example-reveal"]`)
      await has(page, shown("bound", 1), "data-source-revealed")
      await page.click(`${part("bound")} [data-slot="example-focus"]`)
      await until(page, () => JSON.parse(document.querySelector('[data-slot="example-bound"] output').textContent).active === "3")
      await away(page)
      await lacks(page, shown("bound", 1), "data-source-revealed")
    },
  },
  {
    name: "windowUrl draws one window, and the bound viewport and rulers change",
    run: async (page) => {
      assert.equal(await page.getAttribute(`${part("bound")} [data-slot="editor-preview"]`, "data-window"), "")
      assert.match(await page.textContent(`${part("bound")} [data-slot="editor-preview"] > [data-slot="browser-frame"] [data-slot="browser-frame-address"]`), /notes\.example\.com\/bound/)
      const inner = `${part("bound")} [data-slot="editor-preview-preview"] [data-slot="browser-frame"]`
      await page.click(`${inner} [aria-label="Rulers"]`)
      await page.click(`${inner} [aria-label="Mobile"]`)
      await until(page, () => { const value = JSON.parse(document.querySelector('[data-slot="example-bound"] output').textContent); return value.rulers === true && value.viewport === "mobile" })
      assert.equal(await page.getAttribute(inner, "data-viewport"), "mobile")
      await away(page)
    },
  },
  {
    name: "the defaults start the models, and blocks inside an iframe link both ways",
    run: async (page) => {
      const frame = `${part("frame")} [data-slot="editor-preview-preview"] [data-slot="browser-frame"]`
      assert.equal(await page.getAttribute(frame, "data-viewport"), "mobile")
      assert.equal(await page.getAttribute(frame, "data-rulers"), "")
      await framed(page, '[data-source-path="2"]', "data-source-active")
      await page.evaluate(() => document.querySelector('[data-slot="example-frame"] iframe').contentDocument.querySelector('[data-source-path="2"]').dispatchEvent(new PointerEvent("pointerover", { bubbles: true })))
      await has(page, block("frame", 2), "data-source-hovered")
      await until(page, () => document.querySelector('[data-slot="example-frame"] output').textContent === "2")
      await page.evaluate(() => document.querySelector('[data-slot="example-frame"] iframe').contentDocument.documentElement.dispatchEvent(new PointerEvent("pointerleave")))
      await over(page, block("frame", 0))
      await framed(page, '[data-source-path="0"]', "data-source-hovered")
      await away(page)
    },
  },
  {
    name: "a custom editor slot connects its editor and writes the value",
    run: async (page) => {
      await over(page, shown("custom", 1))
      await has(page, block("custom", 1), "data-source-hovered")
      await page.click(`${part("custom")} [data-slot="editor-preview-edit"]`)
      await until(page, () => document.activeElement?.matches('[data-slot="example-custom"] .ProseMirror'))
      await page.keyboard.press("End")
      await page.keyboard.type("!")
      await until(page, () => document.querySelector('[data-slot="example-custom"] [data-source-path="1"]')?.textContent === "Beta!")
      assert.equal(await page.textContent(`${part("custom")} output`), JSON.stringify("Alpha\n\nBeta!\n"))
      await away(page)
    },
  },
  {
    name: "switching windowUrl keeps the panes linked both ways",
    run: async (page) => {
      const frame = `${preview("switch")} [data-slot="browser-frame"]`
      await page.click(`${frame} [aria-label="Rulers"]`)
      await page.click(`${frame} [aria-label="Mobile"]`)
      for (const windowed of [true, false]) {
        await page.click(`${part("switch")} [data-slot="example-switch-window"]`)
        await until(page, windowed => document.querySelector('[data-slot="example-switch"] [data-slot="editor-preview"]')?.hasAttribute("data-window") === windowed, windowed)
        await until(page, () => document.querySelectorAll('[data-slot="example-switch"] .ProseMirror > *').length === 2)
        assert.equal(await page.getAttribute(frame, "data-viewport"), "mobile")
        await has(page, frame, "data-rulers")
        await over(page, shown("switch", 1))
        await has(page, block("switch", 1), "data-source-hovered")
        await away(page)
        await over(page, block("switch", 0))
        await has(page, shown("switch", 0), "data-source-hovered")
        await away(page)
        await caret(page, "switch", windowed ? 1 : 0)
        await until(page, path => document.querySelector('[data-slot="example-switch"] output').textContent === path, windowed ? "1" : "0")
        await has(page, shown("switch", windowed ? 1 : 0), "data-source-active")
        await away(page)
      }
    },
  },
  {
    name: "wrapping a paragraph updates the active path at the same caret offset",
    run: async (page) => {
      await caret(page, "bound", 0)
      await page.evaluate(() => {
        const editor = document.querySelector('[data-slot="example-bound"] .ProseMirror').editor
        editor.chain().setParagraph().setTextSelection(3).run()
      })
      await until(page, () => JSON.parse(document.querySelector('[data-slot="example-bound"] output').textContent).active === "0")
      await page.evaluate(() => {
        const editor = document.querySelector('[data-slot="example-bound"] .ProseMirror').editor
        editor.chain().toggleBulletList().setTextSelection(3).run()
      })
      await until(page, () => JSON.parse(document.querySelector('[data-slot="example-bound"] output').textContent).active === "0.0.0")
    },
  },
])
