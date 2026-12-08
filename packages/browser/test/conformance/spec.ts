import { createServer } from "node:http"

import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ok } from "../result.ts"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { createBrowserActions } from "../../src/internal/browser-actions.ts"
import { defineBrowser, executeBrowserDefinition } from "../../src/runtime.ts"

import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import type { BrowserCapabilities } from "../../src/capabilities.ts"
import type { BrowserActionSource } from "../../src/internal/browser-actions.ts"
import type { PlaywrightBrowserConnection } from "../../src/internal/connections.ts"
import type { BrowserAction, BrowserClient, BrowserHandle, BrowserOpenOptions, BrowserPage, BrowserPageSession } from "../../src/types.ts"

export interface BrowserConformanceHost {
  driver: string
  capabilities: BrowserCapabilities
  client: () => Promise<BrowserClient<PlaywrightBrowserConnection>>
  connect: BrowserActionSource["connect"]
  open?: BrowserOpenOptions
  skip?: string
  teardown?: () => Promise<void>
}

const TEST_TIMEOUT = 120_000

const pages: Record<string, string> = {
  "/": `<!doctype html>
<html lang="en"><head><title>Conformance</title></head>
<body>
<h1>Conformance page</h1>
<p>Some <strong>bold</strong> text and a <a href="/next">next page</a>.</p>
<ul><li>One</li><li>Two</li></ul>
<a href="https://example.com/out">Out</a>
<button type="button">Go</button>
</body></html>`,
  "/form": `<!doctype html>
<html><head><title>Form</title></head><body>
<input id="name" type="text">
<button id="go" type="button" onclick="document.getElementById('out').textContent = 'clicked'">Go</button>
<p id="out"></p>
<select id="pick"><option value="a">A</option><option value="b">B</option></select>
<a id="link" href="/next" data-kind="nav">Next</a>
<button id="hover" type="button" onmouseover="document.getElementById('out').textContent = 'hovered'">Hover</button>
<div style="height:2400px"></div>
</body></html>`,
  "/init": `<!doctype html>
<html><head><title>Init</title><script>document.documentElement.dataset.seen = String(window.initRan === true)</script></head><body></body></html>`,
  "/late": `<!doctype html>
<html><head><title>Late</title></head><body>
<script>setTimeout(() => { const node = document.createElement("p"); node.id = "late"; node.textContent = "Arrived"; document.body.append(node) }, 300)</script>
</body></html>`,
}

function pngSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(view.getUint32(0)).toBe(0x89504E47)
  return { height: view.getUint32(20), width: view.getUint32(16) }
}

const actionCalls: Record<BrowserAction, (browser: BrowserHandle, url: string) => Promise<readonly [unknown, unknown]>> = {
  accessibilityTree: (browser, url) => browser.accessibilityTree(url),
  content: (browser, url) => browser.content(url),
  json: (browser, url) => browser.json({ prompt: "Read the title", url }),
  links: (browser, url) => browser.links(url),
  markdown: (browser, url) => browser.markdown(url),
  pdf: (browser, url) => browser.pdf(url),
  scrape: (browser, url) => browser.scrape({ elements: [{ selector: "h1" }], url }),
  screenshot: (browser, url) => browser.screenshot(url),
  snapshot: (browser, url) => browser.snapshot(url),
}

const allActions = Object.keys(actionCalls) as BrowserAction[]

