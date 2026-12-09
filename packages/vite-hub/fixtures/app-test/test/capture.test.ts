import { H3 } from "h3"
import { beforeEach, expect, test } from "vitest"
import { blob } from "vite-hub/blob"
import { setupViteHubTest } from "vite-hub/test"

import capture from "../server/api/capture.post.ts"

const hub = setupViteHubTest()
const app = new H3().post("/api/capture", capture)
const png = new Uint8Array([137, 80, 78, 71])

beforeEach(async () => {
  await hub.reset()
})

function post(url: string) {
  return app.fetch(new Request("http://localhost/api/capture", {
    body: JSON.stringify({ url }),
    headers: { "content-type": "application/json" },
    method: "POST",
  }))
}

test("a scripted Browser run gives the route its result, and Blob keeps the bytes", async () => {
  hub.setBrowser("capture", ({ url }) => ({ image: png, title: url }))

  const response = await post("https://example.com/")

  expect(await response.json()).toEqual({ error: null, stored: "screenshots/example.com.png" })
  expect(hub.browserRuns).toEqual([{ browser: "capture", input: { url: "https://example.com/" } }])
  const [error, file] = await blob.get("screenshots/example.com.png")
  expect(error).toBeUndefined()
  expect(new Uint8Array(await file!.arrayBuffer())).toEqual(png)
})

test("a throw in the stand-in is BROWSER_RUN_FAILED, and no stand-in is BROWSER_UNAVAILABLE", async () => {
  expect(await (await post("https://example.com/")).json()).toEqual({ error: "BROWSER_UNAVAILABLE", stored: null })

  hub.setBrowser("capture", () => { throw new Error("page crashed") })
  expect(await (await post("https://example.com/")).json()).toEqual({ error: "BROWSER_RUN_FAILED", stored: null })
  expect(hub.browserRuns).toHaveLength(2)
  expect(await blob.list()).toMatchObject([undefined, { items: [] }])
})

test("reset() clears the runs and the stand-ins", async () => {
  expect(hub.browserRuns).toEqual([])
  expect(await (await post("https://example.com/")).json()).toEqual({ error: "BROWSER_UNAVAILABLE", stored: null })
})
