import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import vue from "@vitejs/plugin-vue"
import { chromium } from "playwright-core"
import { createServer } from "vite"
import { registrySourceStyles } from "../../registry/source-styles.ts"

const root = fileURLToPath(new URL("./ui-sdk/", import.meta.url))
const fakeWebContainer = join(root, "fake-web-container.ts")
const webContainerSource = fileURLToPath(new URL("../../../web-container/src/", import.meta.url))
const screenshots = process.env.UI_SDK_SCREENSHOTS
if (screenshots) mkdirSync(screenshots, { recursive: true })

const server = await createServer({
  configFile: false,
  logLevel: "warn",
  plugins: [
    registrySourceStyles(), vue(),
    {
      name: "no-nuxt-ui",
      enforce: "pre",
      resolveId: id => id.startsWith("@nuxt/ui/") ? `\0no-nuxt-ui:${id}` : undefined,
      load: id => id.startsWith("\0no-nuxt-ui:")
        ? `export default { name: "NoNuxtUI", setup() { throw new Error(${JSON.stringify(`A part rendered ${id.slice("\0no-nuxt-ui:".length)}`)}); } };`
        : undefined,
    },
    {
      name: "fake-web-container",
      enforce: "pre",
      resolveId(id, importer) {
        if (id === "@vite-hub/web-container") return fakeWebContainer
        if (id === "@vite-hub/web-container/vue") return join(webContainerSource, "vue.ts")
        if (id === "./index.ts" && importer?.startsWith(webContainerSource)) return fakeWebContainer
        return undefined
      },
    },
  ],
  root,
  server: { host: "127.0.0.1", port: 0 },
})
await server.listen()
const browser = await chromium.launch()
const base = server.resolvedUrls.local[0]
after(async () => {
  await browser.close()
  await server.close()
})

/** @type {import("playwright-core").Page} */
let page
const errors = []
before(async () => {
  const context = await browser.newContext({ viewport: { height: 900, width: 1280 } })
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin })
  page = await context.newPage()
  page.on("pageerror", error => errors.push(error.message))
  page.on("console", message => message.type() === "error" && errors.push(message.text()))
  await page.goto(base)
  await page.locator("[data-part-name=Workspace] .vh-workspace-run-state").waitFor()
  if (screenshots) await page.screenshot({ fullPage: true, path: join(screenshots, "ui-sdk.png") })
})

const part = name => page.locator(`[data-part-name="${name}"]`)
const events = () => page.evaluate(() => window.events)
const focused = () => page.evaluate(() => {
  const element = document.activeElement
  return element ? `${element.localName}${element.getAttribute("aria-label") ? ` "${element.getAttribute("aria-label")}"` : ""}` : ""
})

test("loads no Nuxt UI module and throws nothing", async () => {
  const modules = await page.evaluate(() => performance.getEntriesByType("resource").map(entry => entry.name))
  assert.deepEqual(modules.filter(name => name.includes("@nuxt/ui") || name.includes("@nuxt_ui")), [])
  assert.deepEqual(errors, [])
})

test("button icons follow the control size on both sides of the label", async () => {
  const sizes = await part("Button").getByRole("button").evaluateAll(buttons => buttons.map(button =>
    Array.from(button.querySelectorAll('svg[aria-hidden="true"]'), icon => [icon.getBoundingClientRect().width, icon.getBoundingClientRect().height])))
  assert.deepEqual(sizes, [14, 14, 16, 18].map(size => [[size, size], [size, size]]))
})

test("every seam icon draws its shapes", async () => {
  const empty = await page.evaluate(() => [...document.querySelectorAll("main svg[viewBox='0 0 24 24']")]
    .filter(svg => svg.childElementCount === 0 && svg.checkVisibility())
    .map(svg => svg.closest("[data-part-name]")?.getAttribute("data-part-name")))
  assert.deepEqual(empty, [])
})

test("CopyButton keeps its own data-slot over the ui-sdk Button slot and draws a ghost button", async () => {
  const copy = part("CopyButton").getByRole("button", { name: "Copy" })
  assert.equal(await copy.getAttribute("data-slot"), "copy-button")
  assert.equal(await copy.getAttribute("data-variant"), "ghost")
  const style = await copy.evaluate(element => getComputedStyle(element))
  assert.equal(style.borderTopWidth, "0px")
  assert.equal(style.backgroundColor, "rgba(0, 0, 0, 0)")
})

test("CopyButton copies with Enter", async () => {
  await part("CopyButton").getByRole("button", { name: "Copy" }).focus()
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => window.events.includes("copy"))
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "vitehub")
  assert.equal(await part("CopyButton").locator("[data-copied]").count(), 1)
})