export function defineBrowserConformance(host: BrowserConformanceHost): void {
  describe.skipIf(host.skip)(`browser conformance: ${host.driver}${host.skip ? ` (${host.skip})` : ""}`, { timeout: TEST_TIMEOUT }, () => {
    let server: Server
    let origin = ""
    const browser = createBrowserActions({ capabilities: host.capabilities, connect: host.connect })
    const withPage = <TResult>(run: (context: { page: BrowserPage, session: BrowserPageSession }) => Promise<TResult>, options: BrowserOpenOptions = {}) => {
      const definition = defineBrowser({
        async run(_input: undefined, { browser }) {
          const session = await ok(browser.open({ ...host.open, ...options }))
          return await run({ page: session.page, session })
        },
      })
      return host.client().then(client => executeBrowserDefinition(definition, undefined, { client }))
    }
    const supports = (action: BrowserAction) => host.capabilities.actions.includes(action)

    beforeAll(async () => {
      server = createServer((request, response) => {
        if (request.url === "/hang") return
        if (request.url === "/cookie") {
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
          response.end(`<!doctype html><title>Cookie</title><p id="cookie">${request.headers.cookie ?? ""}</p>`)
          return
        }
        const body = pages[request.url ?? "/"]
        response.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" })
        response.end(body ?? "Not found")
      })
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })
    afterAll(async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await host.teardown?.()
    })

    it("reports the capabilities of the driver", () => {
      expect(browser.capabilities).toBe(host.capabilities)
    })

    defineCapabilityConformance({
      capabilities: host.capabilities,
      facts: ["extensions", "fullChromium", "idleTimeout", "liveHandoff", "scale"],
      operations: {},
      primitive: "BROWSER",
    })

    for (const action of allActions) {
      it(`${supports(action) ? "runs" : "refuses"} the ${action} action`, async () => {
        const [error, data] = await actionCalls[action](browser, `${origin}/`)
        if (supports(action)) {
          expect(error).toBeUndefined()
          expect(data).toBeDefined()
          return
        }
        expect(data).toBeUndefined()
        expect(error).toMatchObject({
          code: "BROWSER_OPERATION_UNSUPPORTED",
          data: { driver: host.driver, operation: "actions", reason: expect.stringContaining(action) },
        })
      })
    }

    it.skipIf(!supports("content"))("returns the rendered HTML as content", async () => {
      const [error, html] = await browser.content(`${origin}/`)
      expect(error).toBeUndefined()
      expect(html).toContain("<h1>Conformance page</h1>")
    })

    it.skipIf(!supports("markdown"))("returns the page as Markdown", async () => {
      const [error, markdown] = await browser.markdown(`${origin}/`)
      expect(error).toBeUndefined()
      expect(markdown).toContain("# Conformance page")
      expect(markdown).toContain("**bold**")
      expect(markdown).toContain("[next page](")
      expect(markdown).toMatch(/^- One$/m)
    })

    it.skipIf(!supports("links"))("returns the absolute URLs of the links", async () => {
      const [error, links] = await browser.links(`${origin}/`)
      expect(error).toBeUndefined()
      expect(links).toEqual(expect.arrayContaining([`${origin}/next`, "https://example.com/out"]))
    })

    it.skipIf(!supports("screenshot"))("returns PNG bytes in the viewport size", async () => {
      const [error, png] = await browser.screenshot({ url: `${origin}/`, viewport: { height: 600, width: 800 } })
      expect(error).toBeUndefined()
      expect(png).toBeInstanceOf(Uint8Array)
      expect(pngSize(png!)).toEqual({ height: 600, width: 800 })
    })

    it.skipIf(!supports("screenshot"))("returns JPEG bytes when screenshotOptions asks for them", async () => {
      const [error, jpeg] = await browser.screenshot({ screenshotOptions: { quality: 50, type: "jpeg" }, url: `${origin}/` })
      expect(error).toBeUndefined()
      expect([jpeg?.[0], jpeg?.[1]]).toEqual([0xFF, 0xD8])
    })

    it.skipIf(!supports("pdf"))("returns PDF bytes", async () => {
      const [error, pdf] = await browser.pdf(`${origin}/`)
      expect(error).toBeUndefined()
      expect(new TextDecoder().decode(pdf?.subarray(0, 5))).toBe("%PDF-")
    })

    it.skipIf(!supports("scrape"))("returns the text, HTML and attributes of the scraped elements", async () => {
      const [error, scraped] = await browser.scrape({ elements: [{ selector: "h1" }, { selector: "li" }], url: `${origin}/` })
      expect(error).toBeUndefined()
      expect(scraped).toEqual([
        { results: [expect.objectContaining({ attributes: [], html: "Conformance page", text: "Conformance page" })], selector: "h1" },
        { results: [expect.objectContaining({ text: "One" }), expect.objectContaining({ text: "Two" })], selector: "li" },
      ])
      expect(scraped?.[0]?.results[0]).toEqual(expect.objectContaining({ height: expect.any(Number), left: expect.any(Number), top: expect.any(Number), width: expect.any(Number) }))
    })

    it.skipIf(!supports("snapshot"))("returns the HTML and a base64 screenshot as a snapshot", async () => {
      const [error, snapshot] = await browser.snapshot(`${origin}/`)
      expect(error).toBeUndefined()
      expect(snapshot?.content).toContain("<h1>Conformance page</h1>")
      pngSize(Uint8Array.from(atob(snapshot?.screenshot ?? ""), char => char.charCodeAt(0)))
    })

    it.skipIf(!supports("accessibilityTree"))("returns the accessibility tree of the page", async () => {
      const [error, tree] = await browser.accessibilityTree(`${origin}/`)
      expect(error).toBeUndefined()
      expect(JSON.stringify(tree)).toContain("Conformance page")
      expect(tree).toMatchObject({ role: expect.any(String) })
    })

    it.skipIf(!supports("content"))("waits for the selector in waitForSelector", async () => {
      const [error, html] = await browser.content({ url: `${origin}/late`, waitForSelector: { selector: "#late" } })
      expect(error).toBeUndefined()
      expect(html).toContain("Arrived")
    })

    it.skipIf(!supports("content"))("returns BROWSER_CONTENT_FAILED for a page that does not load", async () => {
      const [error, html] = await browser.content({ timeout: 2000, url: "http://127.0.0.1:9/" })
      expect(html).toBeUndefined()
      expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED" })
    })

    it("opens a page, loads a URL and reads the title, HTML and a script result", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/`)
      expect(await page.title()).toBe("Conformance")
      expect(await page.content()).toContain("<h1>Conformance page</h1>")
      expect(await page.evaluate("1 + 1")).toBe(2)
      expect(await page.evaluate((value: number) => value * 2, 21)).toBe(42)
    }))

    it("clicks, fills, counts and waits for elements, and presses keys", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/form`)
      expect(await page.locator("option").count()).toBe(2)
      await page.locator("#go").click()
      expect(await page.evaluate("document.getElementById('out').textContent")).toBe("clicked")
      await page.locator("#name").fill("Ada")
      expect(await page.locator("#name").inputValue()).toBe("Ada")
      await page.locator("#name").click()
      await page.press("!")
      expect(await page.locator("#name").inputValue()).toBe("Ada!")
      await page.goto(`${origin}/late`)
      await page.locator("#late").waitFor()
      expect(await page.locator("#late").count()).toBe(1)
    }))

    it("takes screenshots in the viewport size, in JPEG, and for the full page", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/form`)
      expect(pngSize(await page.screenshot())).toEqual({ height: 600, width: 800 })
      const jpeg = await page.screenshot({ quality: 50, type: "jpeg" })
      expect([jpeg[0], jpeg[1]]).toEqual([0xFF, 0xD8])
      expect(pngSize(await page.screenshot({ fullPage: true })).height).toBeGreaterThan(2400)
    }, { viewport: { height: 600, width: 800 } }))

    it.skipIf(!host.capabilities.scale)("scales a screenshot", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/form`)
      expect(pngSize(await page.screenshot({ scale: 0.5 }))).toEqual({ height: 300, width: 400 })
    }, { viewport: { height: 600, width: 800 } }))

    it("reads the URL and waits for the load after a click that navigates", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/form`)
      expect(await page.url()).toBe(`${origin}/form`)
      await page.locator("#link").click()
      await page.waitForLoad()
      expect(await page.url()).toBe(`${origin}/next`)
      expect(await page.evaluate("document.readyState")).toBe("complete")
    }))

    it("reads the text and attributes of an element", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/form`)
      expect(await page.locator("#link").text()).toBe("Next")
      expect(await page.locator("#link").attribute("data-kind")).toBe("nav")
      expect(await page.locator("#link").attribute("missing")).toBeNull()
    }))

    it("hovers an element and selects an option", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/form`)
      await page.locator("#hover").hover()
      expect(await page.locator("#out").text()).toBe("hovered")
      await page.locator("#pick").select("b")
      expect(await page.locator("#pick").inputValue()).toBe("b")
      await expect(page.locator("#pick").select("missing")).rejects.toBeInstanceOf(Error)
    }))

    it.skipIf(!supports("pdf"))("returns the page as PDF bytes", () => withPage(async ({ page }) => {
      await page.goto(`${origin}/`)
      expect(new TextDecoder().decode((await page.pdf()).subarray(0, 5))).toBe("%PDF-")
    }))

    it("reads the cookies that the page sends", () => withPage(async ({ page }) => {
      await page.setCookies([{ name: "consent", value: "yes", url: origin }])
      await page.goto(`${origin}/`)
      expect(await page.cookies()).toEqual([expect.objectContaining({ domain: "127.0.0.1", name: "consent", path: "/", value: "yes" })])
    }))

    it("sends a cookie from setCookies with the next request", () => withPage(async ({ page }) => {
      await page.setCookies([{ name: "consent", value: "yes", url: origin }])
      await page.goto(`${origin}/cookie`)
      expect(await page.evaluate("document.getElementById('cookie').textContent")).toBe("consent=yes")
    }))

    it("runs an init script before the scripts of the page", () => withPage(async ({ page }) => {
      await page.addInitScript(() => Object.assign(globalThis, { initRan: true }))
      await page.goto(`${origin}/init`)
      expect(await page.evaluate("document.documentElement.dataset.seen")).toBe("true")
    }))

    it("marks the page invalid after a goto timeout", () => withPage(async ({ page }) => {
      await expect(page.goto(`${origin}/hang`, { timeout: "500ms" })).rejects.toBeInstanceOf(Error)
      await expect(page.title()).rejects.toBeInstanceOf(Error)
    }))

    it("closes a session once, also for parallel and repeated calls", () => withPage(async ({ session }) => {
      await Promise.all([session.close(), session.close()])
      await session.close()
      expect(session.inspect().state).toBe("closed")
    }))

    it("inspects a session with the same fields on every driver", () => withPage(async ({ session }) => {
      const info = session.inspect()
      expect(Object.keys(info).sort()).toEqual(expect.arrayContaining(["driver", "features", "id", "state"]))
      expect(info).toMatchObject({
        features: { liveHandoff: expect.any(Boolean) },
        id: session.id,
        driver: host.driver,
        state: expect.any(String),
      })
    }))
  })
}
