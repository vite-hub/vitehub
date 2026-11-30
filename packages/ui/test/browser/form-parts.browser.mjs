import assert from "node:assert/strict"
import { mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import vue from "@vitejs/plugin-vue"
import { chromium } from "playwright-core"
import { createServer } from "vite"

const root = fileURLToPath(new URL("./form-parts/", import.meta.url))
const shots = process.env.FORM_PARTS_SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const fontDir = name => realpathSync(fileURLToPath(new URL(`../../../kit/node_modules/${name}`, import.meta.url)))

const server = await createServer({
  configFile: false,
  logLevel: "warn",
  plugins: [vue()],
  resolve: {
    alias: [
      { find: /^@fontsource-variable\/geist$/, replacement: `${fontDir("@fontsource-variable/geist")}/index.css` },
      { find: /^@fontsource-variable\/geist-mono$/, replacement: `${fontDir("@fontsource-variable/geist-mono")}/index.css` },
    ],
  },
  root,
  server: { host: "127.0.0.1", port: Number(process.env.FORM_PARTS_TEST_PORT ?? 0), strictPort: true },
})
await server.listen()
const browser = await chromium.launch()
after(async () => {
  await browser.close()
  await server.close()
})
const base = server.resolvedUrls.local[0]

async function open(theme = "light") {
  const context = await browser.newContext({ viewport: { height: 1000, width: 1280 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.on("console", message => message.type() === "error" && errors.push(message.text()))
  await page.goto(`${base}?theme=${theme}`)
  await page.waitForFunction(() => window.ready, undefined, { timeout: 60_000 })
  return { context, errors, page }
}

let page
let errors
let context
before(async () => {
  ({ context, errors, page } = await open())
})
after(async () => {
  await context.close()
})

const probe = name => page.locator(`[data-probe="${name}"]`)
const model = async name => JSON.parse(await page.locator(`[data-model="${name}"]`).textContent())
const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-slot"))

test("select: Enter opens, the arrows move, Enter picks, Escape closes and focus stays on the trigger", async () => {
  const trigger = probe("select").locator("[data-slot=select-trigger]")
  await trigger.focus()
  await page.keyboard.press("Enter")
  const list = page.locator("[data-slot=select-content][data-open]")
  await list.waitFor()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await list.waitFor({ state: "detached" })
  assert.equal(await model("select"), "Beta")
  assert.equal(await focused(), "select-trigger")
  await page.keyboard.press("ArrowDown")
  await list.waitFor()
  await page.keyboard.press("Escape")
  await list.waitFor({ state: "detached" })
  assert.equal(await focused(), "select-trigger")
  assert.equal(await model("select"), "Beta")
})

test("combobox: typing filters, the list matches the control, the arrows and Enter pick, Escape closes and keeps focus in the input", async () => {
  const input = probe("combobox").locator("[data-slot=combobox-input]")
  await input.focus()
  await page.keyboard.type("ke")
  const list = page.locator("[data-slot=combobox-content][data-open]")
  await list.waitFor()
  assert.deepEqual(await list.locator("[data-slot=combobox-item]:not([hidden])").allTextContents(), ["Kenji"])
  const frame = await probe("combobox").locator("[data-slot=combobox-control]").boundingBox()
  await list.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)))
  const popup = await list.boundingBox()
  assert.deepEqual([Math.round(popup.x), Math.round(popup.width)], [Math.round(frame.x), Math.round(frame.width)], "the list is as wide as the control")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  assert.equal(await model("combobox"), "kenji")
  assert.equal(await input.inputValue(), "Kenji")
  await page.keyboard.press("ArrowDown")
  await list.waitFor()
  await page.keyboard.press("Escape")
  await list.waitFor({ state: "detached" })
  assert.equal(await focused(), "combobox-input")
})

test("combobox multiple: Enter adds a chip, the create item emits create, the remove button drops a chip", async () => {
  const control = probe("combobox-multiple")
  const input = control.locator("[data-slot=combobox-input]")
  await input.focus()
  await page.keyboard.type("doc")
  await page.locator("[data-slot=combobox-content][data-open]").waitFor()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  assert.deepEqual(await model("combobox-multiple"), ["bug", "docs"])
  assert.deepEqual(await control.locator("[data-slot=combobox-chip-label]").allTextContents(), ["bug", "docs"])
  await input.fill("")
  await page.keyboard.type("infra")
  const create = page.locator("[data-slot=combobox-create]")
  await create.waitFor()
  await create.click()
  assert.deepEqual(await model("combobox-created"), ["infra"])
  await control.getByRole("button", { name: "Remove bug" }).click()
  assert.deepEqual(await model("combobox-multiple"), ["docs"])
})

test("switch and checkbox: Space toggles the value", async () => {
  await probe("switch").locator("[data-slot=switch]").focus()
  await page.keyboard.press("Space")
  assert.equal(await model("switch"), true)
  await probe("checkbox").locator("[data-slot=checkbox]").focus()
  await page.keyboard.press("Space")
  assert.equal(await model("checkbox"), true)
  await page.keyboard.press("Space")
  assert.equal(await model("checkbox"), false)
})

test("radio group: the arrows move the choice", async () => {
  await probe("radio-group").getByRole("radio", { name: "Hobby" }).focus()
  await page.keyboard.press("ArrowDown")
  assert.equal(await model("radio-group"), "pro")
  await page.keyboard.press("ArrowDown")
  assert.equal(await model("radio-group"), "team")
  await page.keyboard.press("ArrowUp")
  assert.equal(await model("radio-group"), "pro")
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-checked")), "true")
})

test("popover: Enter opens and moves focus in, Escape closes and returns focus to the trigger", async () => {
  const trigger = probe("popover").locator("[data-slot=popover-trigger]")
  await trigger.focus()
  await page.keyboard.press("Enter")
  await page.locator("[data-slot=popover-content][data-open]").waitFor()
  assert.equal(await model("popover"), true)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Probe popover field")
  await page.keyboard.press("Escape")
  await page.locator("[data-slot=popover-content]").waitFor({ state: "detached" })
  assert.equal(await model("popover"), false)
  assert.equal(await focused(), "popover-trigger")
})

test("calendar: the arrows move the focused day and Enter picks it", async () => {
  await probe("calendar").locator("[data-slot=calendar-day][data-selected]").focus()
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  assert.equal(await model("calendar"), "2026-11-18")
})

test("date and time inputs: typing fills the segments and sets the value", async () => {
  await probe("date-input").locator("[data-slot=date-input-segment]").first().focus()
  await page.keyboard.type("11022026")
  assert.equal(await model("date-input"), "2026-11-02")
  await probe("time-input").locator("[data-slot=time-input-segment]").first().focus()
  await page.keyboard.type("0930")
  assert.equal(await model("time-input"), "09:30")
})

test("number input: the arrows step inside min and max, and the buttons step too", async () => {
  const control = probe("number-input")
  await control.locator("[data-slot=number-input-control]").focus()
  await page.keyboard.press("ArrowUp")
  assert.equal(await model("number-input"), 3)
  for (let step = 0; step < 4; step++) await page.keyboard.press("ArrowUp")
  assert.equal(await model("number-input"), 5)
  await control.getByRole("button", { name: "Decrease" }).click()
  assert.equal(await model("number-input"), 4)
})

test("tags input: Enter and the delimiter add a tag, Backspace in the empty input removes the last one", async () => {
  const input = probe("tags-input").locator("[data-slot=tags-input-input]")
  await input.focus()
  await page.keyboard.type("two")
  await page.keyboard.press("Enter")
  await page.keyboard.type("three,")
  assert.deepEqual(await model("tags-input"), ["one", "two", "three"])
  await page.keyboard.press("Backspace")
  assert.deepEqual(await model("tags-input"), ["one", "two"])
  assert.equal(await focused(), "tags-input-input")
})

test("select keeps typed values distinct and submits their original text", async () => {
  const form = probe("typed-select")
  const trigger = form.locator("[data-slot=select-trigger]")
  const number = page.getByRole("option", { name: "Number", exact: true })
  const text = page.getByRole("option", { name: "Text", exact: true })
  await trigger.click()
  assert.notEqual(await number.getAttribute("id"), await text.getAttribute("id"))
  await number.click()
  assert.equal(await model("typed-select"), 1)
  assert.deepEqual(await form.evaluate(el => new FormData(el).getAll("choice")), ["1"])
  await trigger.click()
  await text.click()
  assert.equal(await model("typed-select"), "1")
  assert.deepEqual(await form.evaluate(el => new FormData(el).getAll("choice")), ["1"])
})

test("combobox shows loaded and slotted labels before a choice is made", async () => {
  const labels = probe("combobox-labels")
  const input = labels.getByRole("combobox", { name: "Loaded label" })
  await labels.getByRole("button", { name: "Load options" }).click()
  assert.equal(await input.inputValue(), "Alphabet")
  assert.equal(await labels.getByRole("combobox", { name: "Slotted label" }).inputValue(), "Alphabet")
  assert.equal(await labels.locator("[data-slot=combobox-chip-label]").innerText(), "Alphabet")
  await input.press("ArrowDown")
  await page.getByRole("option", { name: "Alphabet" }).waitFor()
  assert.equal(await page.locator("[data-slot=combobox-content][data-open]").count(), 1)
  await input.press("Escape")
  await page.locator("[data-slot=combobox-content][data-open]").waitFor({ state: "detached" })
})

test("radio group does not wrap when loop is false", async () => {
  await probe("radio-boundary").getByRole("radio", { name: "a", exact: true }).press("ArrowUp")
  assert.equal(await model("radio-boundary"), "a")
})

test("checkbox keeps external and local descriptions", async () => {
  const field = probe("checkbox-description")
  assert.equal(await field.getByRole("checkbox").first().getAttribute("aria-describedby"), "terms-error")
  const descriptionId = await field.locator("[data-slot=checkbox-description]").getAttribute("id")
  assert.ok(descriptionId)
  assert.equal(await field.getByRole("checkbox").last().getAttribute("aria-describedby"), `terms-error ${descriptionId}`)
})

test("tags input resets its chips and submitted values with the form", async () => {
  const form = probe("tags-reset")
  const input = form.locator("[data-slot=tags-input-input]")
  const submitted = () => form.evaluate(el => new FormData(el).getAll("tags"))
  await input.fill("second")
  await input.press("Enter")
  assert.deepEqual(await submitted(), ["first", "second"])
  await form.getByRole("button", { name: "Reset tags" }).click()
  await form.getByText("second", { exact: true }).waitFor({ state: "detached" })
  assert.equal(await form.getByText("first", { exact: true }).count(), 1)
  assert.deepEqual(await submitted(), ["first"])
})

test("no page errors while the parts run", () => {
  assert.deepEqual(errors, [])
})

const openers = {
  "select": page => page.locator("[data-case=select] [data-slot=select-trigger]").first().click(),
  "combobox": page => page.locator("[data-case=combobox] [data-slot=combobox-trigger]").last().click(),
  "popover": page => page.locator("[data-case=popover] [data-slot=button]").first().click(),
}

for (const theme of ["light", "dark"]) {
  test(`every example renders in ${theme}`, { timeout: 120_000 }, async () => {
    const view = await open(theme)
    await view.page.addStyleTag({ content: "*, ::before, ::after { animation: none !important; transition: none !important }" })
    const ids = await view.page.$$eval("[data-case]", nodes => nodes.map(node => node.dataset.case))
    assert.equal(ids.length, 11)
    for (const id of ids) {
      const box = view.page.locator(`[data-case="${id}"]`)
      assert.ok((await box.boundingBox()).height > 24, `${id} renders`)
      if (shots) await box.screenshot({ path: join(shots, `${id}-${theme}.png`), caret: "hide" })
      const opener = openers[id]
      if (!opener) continue
      await opener(view.page)
      const popup = view.page.locator("[data-open]:is([data-slot$=-content])")
      await popup.waitFor()
      if (shots) {
        const area = await box.boundingBox()
        const layer = await popup.boundingBox()
        const x = Math.min(area.x, layer.x) - 8
        const y = Math.min(area.y, layer.y) - 8
        await view.page.screenshot({
          path: join(shots, `${id}-open-${theme}.png`),
          caret: "hide",
          clip: { x, y, width: Math.max(area.x + area.width, layer.x + layer.width) + 8 - x, height: Math.max(area.y + area.height, layer.y + layer.height) + 8 - y },
        })
      }
      await view.page.keyboard.press("Escape")
      await popup.waitFor({ state: "detached" })
    }
    assert.deepEqual(view.errors, [])
    await view.context.close()
  })
}