test("CopyButton joins a field group: the corners that touch another control are square", async () => {
  const fieldGroups = part("CopyButton in a field group")
  const corners = await fieldGroups.locator("[data-orientation]").evaluateAll(groups => groups.map(group => [...group.children].map((button) => {
    const style = getComputedStyle(button)
    return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(radius => radius !== "0px")
  })))
  assert.deepEqual(corners, [
    [[true, false, false, true], [false, false, false, false], [false, true, true, false]],
    [[true, true, false, false], [false, false, false, false], [false, false, true, true]],
  ])
  await page.keyboard.press("Tab")
  for (const button of await fieldGroups.getByRole("button", { name: "Copy page" }).all()) {
    await button.focus()
    assert.equal(await button.evaluate(element => getComputedStyle(element).zIndex), "1")
  }
})

test("CopyButton keeps its corners and stacking in a spaced toolbar", async () => {
  const toolbar = part("CopyButton in a toolbar").getByRole("toolbar")
  assert.equal(await toolbar.getAttribute("data-orientation"), "horizontal")
  const button = toolbar.getByRole("button", { name: "Copy page" })
  await page.keyboard.press("Tab")
  await button.focus()
  const { corners, focusVisible, zIndex } = await button.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
      focusVisible: element.matches(":focus-visible"),
      zIndex: style.zIndex,
    }
  })
  assert.ok(corners.every(radius => radius === corners[0] && radius !== "0px"))
  assert.equal(focusVisible, true)
  assert.equal(zIndex, "auto")
})

test("FilterSearch types, submits with Enter, and clears with Escape and with its clear button", async () => {
  const input = part("FilterSearch").getByRole("textbox", { name: "Filter sessions" })
  assert.equal(await input.getAttribute("data-slot"), "filter-search-input")
  await input.focus()
  await page.keyboard.type("kv")
  assert.equal(await part("FilterSearch").locator("output").textContent(), "kv")
  await page.keyboard.press("Enter")
  assert.ok((await events()).includes("filter:submit:kv"))
  await page.keyboard.press("Escape")
  assert.equal(await input.inputValue(), "")
  await page.keyboard.type("blob")
  const clear = part("FilterSearch").getByRole("button", { name: "Clear" })
  await clear.click()
  assert.equal(await input.inputValue(), "")
  assert.equal(await clear.count(), 0)
})

test("PromptInput sends with Enter and offers its attachment button", async () => {
  const box = part("PromptInput").getByRole("textbox")
  await box.focus()
  await page.keyboard.type("Hello")
  await page.keyboard.press("Enter")
  assert.ok((await events()).includes("prompt:submit:Hello"))
  const attach = part("PromptInput").locator("button[aria-label='Add attachment']")
  assert.equal(await attach.getAttribute("data-slot"), "prompt-input-attach")
  assert.equal(await attach.getAttribute("data-variant"), "outline")
  assert.ok(await attach.locator("svg path").count())
})

test("AttachmentAction runs with Space", async () => {
  await part("Attachment").getByRole("button", { name: "Remove notes.txt" }).focus()
  await page.keyboard.press("Space")
  await page.keyboard.press("Enter")
  assert.deepEqual((await events()).filter(event => event === "attachment:remove"), ["attachment:remove", "attachment:remove"])
})

test("the image preview opens a dialog with Enter, traps Tab, and closes with Escape and with its button", async () => {
  const trigger = part("MessageParts").getByRole("button", { name: "Preview pixel.png" })
  assert.equal(await trigger.getAttribute("data-markdown-image"), "")
  await trigger.focus()
  await page.keyboard.press("Enter")
  const dialog = page.getByRole("dialog", { name: "pixel.png" })
  await dialog.waitFor()
  assert.equal(await dialog.getAttribute("data-markdown-image"), "")
  const inside = await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"))
  assert.ok(inside, `focus is on ${await focused()}, outside the dialog`)
  for (let step = 0; step < 4; step++) {
    await page.keyboard.press("Tab")
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")), `Tab left the dialog to ${await focused()}`)
  }
  await page.keyboard.press("Escape")
  await dialog.waitFor({ state: "hidden" })
  assert.equal(await focused(), "button \"Preview pixel.png\"")
  await page.keyboard.press("Enter")
  await dialog.waitFor()
  await dialog.getByRole("button", { name: "Close image preview" }).click()
  await dialog.waitFor({ state: "hidden" })
})

