import { Miniflare } from "miniflare"
import { fileURLToPath } from "node:url"
import { rolldown } from "vite/rolldown"
import { expect, it } from "vitest"

it("keeps Workers JSON decodable over HTTP after a header rule rebuilds the response", async () => {
  const bundle = await rolldown({ input: fileURLToPath(new URL("./fixtures/compression-worker.ts", import.meta.url)), platform: "neutral" })
  const { output: [entry] } = await bundle.generate({ format: "esm" })
  await bundle.close()
  const worker = new Miniflare({ compatibilityDate: "2026-07-14", cf: false, modules: true, script: entry.code })
  try {
    const response = await fetch(await worker.ready, { headers: { "accept-encoding": "gzip" } })
    expect(response.status).toBe(200)
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await response.json()).toEqual({ body: "sync ".repeat(500) })
  }
  finally {
    await worker.dispose()
  }
})
