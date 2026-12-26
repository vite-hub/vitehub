import assert from "node:assert/strict"

const textarea = '[data-slot="prompt-input-textarea"]'
const submit = '[data-slot="prompt-input-submit"]'
const log = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="example-prompt-input-states-log"]')?.textContent === expected, text)
const toggle = (page, name) => page.getByRole("button", { name }).click()
const clicks = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="example-prompt-input-states-clicks"]')?.textContent === expected, text)
const requestSubmit = page => page.locator('[data-slot="prompt-input"]').evaluate(form => form.requestSubmit())

export default [
  {
    name: "attach: the caller's click handler runs and the file picker opens",
    run: async (page) => {
      const chooser = page.waitForEvent("filechooser")
      await page.locator('[data-slot="prompt-input-attach"]').click()
      await chooser
      await clicks(page, "attach 1, send 0")
    },
  },
  {
    name: "a disabled send stays off with text to send",
    run: async (page) => {
      assert.equal(await page.locator(submit).isDisabled(), false)
      await toggle(page, "Toggle send off")
      assert.equal(await page.locator(submit).isDisabled(), true)
    },
  },
  { name: "send back on", run: page => toggle(page, "Toggle send off") },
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
    name: "stop while streaming: the caller's click handler runs first, then stop",
    run: async (page) => {
      await page.getByRole("button", { name: "Stop response" }).click()
      await clicks(page, "attach 1, send 1")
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
  {
    name: "editing a prefilled prompt sends the visible draft",
    run: async (page) => {
      const field = page.locator(textarea)
      await field.press("End")
      await field.press("x")
      assert.equal(await field.inputValue(), "Draftx")
      if (new URL(page.url()).searchParams.get("framework") === "react") {
        assert.equal(await field.evaluate(element => element.childNodes.length), 0)
        await field.evaluate(element => element.form.reset())
        await page.waitForFunction(selector => document.querySelector(selector).value === "Draftx", textarea)
      }
      await field.press("Enter")
      await log(page, "Sent: Draftx")
    },
  },
]