test("TraceRun and AgentSession draw their status and tab icons", async () => {
  assert.ok(await part("TraceRun").locator("svg path, svg circle").count())
  assert.ok(await part("AgentSession").locator("svg path, svg circle, svg rect").count())
})

test("CommentThread resolves with Enter", async () => {
  await part("CommentThread").getByRole("button", { name: "Resolve" }).focus()
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => window.events.includes("thread:resolve"))
})

test("CommentSelectionBar shows each hint in a ui-sdk tooltip on focus and comments with Enter", async () => {
  const comment = part("CommentSelectionBar").getByRole("button", { name: "Comment" })
  assert.equal(await comment.getAttribute("title"), null)
  await comment.focus()
  const tooltip = page.locator("[data-slot=tooltip-content]:popover-open")
  await tooltip.waitFor()
  assert.match(await tooltip.innerText(), /Comment on the selected text\s*C/)
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => window.events.includes("selection:comment"))
})

test("CommentPanel filters are a radio group that arrow keys move", async () => {
  const filters = part("CommentPanel").locator("[data-part=comment-panel-filter]")
  assert.ok(await filters.count() >= 2)
  await filters.nth(0).focus()
  await page.keyboard.press("ArrowRight")
  const second = filters.nth(1)
  assert.equal(await second.getAttribute("role"), "radio")
  assert.equal(await second.getAttribute("aria-checked"), "true")
  assert.equal(await second.evaluate(element => element === document.activeElement), true)
})

test("CommentToolbar and CommentList toggle their buttons", async () => {
  const mode = part("CommentList").getByRole("button", { name: "Comment mode" })
  await mode.focus()
  await page.keyboard.press("Enter")
  assert.equal(await mode.getAttribute("aria-pressed"), "true")
  assert.equal(await mode.getAttribute("data-variant"), "soft")
  const activePath = await mode.locator("svg path").getAttribute("d")
  assert.ok(activePath)
  await page.keyboard.press("Enter")
  assert.equal(await mode.getAttribute("aria-pressed"), "false")
  assert.notEqual(await mode.locator("svg path").getAttribute("d"), activePath)
  const scopes = part("CommentList").getByRole("group", { name: "Scope" })
  const off = scopes.getByRole("button", { name: "All pages" })
  assert.equal(await off.getAttribute("aria-pressed"), "false")
  await off.focus()
  await page.keyboard.press("Space")
  assert.equal(await off.getAttribute("aria-pressed"), "true")
})

test("the Chat scroll button shows above the end and scrolls back with Enter", async () => {
  const button = part("Chat").locator("[data-slot=message-scroller-button]")
  await part("Chat").locator("[data-slot=message-scroller-viewport]").first().evaluate(element => element.scrollTo({ top: 0 }))
  await page.waitForFunction(() => !document.querySelector("[data-part-name=Chat] [data-slot=message-scroller-button]")?.hidden)
  await button.focus()
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => document.querySelector("[data-part-name=Chat] [data-slot=message-scroller-button]")?.hidden)
})

test("ConnectPanel focuses its token field, which types and closes with Escape", async () => {
  await part("ConnectPanel").getByRole("button", { name: "Connect Vercel" }).click()
  const field = part("ConnectPanel").locator("input[type=password]")
  await field.waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("type")), "password")
  assert.equal(await field.evaluate(element => element.parentElement?.getAttribute("data-slot")), "input-group")
  await page.keyboard.type("token")
  assert.equal(await field.inputValue(), "token")
  assert.equal(await part("ConnectPanel").getByRole("button", { name: "Save" }).isEnabled(), true)
  await page.keyboard.press("Escape")
  await field.waitFor({ state: "detached" })
})

test("WorkspacePreview edits its path field", async () => {
  const field = part("WorkspacePreview").getByLabel("Preview path")
  await field.fill("/about")
  assert.equal(await field.inputValue(), "/about")
})

test("WorkspaceShell tabs move with the arrow keys and show their badge", async () => {
  const tabs = part("WorkspaceShell").getByRole("tab")
  assert.deepEqual(await tabs.allTextContents(), ["Console", "Messages2"])
  await tabs.first().click()
  assert.equal(await tabs.first().getAttribute("aria-selected"), "true")
  await page.keyboard.press("ArrowRight")
  assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true")
  assert.equal(await focused(), "button")
  assert.ok(await part("WorkspaceShell").locator("[data-tab=messages]:not([inert])").count())
  await page.keyboard.press("Home")
  assert.equal(await tabs.first().getAttribute("aria-selected"), "true")
})

