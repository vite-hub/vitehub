import assert from "node:assert/strict"

const root = name => `[data-slot="example-${name}"]`
const editor = name => `${root(name)} [data-slot="document-editor"]`
const source = name => `${root(name)} [data-slot="document-editor-source"]`
const item = (name, label) => page => page.locator(`${root(name)} [data-slot="segmented-control-item"]`, { hasText: label })
const text = (page, slot) => page.textContent(`[data-slot="${slot}"]`)
const modeOf = (page, name) => page.getAttribute(editor(name), "data-mode")
const choose = async (page, name, label) => item(name, label)(page).click()

export default [
  {
    name: "an editor with no title and no slots has no header and no toolbar",
    run: async (page) => {
      assert.equal(await page.locator(`${root("bare")} [data-slot="document-header"]`).count(), 0)
      assert.equal(await page.locator(`${root("bare")} [data-slot="document-editor-toolbar"]`).count(), 0)
      assert.equal(await text(page, "example-own-editor"), "Own editor")
    },
  },
  {
    name: "the title, actions and properties sit above the caller's editor",
    run: async (page) => {
      assert.equal(await page.textContent(`${root("full")} h1`), "Release notes")
      assert.equal(await page.textContent(`${root("full")} [data-slot="document-header-actions"] button:not([data-slot])`), "Publish")
      assert.equal((await page.textContent(`${root("full")} [data-slot="document-header-primary"]`)).replace(/\s+/g, ""), "AuthorAdaLovelace")
      assert.equal(await text(page, "example-eyebrow"), "Blog / Drafts")
    },
  },
  {
    name: "the more rows open from the toggle and report each change",
    run: async (page) => {
      const toggle = `${root("full")} [data-slot="document-header-toggle"]`
      await page.click(toggle)
      assert.equal(await page.getAttribute(toggle, "aria-expanded"), "true")
      assert.equal(await text(page, "example-expanded"), "Expanded: true")
      await page.click(toggle)
      assert.equal(await text(page, "example-expanded"), "Expanded: true, false")
    },
  },
  {
    name: "Markdown shows the source, a typed edit reaches the parent, Visual shows it in the caller's editor",
    run: async (page) => {
      assert.equal(await modeOf(page, "full"), "rich")
      assert.equal(await page.locator(source("full")).count(), 0)
      await choose(page, "full", "Markdown")
      assert.equal(await modeOf(page, "full"), "source")
      assert.equal(await page.inputValue(source("full")), "# Hello\n")
      assert.equal(await text(page, "example-value"), "Markdown: # Hello, mode: source")
      await page.fill(source("full"), "# Changed\n")
      assert.equal(await text(page, "example-value"), "Markdown: # Changed, mode: source")
      await choose(page, "full", "Visual")
      assert.equal(await modeOf(page, "full"), "rich")
      assert.equal(await page.locator(source("full")).count(), 0)
      assert.equal((await page.textContent(`${root("full")} [data-slot="example-own-editor"]`)).trim(), "# Changed")
    },
  },
  {
    name: "the arrow keys move the mode switch",
    run: async (page) => {
      await item("full", "Visual")(page).focus()
      await page.keyboard.press("ArrowRight")
      assert.equal(await modeOf(page, "full"), "source")
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Markdown")
      await page.keyboard.press("ArrowLeft")
      assert.equal(await modeOf(page, "full"), "rich")
      assert.equal(await text(page, "example-value"), "Markdown: # Changed, mode: rich")
    },
  },
  {
    name: "an editor with defaults keeps its own value and mode and reports both",
    run: async (page) => {
      assert.equal(await modeOf(page, "local"), "source")
      assert.equal(await page.inputValue(source("local")), "Draft")
      assert.equal(await page.getAttribute(source("local"), "aria-label"), "Text")
      assert.equal(await page.getAttribute(`${root("local")} [data-slot="segmented-control"]`, "aria-label"), "View")
      await page.fill(source("local"), "Draft two")
      assert.equal(await page.inputValue(source("local")), "Draft two")
      await choose(page, "local", "Page")
      assert.equal(await modeOf(page, "local"), "rich")
      assert.equal(await text(page, "example-local-log"), "Local: value Draft two, mode rich")
      await choose(page, "local", "Text")
      assert.equal(await page.inputValue(source("local")), "Draft two")
    },
  },
  {
    name: "a parent that refuses the mode and the value is asked and stays as it was",
    run: async (page) => {
      assert.equal(await modeOf(page, "refused"), "source")
      await choose(page, "refused", "Visual")
      assert.equal(await modeOf(page, "refused"), "source")
      await page.click(`${root("refused")} [data-slot="document-header-toggle"]`)
      assert.equal(await page.getAttribute(`${root("refused")} [data-slot="document-header-toggle"]`, "aria-expanded"), "false")
      assert.equal(await text(page, "example-refused-log"), "Asked: mode rich, expanded true")
    },
  },
  {
    name: "a refused change of value is asked for",
    run: async (page) => {
      assert.equal(await page.inputValue(source("refused")), "Fixed")
      await page.fill(source("refused"), "Typed")
      assert.equal(await text(page, "example-refused-log"), "Asked: mode rich, expanded true, value Typed")
    },
  },
  {
    name: "the toolbar slot gets the mode, the source slot replaces the text area",
    run: async (page) => {
      assert.equal(await text(page, "example-toolbar"), "Toolbar in source")
      assert.equal(await text(page, "example-source"), "Whole file")
      assert.equal(await page.locator(source("slots")).count(), 0)
      await choose(page, "slots", "Visual")
      assert.equal(await text(page, "example-toolbar"), "Toolbar in rich")
      assert.equal((await page.textContent(`${root("slots")} [data-slot="example-own-editor"]`)).trim(), "Page view")
      assert.equal(await page.locator(`${root("slots")} [data-slot="example-source"]`).count(), 0)
    },
  },
  {
    name: "the body slot replaces the editor and the text area in both modes",
    run: async (page) => {
      assert.equal(await text(page, "example-own-body"), "Own source body")
      assert.equal(await page.locator(source("body")).count(), 0)
    },
  },
]
