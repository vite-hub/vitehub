import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const part = name => `[data-slot="example-${name}"]`
const slot = (name, item) => `${part(name)} [data-slot="${item}"]`
const text = (view, selector) => view.textContent(selector).then(value => value.trim())
const shown = (view, selector) => view.locator(selector).filter({ visible: true }).first().textContent().then(value => value.trim())
const count = (view, selector) => view.locator(selector).count()
const summary = slot("live", "agent-session-work-summary")
const rows = `${part("live")} [data-slot="agent-session-work-row"]`
const more = slot("live", "agent-session-bubble-more")
const resizer = slot("panel", "workbench-resizer")
const session = name => `${part(name)} [data-slot="agent-session"]`
const width = view => view.getAttribute(resizer, "aria-valuenow").then(Number)
const turn = number => view => view.waitForSelector(`${slot("live", "example-live-log")}:text("Turn ${number}")`)
let stored = 0

export default quiet([
  {
    name: "a work group opens and closes",
    run: async (view) => {
      assert.equal(await view.getAttribute(summary, "aria-expanded"), "false")
      assert.equal(await count(view, rows), 0)
      await view.click(summary)
      assert.equal(await view.getAttribute(summary, "aria-expanded"), "true")
      assert.equal(await count(view, rows), 1)
      await view.click(summary)
      assert.equal(await view.getAttribute(summary, "aria-expanded"), "false")
      assert.equal(await count(view, rows), 0)
    },
  },
  {
    name: "a long message folds and unfolds",
    run: async (view) => {
      assert.equal(await text(view, more), "Show more")
      assert.equal(await count(view, `${part("live")} [data-slot="agent-session-bubble"][data-folded]`), 1)
      await view.click(more)
      assert.equal(await text(view, more), "Show less")
      assert.equal(await count(view, `${part("live")} [data-slot="agent-session-bubble"][data-folded]`), 0)
    },
  },
  {
    name: "a running session updates in place",
    run: async (view) => {
      await view.click(summary)
      await view.evaluate(css => { document.querySelector(css).kept = true }, `${part("live")} [data-slot="agent-session-work"]`)
      assert.equal(await view.getAttribute(`${rows} [data-slot="agent-session-work-icon"]`, "data-status"), "running")
      await view.click(slot("live", "example-advance"))
      await turn(1)(view)
      assert.equal(await view.getAttribute(summary, "aria-expanded"), "true")
      assert.equal(await count(view, rows), 2)
      assert.equal(await view.evaluate(css => document.querySelector(css).kept, `${part("live")} [data-slot="agent-session-work"]`), true)
      assert.deepEqual(await view.locator(`${rows} [data-slot="agent-session-work-icon"]`).evaluateAll(icons => icons.map(icon => icon.dataset.status)), ["done", "running"])
      assert.match(await text(view, `${part("live")} [data-slot="agent-session-assistant"]`), /footer goes below/)
      assert.equal(await text(view, more), "Show less")
      await view.click(slot("live", "example-advance"))
      await turn(2)(view)
      assert.equal(await view.getAttribute(summary, "aria-expanded"), "true")
      assert.equal(await text(view, `${rows}:nth-child(2) [data-slot="agent-session-work-trailing"]`), "+8 −0")
      assert.equal(await count(view, `${part("live")} [data-slot="agent-session-assistant"]`), 2)
      assert.equal(await view.evaluate(css => document.querySelector(css).kept, `${part("live")} [data-slot="agent-session-work"]`), true)
    },
  },
  {
    name: "the heading, actions and each item slot replace their default",
    run: async (view) => {
      assert.equal(await text(view, slot("slots", "example-heading")), "Custom heading")
      assert.equal(await count(view, `${part("slots")} [data-slot="agent-session-title"]`), 0)
      assert.equal(await count(view, `${part("slots")} [data-slot="agent-session-provider"]`), 0)
      assert.equal(await text(view, slot("slots", "example-action")), "Share")
      assert.equal(await text(view, slot("slots", "example-user")), "Asked: Add a footer.")
      assert.equal(await text(view, slot("slots", "example-assistant")), "Said: Done.")
      assert.equal(await text(view, slot("slots", "example-divider")), "Break: Later")
      assert.equal(await text(view, slot("slots", "example-work")), "Worked: 1")
      for (const own of ["user", "assistant", "work", "divider"]) assert.equal(await count(view, `${part("slots")} [data-slot="agent-session-${own}"]`), 0, own)
    },
  },
  {
    name: "a surface slot beats the shared one and the shared one fills the rest",
    run: async (view) => {
      assert.equal(await text(view, slot("slots", "example-files")), "Files own slot")
      assert.equal(await count(view, `${slot("slots", "example-surface")}:visible`), 0)
      await view.click(slot("slots", "workbench-new-tab"))
      await view.click(`${slot("slots", "agent-session-launcher-item")}:has-text("Changes")`)
      assert.equal(await shown(view, slot("slots", "example-surface")), "Changes fallback")
    },
  },
  {
    name: "the details button opens and closes the details slot",
    run: async (view) => {
      const toggle = slot("slots", "agent-session-details-toggle")
      assert.equal(await count(view, slot("slots", "example-value")), 0)
      await view.click(toggle)
      await view.waitForSelector(`${slot("slots", "example-value")}:visible`)
      assert.equal(await text(view, slot("slots", "example-value")), "All good")
      assert.equal(await view.getAttribute(toggle, "aria-pressed"), "true")
      await view.click(toggle)
      await view.waitForSelector(slot("slots", "example-value"), { state: "detached" })
      assert.equal(await view.getAttribute(toggle, "aria-pressed"), "false")
    },
  },
  {
    name: "a detail slot replaces the row detail only when it renders something",
    run: async (view) => {
      const lines = `${part("detail")} [data-slot="agent-session-work-line"]`
      await view.click(`${lines} >> nth=0`)
      assert.equal(await text(view, slot("detail", "example-entry-detail")), "Custom plain one")
      await view.click(`${lines} >> nth=1`)
      assert.equal(await text(view, `${part("detail")} pre[data-slot="agent-session-work-detail"]`), "plain two")
      await view.click(`${lines} >> nth=0`)
      assert.equal(await count(view, slot("detail", "example-entry-detail")), 0)
    },
  },
  {
    name: "a body slot replaces the scroll area",
    run: async (view) => {
      assert.equal(await text(view, slot("body", "example-body-text")), "Own body")
      assert.equal(await count(view, `${part("body")} [data-slot="agent-session-scroll"]`), 0)
    },
  },
  {
    name: "the panel button opens the panel and reports it",
    run: async (view) => {
      assert.equal(await count(view, `${session("panel")}[data-panel-open]`), 0)
      await view.click(slot("panel", "agent-session-panel-toggle"))
      await view.waitForSelector(`${session("panel")}[data-panel-open]`)
      await view.waitForSelector(`${slot("panel", "example-panel-log")}:text("Panel changes 1")`)
    },
  },
  {
    name: "the launcher opens a surface and a shortcut key opens another",
    run: async (view) => {
      await view.click(`${slot("panel", "agent-session-launcher-item")}:has-text("Files")`)
      assert.equal(await shown(view, slot("panel", "example-surface")), "Files")
      await view.click(slot("panel", "workbench-new-tab"))
      await view.focus(slot("panel", "agent-session-launcher"))
      await view.keyboard.press("c")
      await view.waitForSelector(`${part("panel")} [role="tab"][aria-selected="true"]:has-text("Changes")`)
      assert.equal(await shown(view, slot("panel", "example-surface")), "Changes")
    },
  },
  {
    name: "the arrow keys resize the panel",
    run: async (view) => {
      const before = await width(view)
      await view.focus(resizer)
      await view.keyboard.press("ArrowLeft")
      await view.waitForFunction(([css, wanted]) => Number(document.querySelector(css)?.getAttribute("aria-valuenow")) !== wanted, [resizer, before])
      stored = await width(view)
      assert.notEqual(stored, before)
    },
  },
  {
    name: "maximizing the panel is reported and restoring brings it back",
    run: async (view) => {
      await view.click(slot("panel", "agent-session-maximize"))
      await view.waitForSelector(`${session("panel")}[data-maximized]`)
      assert.equal(await view.getAttribute(slot("panel", "agent-session-maximize"), "aria-pressed"), "true")
    },
  },
  {
    name: "a remount restores the open, maximized and sized panel",
    run: async (view) => {
      await view.click(slot("panel", "example-remount"))
      await view.waitForSelector(`${session("panel")}[data-panel-open][data-maximized]`)
      await view.click(slot("panel", "agent-session-maximize"))
      await view.waitForSelector(`${session("panel")}:not([data-maximized])`)
      assert.equal(await width(view), stored)
    },
  },
  {
    name: "a reload restores the stored layout without a hydration warning",
    run: async (view) => {
      await view.reload()
      await view.waitForFunction(() => window.frameworks?.ready)
      await view.waitForSelector(`${session("panel")}[data-panel-open]`)
      assert.equal(await width(view), stored)
      assert.equal(await count(view, `${session("panel")}[data-maximized]`), 0)
    },
  },
])
