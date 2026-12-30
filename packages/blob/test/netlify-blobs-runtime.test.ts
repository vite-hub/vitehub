import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@vite-hub/internal/arrays", () => ({
  toArray: (value: unknown) => Array.isArray(value) ? value : [value],
}))

afterEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function setupDriver(
  context: Record<string, unknown>,
  fetchImpl: typeof fetch,
  options: Record<string, unknown> = {},
) {
  vi.stubGlobal("netlifyBlobsContext", btoa(JSON.stringify(context)))
  const fetchMock = vi.fn<typeof fetch>(fetchImpl)
  vi.stubGlobal("fetch", fetchMock)
  const { createDriver } = await import("../src/drivers/netlify-blobs.ts")
  const driver = createDriver({ driver: "netlify-blobs", name: "vitehub-blob", ...options })
  return { driver, fetchMock }
}

const emptyListFetch: typeof fetch = async (_input, init) => init?.method === "HEAD"
  ? new Response(null, { status: 404 })
  : new Response(JSON.stringify({ items: [], directories: [] }), { status: 200 })

describe("Netlify Blobs runtime", () => {
  it.each([true, false])("requests fresh reads when the uncached edge is available: %s", async (uncached) => {
    const { driver } = await setupDriver(
      {
        edgeURL: "https://cached.example.test",
        siteID: "site-id",
        token: "secret",
        uncachedEdgeURL: uncached ? "https://uncached.example.test" : undefined,
      },
      async input => new Response(new URL(input.toString()).hostname, {
        headers: { "content-type": "text/plain" },
      }),
      { consistency: "eventual" },
    )
    expect(await (await driver.get("index.json"))?.text()).toBe("cached.example.test")
    expect(await (await driver.get("index.json", { fresh: true }))?.text()).toBe(uncached ? "uncached.example.test" : "cached.example.test")
  })

  it("preserves each external object's response type in concurrent bounded reads", async () => {
    const { driver, fetchMock } = await setupDriver(
      { edgeURL: "https://blobs.example.test", siteID: "site-id", token: "secret" },
      async input => new Response("data", {
        headers: { "content-type": input.toString().endsWith("/cover") ? "image/png" : "text/plain" },
      }),
    )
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
    const { driver, fetchMock } = await setupDriver(
      { apiURL: "https://blobs.example.test", siteID: "context-site", token: "context-token" },
      emptyListFetch,
      options,
    )
    await driver.head("proof.txt")
    await driver.list()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [input, init] of fetchMock.mock.calls) {
      expect(new URL(input.toString()).pathname).toContain(`/${expectedSiteID}/site:vitehub-blob`)
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${expectedToken}`)
    }
  })

  it("uses one resolved credential pair for real deploy-scoped SDK and list requests", async () => {
    const { driver, fetchMock } = await setupDriver(
      { apiURL: "https://blobs.example.test", deployID: "deployid", siteID: "context-site", token: "context-token" },
      async () => new Response(JSON.stringify({ items: [], directories: [] }), { status: 200 }),
      { deployScoped: true, token: "explicit-token" },
    )
    await driver.head("proof.txt")
    await driver.list()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [input, init] of fetchMock.mock.calls) {
      expect(new URL(input.toString()).pathname).toContain("/context-site/deploy:deployid:vitehub-blob")
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer explicit-token")
    }
  })

  it("keeps strong listing on the API endpoint when edge mode is inactive", async () => {
    const { driver, fetchMock } = await setupDriver(
      {
        apiURL: "https://api.example.test",
        siteID: "context-site",
        token: "context-token",
        uncachedEdgeURL: "https://uncached.example.test",
      },
      emptyListFetch,
      { consistency: "strong" },
    )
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