test("WorkspaceBar: the sidebar opens and closes with the keyboard and a click outside", async () => {
  const bar = part("WorkspaceBar")
  const sidebar = bar.locator("aside#ui-sdk-sidebar")
  assert.equal(await sidebar.evaluate(element => element.inert), true)
  await bar.getByRole("button", { name: "Open the sidebar" }).focus()
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => document.activeElement?.textContent === "Introduction")
  const toggle = bar.getByRole("button", { name: "Close the sidebar" })
  assert.equal(await toggle.getAttribute("aria-expanded"), "true")
  assert.equal(await toggle.getAttribute("aria-controls"), "ui-sdk-sidebar")
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  assert.equal(await focused(), "button")
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Reset")
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open the sidebar")
  assert.equal(await sidebar.evaluate(element => element.inert), true)
  await bar.getByRole("button", { name: "Open the sidebar" }).click()
  await page.waitForFunction(() => document.activeElement?.textContent === "Introduction")
  await bar.locator("[data-outside]").click()
  await bar.getByRole("button", { name: "Open the sidebar" }).waitFor()
  assert.equal(await sidebar.evaluate(element => element.inert), true)
})

test("WorkspaceExamples: the arrow keys move, a letter jumps, and Enter picks", async () => {
  const bar = part("WorkspaceBar")
  await bar.getByRole("button", { name: "Example: Vue" }).focus()
  await page.keyboard.press("Enter")
  const menu = page.getByRole("menu")
  await menu.waitFor()
  assert.deepEqual(await menu.locator("[data-slot=menu-group-label]").allTextContents(), ["Source language", "Recipes"])
  assert.equal(await menu.getByRole("menuitemcheckbox", { name: /^Vue/ }).getAttribute("aria-checked"), "true")
  const highlighted = () => page.evaluate(() => document.querySelector("[role=menu] [data-highlighted]")?.textContent ?? "")
  await page.keyboard.press("ArrowDown")
  assert.match(await highlighted(), /React/)
  await page.keyboard.type("p")
  assert.match(await highlighted(), /Plurals/)
  await page.keyboard.press("Enter")
  await menu.waitFor({ state: "hidden" })
  await bar.getByRole("button", { name: "Example: Plurals" }).waitFor()
  assert.equal(await focused(), "button \"Example: Plurals\"")
  assert.ok((await events()).includes("examples:plurals"))
  await page.keyboard.press("Enter")
  await menu.waitFor()
  await page.keyboard.type("p")
  await page.keyboard.press("Enter")
  await menu.waitFor({ state: "hidden" })
  assert.equal((await events()).filter(event => event === "examples:plurals").length, 1)
})

test("Workspace: the examples menu and the More actions menu work with the keyboard", async () => {
  const container = part("Workspace")
  const trigger = container.getByRole("button", { name: "Example: KV" })
  await trigger.focus()
  await page.keyboard.press("Enter")
  const menu = page.getByRole("menu")
  await menu.waitFor()
  assert.deepEqual(await menu.getByRole("menuitemcheckbox").allTextContents(), ["KV", "Blob"])
  assert.equal(await menu.getByRole("menuitemcheckbox", { name: "KV" }).getAttribute("aria-checked"), "true")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await menu.waitFor({ state: "hidden" })
  await container.getByRole("button", { name: "Example: Blob" }).waitFor()
  const more = container.getByRole("button", { name: "More actions" })
  await more.focus()
  await page.keyboard.press("Enter")
  await menu.waitFor()
  await menu.getByRole("menuitem", { name: "Restart dev server" }).waitFor()
  await page.keyboard.press("Escape")
  await menu.waitFor({ state: "hidden" })
  assert.equal(await focused(), "button \"More actions\"")
  await container.locator(".cm-content").click()
  await page.keyboard.type("// edit")
  await container.getByRole("button", { name: "Example: Blob" }).click()
  await menu.waitFor()
  await menu.getByRole("menuitemcheckbox", { name: "KV" }).click()
  const dialog = page.getByRole("dialog", { name: "Open the KV example?" })
  await dialog.waitFor()
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")), `focus is on ${await focused()}, outside the dialog`)
  await page.keyboard.press("Escape")
  await dialog.waitFor({ state: "hidden" })
  await container.getByRole("button", { name: "Example: Blob" }).waitFor()
  await container.getByRole("button", { name: "Example: Blob" }).click()
  await menu.getByRole("menuitemcheckbox", { name: "KV" }).click()
  await dialog.getByRole("button", { name: "Replace files" }).click()
  await dialog.waitFor({ state: "hidden" })
  await container.getByRole("button", { name: "Example: KV" }).waitFor()
})
