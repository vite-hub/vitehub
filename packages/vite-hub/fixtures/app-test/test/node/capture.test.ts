import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { H3 } from "h3"
import { blob } from "vite-hub/blob"
import { setupViteHubTest } from "vite-hub/test"

import capture from "../../server/api/capture.post.ts"

// The Browser and Blob app test of ../capture.test.ts, with `node --import vite-hub/test/register --test`.
const hub = setupViteHubTest()
const app = new H3().post("/api/capture", capture)

beforeEach(async () => {
  await hub.reset()
})

test("a scripted Browser run gives the route its result, and Blob keeps the bytes", async () => {
  hub.setBrowser("capture", ({ url }) => ({ image: new Uint8Array([1, 2, 3]), title: url }))

  const response = await app.fetch(new Request("http://localhost/api/capture", {
    body: JSON.stringify({ url: "https://example.com/" }),
    headers: { "content-type": "application/json" },
    method: "POST",
  }))

  assert.deepEqual(await response.json(), { error: null, stored: "screenshots/example.com.png" })
  assert.deepEqual(hub.browserRuns, [{ browser: "capture", input: { url: "https://example.com/" } }])
  const [, file] = await blob.get("screenshots/example.com.png")
  assert.deepEqual(new Uint8Array(await file!.arrayBuffer()), new Uint8Array([1, 2, 3]))
})
