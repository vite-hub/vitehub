import assert from "node:assert/strict"

const part = (box, name) => `[data-slot="example-${box}"] [data-slot="pull-request-view-${name}"]`
const actions = box => `[data-slot="example-${box}"] [data-slot="pull-request-view-actions"] button`
const field = box => `[data-slot="example-${box}"] textarea`
const logged = (...lines) => page => page.waitForFunction(expected => document.querySelector('[data-slot="example-log"]').textContent === expected, lines.join(" | "))
const disabled = (page, box) => page.locator(actions(box)).evaluateAll(buttons => buttons.map(button => button.disabled))
const focused = page => page.evaluate(() => document.activeElement?.textContent.trim())
const text = async (page, selector) => (await page.textContent(selector)).trim()
const rows = (page, box) => page.locator(part(box, "check")).count()

const approved = 'full submit {"event":"approve","body":""}'
const typed = 'full summary "  Reads well.  "'
const changes = 'full submit {"event":"request_changes","body":"Reads well."}'
const second = 'full summary "Second"'
const commented = 'full submit {"event":"comment","body":"Second"}'
const third = 'full summary "Third"'
const requested = 'full submit {"event":"request_changes","body":"Third"}'
const opened = 'full open {"target":"diff"}'
const changed = 'controlled summary "Changed"'
const kept = 'controlled submit {"event":"comment","body":"Kept"}'
const waiting = 'pending submit {"event":"comment","body":""}'

const named = steps => steps.map(({ name, run }) => ({
  name,
  run: async (page) => {
    try {
      await run(page)
    } catch (error) {
      const where = new URL(page.url()).searchParams
      throw new Error(`${where.get("framework")} (${where.get("mode")}) failed at "${name}": ${error.message}`, { cause: error })
    }
  },
}))

