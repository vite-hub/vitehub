import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright-core"

const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:3087"

test("Export HTML saves a styled, offline copy of the current Console page", async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ colorScheme: "dark" })
    await page.goto(`${origin}/_vitehub/comments`)
    const table = page.locator("table").first()
    await table.waitFor()
    const rows = await table.innerText()
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    await page.locator(".vitehub-console").evaluate(async root => {
      root.insertAdjacentHTML("beforeend", `<input type="password" value="private-password">
        <span class="max-sm:hidden">Desktop status</span><span class="sm:hidden">private-mobile</span>
        <div data-export-omit data-slot="prompt-input-attachments">
          <img alt="private-upload.gif" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
          <span>private-upload.gif</span>
        </div>
        <textarea>private-draft</textarea><span hidden>private-hidden</span>
        <a href="/?token=private-token" onclick="alert(1)">Café ✓</a>
        <script type="application/json">"private-state"</script>`)
      await root.querySelector('[data-slot="prompt-input-attachments"] img').decode()
    })
    await page.getByLabel("Preferences", { exact: true }).click()
    const pending = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: "Export HTML" }).click()
    const download = await pending
    assert.equal(download.suggestedFilename(), "vitehub-console.html")
    const path = `${await download.path()}.html`
    await download.saveAs(path)
    assert.doesNotMatch(await readFile(path, "utf8"), /R0lGODlhAQABAIAAAAAAAP|private-(upload|mobile|password|draft|hidden|token|state)/)
    const offline = await browser.newPage({ offline: true, colorScheme: "light" })
    const requests = []
    offline.on("request", request => {
      if (/^https?:/.test(request.url())) requests.push(request.url())
    })
    await offline.goto(pathToFileURL(path).href)
    assert.equal(await offline.locator("table").first().innerText(), rows)
    assert.equal(await offline.evaluate(() => getComputedStyle(document.body).backgroundColor), background)
    assert.equal(await offline.locator("script, [onclick], a[href], [role=menu]").count(), 0)
    assert.equal(await offline.getByText("Café ✓").count(), 1)
    assert.equal(await offline.locator("textarea:not([inert]), button:not([inert])").count(), 0)
    await offline.setViewportSize({ width: 390, height: 844 })
    assert.ok(await offline.getByText("Desktop status").isVisible())
    assert.deepEqual(requests, [])
  } finally {
    await browser.close()
  }
})
