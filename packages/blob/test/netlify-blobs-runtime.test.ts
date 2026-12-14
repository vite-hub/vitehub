import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@vite-hub/internal/arrays", () => ({
  toArray: (value: unknown) => Array.isArray(value) ? value : [value],
}))

afterEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("Netlify Blobs runtime", () => {
  it.each([true, false])("requests fresh reads when the uncached edge is available: %s", async (uncached) => {
    vi.stubGlobal("netlifyBlobsContext", btoa(JSON.stringify({
      edgeURL: "https://cached.example.test",
      siteID: "site-id",
      token: "secret",
      uncachedEdgeURL: uncached ? "https://uncached.example.test" : undefined,
    })))
    const fetchMock = vi.fn<typeof fetch>(async input => new Response(new URL(input.toString()).hostname, {
      headers: { "content-type": "text/plain" },
    }))
    vi.stubGlobal("fetch", fetchMock)

    const { createDriver } = await import("../src/drivers/netlify-blobs.ts")
    const driver = createDriver({ consistency: "eventual", driver: "netlify-blobs", name: "vitehub-blob" })
    expect(await (await driver.get("index.json"))?.text()).toBe("cached.example.test")
    expect(await (await driver.get("index.json", { fresh: true }))?.text()).toBe(uncached ? "uncached.example.test" : "cached.example.test")
  })

  it("preserves each external object's response type in concurrent bounded reads", async () => {
    vi.stubGlobal("netlifyBlobsContext", btoa(JSON.stringify({ edgeURL: "https://blobs.example.test", siteID: "site-id", token: "secret" })))
    const fetchMock = vi.fn<typeof fetch>(async input => new Response("data", {
      headers: { "content-type": input.toString().endsWith("/cover") ? "image/png" : "text/plain" },
    }))
    vi.stubGlobal("fetch", fetchMock)

    const { createDriver } = await import("../src/drivers/netlify-blobs.ts")
    const driver = createDriver({ driver: "netlify-blobs", name: "vitehub-blob" })
    const [cover, note] = await Promise.all([
      driver.getBounded!("cover", 4),
      driver.getBounded!("note", 4),
    ])

    expect(cover?.type).toBe("image/png")
    expect(note?.type).toBe("text/plain")
    expect(await cover?.text()).toBe("data")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("imports and constructs an explicit store without reading protected Deno env", async () => {
    const getEnvironmentVariable = vi.fn(() => {
      throw new Error("Requires env access")
    })
    vi.stubGlobal("Deno", { env: { get: getEnvironmentVariable } })

    const { getStore } = await import("@vite-hub/netlify-blobs-runtime")
    const store = getStore({ name: "vitehub-blob", siteID: "site-id", token: "secret" })

    expect(store).toBeDefined()
    expect(getEnvironmentVariable).not.toHaveBeenCalled()
  })

  it.each([
    {
      expectedSiteID: "explicit-site",
      expectedToken: "context-token",
      options: { siteID: "explicit-site" },
    },
    {
      expectedSiteID: "context-site",
      expectedToken: "explicit-token",
      options: { token: "explicit-token" },
    },
  ])("uses one resolved credential pair for real SDK and list requests", async ({ expectedSiteID, expectedToken, options }) => {
    const context = btoa(JSON.stringify({
      apiURL: "https://blobs.example.test",
      siteID: "context-site",
      token: "context-token",
    }))
    vi.stubGlobal("netlifyBlobsContext", context)
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => init?.method === "HEAD"
      ? new Response(null, { status: 404 })
      : new Response(JSON.stringify({ items: [], directories: [] }), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const { createDriver } = await import("../src/drivers/netlify-blobs.ts")
    const driver = createDriver({ driver: "netlify-blobs", name: "vitehub-blob", ...options })
    await driver.head("proof.txt")
    await driver.list()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [input, init] of fetchMock.mock.calls) {
      expect(new URL(input.toString()).pathname).toContain(`/${expectedSiteID}/site:vitehub-blob`)
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${expectedToken}`)
    }
  })

  it("uses one resolved credential pair for real deploy-scoped SDK and list requests", async () => {
    vi.stubGlobal("netlifyBlobsContext", btoa(JSON.stringify({
      apiURL: "https://blobs.example.test",
      deployID: "deployid",
      siteID: "context-site",
      token: "context-token",
    })))
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ items: [], directories: [] }), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const { createDriver } = await import("../src/drivers/netlify-blobs.ts")
    const driver = createDriver({
      deployScoped: true,
      driver: "netlify-blobs",
      name: "vitehub-blob",
      token: "explicit-token",
    })
    await driver.head("proof.txt")
    await driver.list()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [input, init] of fetchMock.mock.calls) {
      expect(new URL(input.toString()).pathname).toContain("/context-site/deploy:deployid:vitehub-blob")
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer explicit-token")
    }
  })

  it("keeps strong listing on the API endpoint when edge mode is inactive", async () => {
    vi.stubGlobal("netlifyBlobsContext", btoa(JSON.stringify({
      apiURL: "https://api.example.test",
      siteID: "context-site",
      token: "context-token",
      uncachedEdgeURL: "https://uncached.example.test",
    })))
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => init?.method === "HEAD"
      ? new Response(null, { status: 404 })
      : new Response(JSON.stringify({ items: [], directories: [] }), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const { createDriver } = await import("../src/drivers/netlify-blobs.ts")
    const driver = createDriver({ consistency: "strong", driver: "netlify-blobs", name: "vitehub-blob" })
    await driver.head("proof.txt")
    await driver.list()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [input] of fetchMock.mock.calls) {
      const url = new URL(input.toString())
      expect(url.origin).toBe("https://api.example.test")
      expect(url.pathname).toContain("/api/v1/blobs/context-site/site:vitehub-blob")
    }
  })
})
