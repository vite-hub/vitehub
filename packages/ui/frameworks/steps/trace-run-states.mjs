import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const closed = '[data-slot="example-closed"]'
const runTrigger = `${closed} > [data-slot="trace-run"] > [data-slot="trace-collapsible"] > [data-slot="trace-collapsible-trigger"]`
const stepTrigger = `${closed} [data-slot="trace-collapsible-content"] [data-slot="trace-collapsible-trigger"]`
const expanded = async (page, selector, value) => assert.equal(await page.getAttribute(selector, "aria-expanded"), value)
const focusedTrigger = page => page.evaluate(selector => document.activeElement === document.querySelector(selector), stepTrigger)

export default quiet([
  {
    name: "Enter opens the closed run",
    run: async (page) => {
      await page.focus(runTrigger)
      await expanded(page, runTrigger, "false")
      await page.keyboard.press("Enter")
      await expanded(page, runTrigger, "true")
      await page.waitForSelector(`${closed} [data-trace-step="completed"]`, { state: "visible" })
    },
  },
  {
    name: "Tab goes to the first step with attributes, Space opens it",
    run: async (page) => {
      await page.keyboard.press("Tab")
      assert.ok(await focusedTrigger(page), "the first step with attributes has the focus")
      await expanded(page, stepTrigger, "false")
      await page.keyboard.press("Space")
      await expanded(page, stepTrigger, "true")
      await page.waitForSelector(`${closed} [data-slot="code-block-content"]`, { state: "visible" })
      assert.match(await page.textContent(`${closed} [data-slot="code-block-content"]`), /"query": "select 1"/)
    },
  },
  {
    name: "Enter closes the step and the focus stays on it",
    run: async (page) => {
      await page.keyboard.press("Enter")
      await expanded(page, stepTrigger, "false")
      assert.ok(await focusedTrigger(page), "the focus stays on the step")
    },
  },
  {
    name: "Enter on the run closes everything",
    run: async (page) => {
      await page.focus(runTrigger)
      await page.keyboard.press("Enter")
      await expanded(page, runTrigger, "false")
      await page.waitForSelector(`${closed} [data-trace-step]`, { state: "hidden" })
    },
  },
])
