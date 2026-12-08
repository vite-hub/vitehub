import { createServer } from "node:http"

import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ok } from "./result.ts"

import { createBrowser } from "../src/client.ts"
import { findChromiumExecutable, localBrowser } from "../src/drivers/local.ts"
import { defineBrowser, executeBrowserDefinition } from "../src/runtime.ts"

import type { AddressInfo } from "node:net"
import type { Server } from "node:http"

function jpegSize(bytes: Uint8Array) {
  expect([bytes[0], bytes[1]]).toEqual([0xFF, 0xD8])
  let offset = 2
  while (offset < bytes.length) {
    const marker = bytes[offset + 1]!
    const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { height: (bytes[offset + 5]! << 8) | bytes[offset + 6]!, width: (bytes[offset + 7]! << 8) | bytes[offset + 8]! }
    }
    offset += 2 + length
  }
  throw new Error("The JPEG has no frame header.")
}

function pngSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(view.getUint32(0)).toBe(0x89504E47)
  return { height: view.getUint32(20), width: view.getUint32(16) }
}

const page = `<!doctype html>
<html><head><script>document.documentElement.dataset.init = String(globalThis.consentSeen === true)</script>
<link rel="stylesheet" href="/page.css"></head>
<body><div class="cookie-banner">Accept cookies</div></body></html>`

describe.skipIf(!findChromiumExecutable())("Browser Definition pages in local Chromium", () => {
  let server: Server
  let url: string
  const requests: Array<{ cookie?: string, userAgent?: string }> = []

  beforeAll(async () => {
    server = createServer((request, response) => {
      requests.push({ cookie: request.headers.cookie, userAgent: request.headers["user-agent"] })
      if (request.url === "/page.css") {
        response.writeHead(200, { "content-type": "text/css" })
        response.end("body { margin: 0; height: 2400px }")
        return
      }
      if (request.url === "/quirks.css") {
        response.writeHead(200, { "content-type": "text/css" })
        response.end("html { height: 2400px; border-bottom: 100px solid red } body { margin: 0 }")
        return
      }
      response.writeHead(200, { "content-type": "text/html", "content-security-policy": "style-src 'self'" })
      response.end(request.url === "/quirks"
        ? '<html><head><link rel="stylesheet" href="/quirks.css"></head><body></body></html>'
        : page)
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  })

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
  })

  it("applies the viewport, user agent, cookies, init script and CSS, and takes screenshots", async () => {
    const capture = defineBrowser({
      viewport: { width: 1280, height: 800 },
      userAgent: "ScreenshotJob/1.0",
      run: async (input: { url: string }, { browser }) => {
        const { page } = await ok(browser.open())
        await page.setCookies([{ name: "consent", value: "yes", url: input.url }])
        const scripts = {
          init(value: boolean) {
            Object.assign(globalThis, { consentSeen: value })
          },
          double(value: number) {
            return value * 2
          },
        }
        await page.addInitScript(scripts.init, true)
        await page.goto(input.url)
        await page.addStyle(".cookie-banner { display: none }")
        return {
          banner: await page.evaluate("getComputedStyle(document.querySelector('.cookie-banner')).display"),
          doubled: await page.evaluate(scripts.double, 21),
          full: await page.screenshot({ type: "jpeg", quality: 80 }),
          fullPage: await page.screenshot({ fullPage: true }),
          init: await page.evaluate("document.documentElement.dataset.init"),
          small: await page.screenshot({ type: "jpeg", quality: 60, scale: 0.5 }),
          userAgent: await page.evaluate(() => navigator.userAgent),
        }
      },
    })

    const result = await executeBrowserDefinition(capture, { url }, {
      client: createBrowser({ driver: localBrowser({ sandbox: false, startupTimeout: "45s" }) }),
    })

    expect(result.init).toBe("true")
    expect(result.banner).toBe("none")
    expect(result.doubled).toBe(42)
    expect(result.userAgent).toBe("ScreenshotJob/1.0")
    expect(requests.at(-1)).toEqual({ cookie: "consent=yes", userAgent: "ScreenshotJob/1.0" })
    expect(jpegSize(result.full)).toEqual({ width: 1280, height: 800 })
    expect(jpegSize(result.small)).toEqual({ width: 640, height: 400 })
    expect(result.small.byteLength).toBeLessThan(result.full.byteLength)
    expect(pngSize(result.fullPage)).toEqual({ width: 1280, height: 2400 })
  }, 60_000)

  it("captures the document border in both full-page sizes in quirks mode", async () => {
    const capture = defineBrowser({
      viewport: { width: 1280, height: 800 },
      run: async (_input, { browser }) => {
        const { page } = await ok(browser.open())
        await page.goto(new URL("quirks", url).href)
        return {
          full: pngSize(await page.screenshot({ fullPage: true })),
          scaled: pngSize(await page.screenshot({ fullPage: true, scale: 0.5 })),
        }
      },
    })

    await expect(executeBrowserDefinition(capture, undefined, {
      client: createBrowser({ driver: localBrowser({ sandbox: false, startupTimeout: "45s" }) }),
    })).resolves.toEqual({ full: { width: 1280, height: 2500 }, scaled: { width: 640, height: 1250 } })
  }, 60_000)

  it("names the page error when an evaluated function throws", async () => {
    const failing = defineBrowser({
      run: async (_input, { browser }) => {
        const { page } = await ok(browser.open())
        await page.evaluate(() => {
          throw new Error("no banner")
        })
      },
    })

    await expect(executeBrowserDefinition(failing, undefined, {
      client: createBrowser({ driver: localBrowser({ sandbox: false, startupTimeout: "45s" }) }),
    })).rejects.toThrow("no banner")
  }, 60_000)
})
