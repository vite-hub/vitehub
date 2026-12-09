import { createServer } from "node:http"
import { once } from "node:events"

import { describe, expect, it } from "vitest"

import { createBrowser } from "../src/client.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"
import { findChromiumExecutable, localBrowser } from "../src/drivers/local.ts"
import { defineBrowser } from "../src/runtime.ts"

const unreachable = () => createBrowser({ driver: cdpBrowser({ url: "http://127.0.0.1:1" }) })

describe("createBrowser().run()", () => {
  it("returns the value of run and passes the input", async () => {
    const echo = defineBrowser({ run: async (input: { url: string }) => ({ seen: input.url }) })

    expect(await unreachable().run(echo, { url: "https://example.com/" })).toEqual([undefined, { seen: "https://example.com/" }])
  })

  it("returns BROWSER_RUN_FAILED with the error in cause", async () => {
    const failure = new Error("page crashed")
    const failing = defineBrowser({ run: async () => { throw failure } })

    const [error, data] = await unreachable().run(failing)

    expect(data).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_RUN_FAILED", cause: failure, message: expect.stringContaining("The Browser Definition failed.") })
  })

  it("opens sessions with the driver of the client", async () => {
    const opening = defineBrowser({
      run: async (_input: undefined, { browser }) => {
        const [error] = await browser.open()
        throw error
      },
    })

    const [error] = await unreachable().run(opening)

    expect(error?.cause).toMatchObject({ code: "BROWSER_SESSION_FAILED" })
  })

  it("refuses the unguarded content action in a public-network Definition", async () => {
    const definition = defineBrowser({
      network: "public",
      run: async (_input: undefined, { browser }) => await browser.content("https://example.com/"),
    })

    expect(await unreachable().run(definition)).toEqual([
      undefined,
      [expect.objectContaining({ code: "BROWSER_OPERATION_UNSUPPORTED" }), undefined],
    ])
  })
})

describe.skipIf(!findChromiumExecutable())("createBrowser().run() with a local Chromium", () => {
  it("runs the pages and the content of a Definition, then closes its sessions", async () => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "text/html")
      response.end("<!doctype html><title>Fixture</title><h1>Local page</h1>")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`
    const capture = defineBrowser({
      viewport: { width: 800, height: 600 },
      run: async (input: { url: string }, { browser }) => {
        const [openError, session] = await browser.open()
        if (openError) throw openError
        await session.page.goto(input.url)
        const [contentError, html] = await browser.content(input.url)
        if (contentError) throw contentError
        return { html, title: await session.page.title(), width: await session.page.evaluate("innerWidth") }
      },
    })
    try {
      const [error, result] = await createBrowser({ driver: localBrowser({ sandbox: false }) }).run(capture, { url })
      expect(error).toBeUndefined()
      expect(result).toEqual({ html: expect.stringContaining("Local page"), title: "Fixture", width: 800 })
    }
    finally {
      server.close()
    }
  }, 60_000)
})
