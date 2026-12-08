import { createServer } from "node:http"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { ok, testCapabilities } from "./result.ts"

import { createBrowser } from "../src/client.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"
import { findChromiumExecutable, localBrowser } from "../src/drivers/local.ts"
import { defineBrowser, executeBrowserDefinition } from "../src/runtime.ts"

import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import type { BrowserDriver } from "../src/types.ts"

const markerExtension = join(import.meta.dirname, "fixtures", "marker-extension")

function fakeDriver(extensions: boolean, loaded?: boolean) {
  const close = vi.fn()
  const open = vi.fn<BrowserDriver["open"]>(async () => ({ close, connection: undefined, features: loaded === undefined ? undefined : { extensions: loaded }, id: "fake" }))
  const driver: BrowserDriver = { capabilities: testCapabilities({ extensions, liveHandoff: false }), features: { extensions, liveHandoff: false }, isolation: "provider", name: "fake", open }
  return { close, driver, open }
}

describe("Browser extensions", () => {
  it("fails before it connects when the CDP driver cannot load the extensions", async () => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    try {
      await expect(ok(createBrowser({ driver: cdpBrowser({ url: "http://127.0.0.1:1" }) }).open({ extensions: { paths: [markerExtension] } })))
        .rejects.toMatchObject({
          code: "BROWSER_OPERATION_UNSUPPORTED",
          data: { operation: "extensions", reason: expect.stringContaining("required: false") },
        })
      expect(fetch).not.toHaveBeenCalled()
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("opens without the extensions when they are not required", async () => {
    const { driver, open } = fakeDriver(false)
    const session = await ok(createBrowser({ driver }).open({ extensions: { paths: [markerExtension], required: false } }))

    expect(open).toHaveBeenCalledWith({ idleTimeoutMs: undefined })
    expect(session.inspect().features).toEqual({ extensions: false, liveHandoff: false })
  })

  it("passes the extensions to a driver that can load them", async () => {
    const { driver, open } = fakeDriver(true, true)
    const browser = createBrowser({ driver })

    const loaded = await ok(browser.open({ extensions: { paths: [markerExtension] } }))
    const plain = await ok(browser.open())

    expect(open).toHaveBeenNthCalledWith(1, { extensions: { paths: [markerExtension] }, idleTimeoutMs: undefined })
    expect(loaded.inspect().features.extensions).toBe(true)
    expect(plain.inspect().features.extensions).toBe(false)
  })

  it.each([undefined, false])("requires explicit session confirmation, not %s", async (loaded) => {
    const { close, driver } = fakeDriver(true, loaded)
    const browser = createBrowser({ driver })
    const paths = [markerExtension]

    await expect(ok(browser.open({ extensions: { paths } }))).rejects.toMatchObject({ code: "BROWSER_OPERATION_UNSUPPORTED" })
    expect(close).toHaveBeenCalledOnce()

    const optional = await ok(browser.open({ extensions: { paths, required: false } }))
    expect(optional.inspect().features.extensions).toBe(false)
    expect(close).toHaveBeenCalledOnce()
    await optional.close()
  })

  it("rejects invalid extensions before the driver opens", async () => {
    const { driver, open } = fakeDriver(true)

    await expect(ok(createBrowser({ driver }).open({ extensions: { paths: "./extension" } as never }))).rejects.toMatchObject({
      code: "BROWSER_EXTENSIONS_INVALID",
    })
    expect(open).not.toHaveBeenCalled()
  })
})

describe.skipIf(!findChromiumExecutable(process.env, { extensions: true }))("Browser extensions in local Chromium", () => {
  let server: Server
  let url: string

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" })
      response.end("<!doctype html><title>Extension page</title>")
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  })

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
  })

  const marker = defineBrowser({
    extensions: { paths: [markerExtension], required: false },
    run: async (input: { url: string }, { browser }) => {
      const session = await ok(browser.open())
      await session.page.goto(input.url)
      return {
        extensions: session.inspect().features.extensions,
        marker: await session.page.evaluate("document.documentElement.dataset.extension ?? null"),
      }
    },
  })

  it("loads an unpacked extension that the page sees", async () => {
    const result = await executeBrowserDefinition(marker, { url }, {
      client: createBrowser({ driver: localBrowser({ sandbox: false, startupTimeout: "45s" }) }),
    })

    expect(result).toEqual({ extensions: true, marker: "loaded" })
  }, 60_000)

  it("opens a remote CDP session without the extensions when they are not required", async () => {
    const chromium = await localBrowser({ sandbox: false, startupTimeout: "45s" }).open()
    try {
      const result = await executeBrowserDefinition(marker, { url }, {
        client: createBrowser({ driver: cdpBrowser({ url: chromium.connection.endpoint }) }),
      })

      expect(result).toEqual({ extensions: false, marker: null })
    }
    finally {
      await chromium.close()
    }
  }, 60_000)
})
