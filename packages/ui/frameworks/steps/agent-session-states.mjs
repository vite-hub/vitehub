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
const log = view => text(view, slot("controlled", "example-controlled-log"))
const asked = view => log(view).then(line => Number(line.match(/asked (\d+)/)[1]))
const askedAfter = (view, before) => view.waitForFunction(([css, count]) => Number(document.querySelector(css)?.textContent.match(/asked (\d+)/)?.[1]) > count, [slot("controlled", "example-controlled-log"), before])
const read = (view, key) => view.evaluate(name => localStorage.getItem(name), key)
const calls = view => view.evaluate(() => [...new Set(globalThis.detailCalls)])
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
      assert.deepEqual(await calls(view), [])
      await view.click(`${lines} >> nth=0`)
      assert.equal(await text(view, slot("detail", "example-entry-detail")), "Custom plain one")
      assert.deepEqual(await calls(view), ["e1"])
      await view.click(`${lines} >> nth=1`)
      assert.equal(await text(view, `${part("detail")} pre[data-slot="agent-session-work-detail"]`), "plain two")
      assert.deepEqual(await calls(view), ["e1", "e2"])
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
    name: "a mount stores no layout of its own",
    run: async (view) => {
      assert.deepEqual(Object.keys(JSON.parse(await read(view, "agent-session-states-a"))).filter(key => ["detailsOpen", "maximized"].includes(key)), [])
    },
  },
  {
    name: "restoring a partial layout leaves missing fields unset",
    run: async (view) => {
      await view.setViewportSize({ width: 1440, height: 700 })
      const seeded = JSON.stringify({ detailsOpen: true })
      await view.evaluate(([key, value]) => localStorage.setItem(key, value), ["agent-session-states-b", seeded])
      await view.click(slot("storage", "example-switch"))
      await view.waitForSelector(`${slot("storage", "example-storage-log")}:text("Key b")`)
      await view.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const { detailsOpen, maximized } = JSON.parse(await read(view, "agent-session-states-b"))
      assert.equal(detailsOpen, true)
      assert.equal(maximized, undefined)
      await view.waitForSelector(`${session("storage")}[data-details="inline"]`)
      await view.waitForSelector(slot("storage", "example-storage-value"))
    },
  },
  {
    name: "switching from open details to an empty key leaves defaults unset",
    run: async (view) => {
      await view.click(slot("storage", "example-switch"))
      await view.waitForSelector(`${slot("storage", "example-storage-log")}:text("Key c")`)
      await view.waitForSelector(slot("storage", "example-storage-value"), { state: "detached" })
      await view.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const layout = JSON.parse(await read(view, "agent-session-states-c") ?? "{}")
      assert.equal(layout.detailsOpen, undefined)
      assert.equal(layout.maximized, undefined)
      await view.setViewportSize({ width: 1000, height: 700 })
    },
  },
  {
    name: "a controlled panel opens and closes as its parent says",
    run: async (view) => {
      const open = slot("controlled", "agent-session-panel-toggle")
      const close = slot("controlled", "workbench-panel-toggle")
      assert.match(await log(view), /^Panel closed/)
      assert.equal(await count(view, `${session("controlled")}[data-panel-open]`), 0)
      await view.click(open)
      await view.waitForSelector(`${slot("controlled", "example-controlled-log")}:text-matches("^Panel open")`)
      await view.waitForSelector(`${session("controlled")}[data-panel-open]`)
      await view.click(close)
      await view.waitForSelector(`${slot("controlled", "example-controlled-log")}:text-matches("^Panel closed")`)
      await view.waitForSelector(`${session("controlled")}:not([data-panel-open])`)
    },
  },
  {
    name: "a controlled surface is the one the parent picks",
    run: async (view) => {
      await view.click(slot("controlled", "example-pick"))
      await view.waitForSelector(`${part("controlled")} [role="tab"][aria-selected="true"]:has-text("Changes")`)
      await view.waitForSelector(`${session("controlled")}[data-panel-open]`)
      assert.equal(await shown(view, slot("controlled", "example-surface")), "Changes")
      assert.match(await log(view), /^Panel open, surface changes/)
    },
  },
  {
    name: "a parent that refuses keeps the panel and the surface as they are",
    run: async (view) => {
      await view.click(slot("controlled", "example-refuse"))
      let before = await asked(view)
      await view.click(slot("controlled", "workbench-panel-toggle"))
      await askedAfter(view, before)
      assert.equal(await count(view, `${session("controlled")}[data-panel-open]`), 1)
      assert.match(await log(view), /^Panel open, surface changes/)
      before = await asked(view)
      await view.click(slot("controlled", "workbench-new-tab"))
      await askedAfter(view, before)
      assert.match(await log(view), /^Panel open, surface changes/)
      assert.equal(await count(view, `${part("controlled")} [data-slot="agent-session-launcher"]:visible`), 0)
      assert.equal(await count(view, `${part("controlled")} [role="tab"][aria-selected="true"]:has-text("Changes")`), 1)
      assert.equal(await shown(view, slot("controlled", "example-surface")), "Changes")
    },
  },
  {
    name: "a parent that accepts again moves the panel",
    run: async (view) => {
      await view.click(slot("controlled", "example-refuse"))
      await view.click(slot("controlled", "workbench-panel-toggle"))
      await view.waitForSelector(`${slot("controlled", "example-controlled-log")}:text-matches("^Panel closed")`)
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

export const mobile = quiet([
  {
    name: "the details open as a popover and close again",
    run: async (view) => {
      const toggle = slot("storage", "agent-session-details-toggle")
      const card = slot("storage", "agent-session-details")
      assert.equal(await view.getAttribute(card, "popover"), "auto")
      assert.equal(await view.getAttribute(toggle, "aria-pressed"), "false")
      assert.equal(await count(view, slot("storage", "example-storage-value")), 0)
      await view.click(toggle)
      await view.waitForSelector(`${card}:popover-open`)
      await view.waitForSelector(`${slot("storage", "example-storage-value")}:visible`)
      assert.equal(await view.getAttribute(toggle, "aria-pressed"), "true")
      assert.equal(await view.getAttribute(session("storage"), "data-details"), "popover")
      await view.keyboard.press("Escape")
      await view.waitForSelector(slot("storage", "example-storage-value"), { state: "detached" })
      assert.equal(await view.getAttribute(toggle, "aria-pressed"), "false")
      assert.equal(await count(view, `${card}:popover-open`), 0)
      assert.equal(await view.getAttribute(session("storage"), "data-details"), null)
    },
  },
  {
    name: "a second press on the details button closes the popover",
    run: async (view) => {
      const toggle = slot("storage", "agent-session-details-toggle")
      await view.click(toggle)
      await view.waitForSelector(`${slot("storage", "agent-session-details")}:popover-open`)
      await view.click(toggle)
      await view.waitForSelector(slot("storage", "example-storage-value"), { state: "detached" })
      assert.equal(await view.getAttribute(toggle, "aria-pressed"), "false")
    },
  },
])