export default named([
  {
    name: "an empty summary leaves only Approve on",
    run: async (page) => {
      assert.deepEqual(await disabled(page, "full"), [true, true, false])
      await page.click(actions("full") + ":nth-child(3)")
      await logged(approved)(page)
    },
  },
  {
    name: "typing a summary turns Comment and Request changes on",
    run: async (page) => {
      await page.fill(field("full"), "  Reads well.  ")
      await logged(approved, typed)(page)
      assert.deepEqual(await disabled(page, "full"), [false, false, false])
    },
  },
  {
    name: "Request changes sends the trimmed summary and empties an uncontrolled box",
    run: async (page) => {
      await page.click(actions("full") + ":nth-child(2)")
      await logged(approved, typed, changes)(page)
      await page.waitForFunction(selector => document.querySelector(selector).value === "", field("full"))
      assert.deepEqual(await disabled(page, "full"), [true, true, false])
    },
  },
  {
    name: "Tab reaches Comment, and Enter sends it",
    run: async (page) => {
      await page.fill(field("full"), "Second")
      await page.focus(field("full"))
      await page.keyboard.press("Tab")
      assert.equal(await focused(page), "Comment")
      await page.keyboard.press("Tab")
      assert.equal(await focused(page), "Request changes")
      await page.keyboard.press("Shift+Tab")
      await page.keyboard.press("Enter")
      await logged(approved, typed, changes, second, commented)(page)
    },
  },
  {
    name: "Space sends Request changes",
    run: async (page) => {
      await page.fill(field("full"), "Third")
      await page.focus(actions("full") + ":nth-child(2)")
      await page.keyboard.press("Space")
      await logged(approved, typed, changes, second, commented, third, requested)(page)
    },
  },
  {
    name: "the counts open the diff, by click and by Enter",
    run: async (page) => {
      await page.click(part("full", "stats"))
      await page.focus(part("full", "stats"))
      await page.keyboard.press("Enter")
      await logged(approved, typed, changes, second, commented, third, requested, opened, opened)(page)
    },
  },
  {
    name: "the checks open on click, show three and fold the rest",
    run: async (page) => {
      const toggle = part("full", "checks-toggle")
      assert.equal(await page.getAttribute(toggle, "aria-expanded"), "false")
      assert.equal(await rows(page, "full"), 0)
      await page.click(toggle)
      assert.equal(await page.getAttribute(toggle, "aria-expanded"), "true")
      assert.equal(await rows(page, "full"), 3)
      assert.equal(await text(page, part("full", "checks-more")), "Show 5 more")
      await page.click(part("full", "checks-more"))
      assert.equal(await rows(page, "full"), 8)
      assert.equal(await text(page, part("full", "checks-more")), "Show fewer")
      await page.click(part("full", "checks-more"))
      assert.equal(await rows(page, "full"), 3)
    },
  },
  {
    name: "the checks close and open again from the keyboard",
    run: async (page) => {
      const toggle = part("full", "checks-toggle")
      await page.focus(toggle)
      await page.keyboard.press("Enter")
      assert.equal(await page.getAttribute(toggle, "aria-expanded"), "false")
      assert.equal(await rows(page, "full"), 0)
      await page.keyboard.press("Space")
      assert.equal(await page.getAttribute(toggle, "aria-expanded"), "true")
      assert.equal(await rows(page, "full"), 3)
    },
  },
  {
    name: "a controlled summary keeps its value and still sends it",
    run: async (page) => {
      assert.deepEqual(await disabled(page, "controlled"), [false, false, false])
      await page.fill(field("controlled"), "Changed")
      await logged(approved, typed, changes, second, commented, third, requested, opened, opened, changed)(page)
      assert.equal(await page.inputValue(field("controlled")), "Kept")
      await page.click(actions("controlled") + ":nth-child(1)")
      await logged(approved, typed, changes, second, commented, third, requested, opened, opened, changed, kept)(page)
      assert.equal(await page.inputValue(field("controlled")), "Kept")
    },
  },
  {
    name: "pending comments stand in for a summary, and an uncontrolled box empties",
    run: async (page) => {
      assert.deepEqual(await disabled(page, "pending"), [false, false, false])
      await page.click(actions("pending") + ":nth-child(1)")
      await logged(approved, typed, changes, second, commented, third, requested, opened, opened, changed, kept, waiting)(page)
      await page.waitForFunction(selector => document.querySelector(selector).value === "", field("pending"))
    },
  },
  {
    name: "busy locks the form and shows the custom labels",
    run: async (page) => {
      assert.deepEqual(await disabled(page, "busy"), [true, true, true])
      assert.equal(await page.locator(field("busy")).isDisabled(), true)
      assert.equal(await page.inputValue(field("busy")), "Typed")
      assert.equal(await page.getAttribute(field("busy"), "aria-label"), "Notes")
      assert.equal(await page.getAttribute(field("busy"), "placeholder"), "Write here")
      assert.deepEqual((await page.locator(actions("busy")).allTextContents()).map(text => text.trim()), ["Say something", "Ask for changes", "Accept"])
      assert.equal(await text(page, part("busy", "review-head")), "Verdict")
    },
  },
  {
    name: "loading shows the skeleton in place of the pull request",
    run: async (page) => {
      const root = '[data-slot="example-loading"] [data-slot="pull-request-view"]'
      assert.equal(await page.getAttribute(root, "aria-busy"), "true")
      assert.equal(await page.locator(part("loading", "skeleton") + ' [data-slot="skeleton"]').count(), 5)
      assert.equal(await page.locator(part("loading", "head")).count(), 0)
    },
  },
  {
    name: "the checks summary says what the data says",
    run: async (page) => {
      const label = (box) => text(page, `[data-slot="example-${box}"] [data-slot="pull-request-view-checks"] > :first-child span`)
      assert.equal(await label("full"), "1 of 8 checks failed")
      assert.equal(await label("draft"), "Checks are running")
      assert.equal(await label("merged"), "12 checks passed")
      assert.equal(await label("closed"), "Checks failed")
      assert.equal(await label("both"), "Checks are running")
      assert.equal(await label("unknown"), "Checks have no state yet")
      assert.equal(await label("skipped-list"), "1 check skipped")
      assert.equal(await label("mixed-list"), "1 check passed, 1 check skipped")
      assert.equal(await label("unknown-list"), "Checks have no state yet")
      assert.equal(await label("hostile-list"), "Checks have no state yet")
      assert.equal(await page.getAttribute(`[data-slot="example-merged"] [data-slot="pull-request-view-checks"]`, "data-checks"), "success")
    },
  },
  {
    name: "a binding that starts undefined keeps the draft after Approve",
    run: async (page) => {
      const value = '[data-slot="example-bound-value"]'
      assert.equal(await text(page, value), "unset")
      await page.fill(field("bound"), "Hello")
      await page.waitForFunction(selector => document.querySelector(selector).textContent === "Hello", value)
      await page.click(actions("bound") + ":nth-child(3)")
      assert.equal(await text(page, value), "Hello")
      assert.equal(await page.inputValue(field("bound")), "Hello")
    },
  },
  {
    name: "a binding that starts with text keeps it after Approve",
    run: async (page) => {
      await page.fill(field("owned"), "Mine")
      await page.click(actions("owned") + ":nth-child(3)")
      await page.waitForTimeout(300)
      assert.equal(await page.inputValue(field("owned")), "Mine")
    },
  },
  {
    name: "a name from data does not pick up an object method",
    run: async (page) => {
      assert.equal(await page.locator(part("hostile", "state")).count(), 0)
      assert.equal(await page.locator(part("hostile", "merge")).count(), 0)
      assert.equal(await page.locator(part("hostile", "reviewer-state")).count(), 0)
      assert.equal(await text(page, part("hostile", "checks-toggle")), "Checks have no state yet")
      await page.click(part("hostile", "checks-toggle"))
      assert.equal(await text(page, part("hostile", "check-state")), "Unknown")
    },
  },
])
