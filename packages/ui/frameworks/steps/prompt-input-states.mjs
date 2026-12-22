import assert from "node:assert/strict"

const textarea = '[data-slot="prompt-input-textarea"]'
const submit = '[data-slot="prompt-input-submit"]'
const log = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="example-prompt-input-states-log"]')?.textContent === expected, text)
const toggle = (page, name) => page.getByRole("button", { name }).click()
const requestSubmit = page => page.locator('[data-slot="prompt-input"]').evaluate(form => form.requestSubmit())

export default [
  {
    name: "disabled: the field and send are off, a submit sends nothing",
    run: async (page) => {
      await toggle(page, "Toggle disabled")
      assert.equal(await page.locator(textarea).isDisabled(), true)
      assert.equal(await page.locator(submit).isDisabled(), true)
      await requestSubmit(page)
      await log(page, "Nothing yet.")
      await toggle(page, "Toggle disabled")
    },
  },
  {
    name: "busy: send shows loading, Enter and a submit send nothing",
    run: async (page) => {
      await toggle(page, "Toggle busy")
      assert.equal(await page.locator(submit).getAttribute("data-loading"), "")
      assert.equal(await page.locator(submit).isDisabled(), true)
      await page.locator(textarea).press("Enter")
      await requestSubmit(page)
      await log(page, "Nothing yet.")
    },
  },
  { name: "busy off", run: page => toggle(page, "Toggle busy") },
  {
    name: "streaming: Enter sends nothing and adds no line",
    run: async (page) => {
      await toggle(page, "Stream")
      await page.locator(textarea).press("Enter")
      await log(page, "Nothing yet.")
      assert.equal(await page.locator(textarea).inputValue(), "Draft")
    },
  },
  {
    name: "stop while streaming",
    run: async (page) => {
      await page.getByRole("button", { name: "Stop response" }).click()
      await log(page, "Stopped.")
    },
  },
  {
    name: "Enter sends once ready again",
    run: async (page) => {
      await page.locator(textarea).press("Enter")
      await log(page, "Sent: Draft")
    },
  },
]
