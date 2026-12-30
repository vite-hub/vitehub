import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

const store = vi.hoisted(() => ({
  delete: vi.fn(),
  getMetadata: vi.fn(),
  getWithMetadata: vi.fn(),
  list: vi.fn(),
  set: vi.fn(),
}))
const netlifyStores = vi.hoisted(() => ({
  getDeployStore: vi.fn(() => store),
  getStore: vi.fn(() => store),
}))

vi.mock("@vite-hub/internal/arrays", () => ({
  toArray: (value: unknown) => Array.isArray(value) ? value : [value],
}))
vi.mock("@vite-hub/internal/object", () => ({
  isPlainObject: (value: unknown) => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype,
}))
vi.mock("@vite-hub/netlify-blobs-runtime", () => ({
  getDeployStore: netlifyStores.getDeployStore,
  getStore: netlifyStores.getStore,
}))

import { createDriver } from "../src/drivers/netlify-blobs.ts"
import { createBlobStorage } from "../src/storage.ts"

const options = { driver: "netlify-blobs", name: "vitehub-blob", siteID: "site-id", token: "secret" } as const

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function mockListPages(pages: Record<string, {
  blobs: Array<{
    etag: string
    key: string
    size?: number
    uploaded_at?: string
  }>
  directories: string[]
  next_cursor?: string
}>) {
  vi.stubGlobal("fetch", vi.fn((input: string | URL | Request) => {
    const url = new URL(input.toString())
    const page = pages[url.searchParams.get("cursor") ?? "first"]
    return Promise.resolve(new Response(JSON.stringify(page), { status: 200 }))
  }))
}

describe("Netlify Blobs driver", () => {
  it("streams and cancels a bounded read of an object with no size metadata", async () => {
    const cancel = vi.fn()
    store.getWithMetadata.mockResolvedValueOnce({
      data: new ReadableStream({ cancel, pull: controller => controller.enqueue(new Uint8Array(4)) }),
      etag: "foreign",
      metadata: {},
    })
    const storage = createBlobStorage(createDriver(options), "default", { images: false })

    expect((await storage.get("foreign.bin", { maxBytes: 2 }))[0]).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
    expect(store.getMetadata).not.toHaveBeenCalled()
    expect(store.getWithMetadata).toHaveBeenCalledWith("foreign.bin", expect.objectContaining({ type: "stream" }))
    expect(cancel).toHaveBeenCalledOnce()
  })

  const validNetlifyCursor = btoa(JSON.stringify({ directoriesConsumed: false, index: 10 })).replaceAll("=", "")
  const longerNetlifyCursor = btoa(JSON.stringify({ directoriesConsumed: false, index: 100 })).replaceAll("=", "")

  it("rejects a repeated provider cursor before requesting the page again", async () => {
    let calls = 0
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls++
      if (calls > 2) throw new Error("repeated-cursor sentinel")
      return new Response(JSON.stringify({ blobs: [], directories: [], next_cursor: "same" }), { status: 200 })
    }))

    await expect(createDriver(options).list()).rejects.toThrow("Netlify Blobs listing returned a repeated pagination cursor.")
    expect(calls).toBe(2)
  })

  it("rejects a provider cursor cycle before requesting the first page again", async () => {
    const cursors = ["first", "second", "first"]
    let calls = 0
    vi.stubGlobal("fetch", vi.fn(async () => {
      const nextCursor = cursors[calls++]
      return new Response(JSON.stringify({ blobs: [], directories: [], next_cursor: nextCursor }), { status: 200 })
    }))

    await expect(createDriver(options).list()).rejects.toThrow("Netlify Blobs listing returned a repeated pagination cursor.")
    expect(calls).toBe(3)
  })
  it("uses NETLIFY_BLOBS_CONTEXT for SDK and list requests", async () => {
    vi.stubEnv("NETLIFY_BLOBS_CONTEXT", Buffer.from(JSON.stringify({ siteID: "environment-site", token: "environment-token" })).toString("base64"))
    mockListPages({ first: { blobs: [], directories: [] } })

    await createDriver({ driver: "netlify-blobs", name: "vitehub-blob" }).list()

    expect(netlifyStores.getStore).toHaveBeenCalledWith(expect.objectContaining({
      siteID: "environment-site",
      token: "environment-token",
    }))
    const [input, init] = vi.mocked(fetch).mock.calls[0]!
    expect(new URL(input.toString()).pathname).toBe("/api/v1/blobs/environment-site/site:vitehub-blob")
    expect(init).toMatchObject({ headers: { authorization: "Bearer environment-token" } })
  })

  it.each([
    {
      expectedSiteID: "explicit-site",
      expectedToken: "environment-token",
      options: { siteID: "explicit-site" },
    },
    {
      expectedSiteID: "environment-site",
      expectedToken: "explicit-token",
      options: { token: "explicit-token" },
    },
  ])("prefers each explicit credential over its context fallback", async ({ expectedSiteID, expectedToken, options: explicitOptions }) => {
    vi.stubEnv("NETLIFY_BLOBS_CONTEXT", Buffer.from(JSON.stringify({ siteID: "environment-site", token: "environment-token" })).toString("base64"))
    mockListPages({ first: { blobs: [], directories: [] } })

    await createDriver({ driver: "netlify-blobs", name: "vitehub-blob", ...explicitOptions }).list()

    expect(netlifyStores.getStore).toHaveBeenCalledWith(expect.objectContaining({
      siteID: expectedSiteID,
      token: expectedToken,
    }))
    const [input, init] = vi.mocked(fetch).mock.calls[0]!
    expect(new URL(input.toString()).pathname).toBe(`/api/v1/blobs/${expectedSiteID}/site:vitehub-blob`)
    expect(init).toMatchObject({ headers: { authorization: `Bearer ${expectedToken}` } })
  })

  it("uses one credential pair for deploy-scoped SDK and list requests", async () => {
    const encodedContext = Buffer.from(JSON.stringify({
      deployID: "deployid",
      siteID: "environment-site",
      token: "environment-token",
    })).toString("base64")
    vi.stubEnv("NETLIFY_BLOBS_CONTEXT", encodedContext)
    mockListPages({ first: { blobs: [], directories: [] } })

    await createDriver({
      deployScoped: true,
      driver: "netlify-blobs",
      name: "vitehub-blob",
      token: "explicit-token",
    }).list()

    expect(netlifyStores.getDeployStore).toHaveBeenCalledWith(expect.objectContaining({
      siteID: "environment-site",
      token: "explicit-token",
    }))
    const [input, init] = vi.mocked(fetch).mock.calls[0]!
    expect(new URL(input.toString()).pathname).toBe("/api/v1/blobs/environment-site/deploy:deployid:vitehub-blob")
    expect(init).toMatchObject({ headers: { authorization: "Bearer explicit-token" } })
  })

  it("preserves the complete edge endpoint path for list requests", async () => {
    vi.stubEnv("NETLIFY_BLOBS_CONTEXT", Buffer.from(JSON.stringify({
      edgeURL: "https://edge.example.test/.netlify/blobs",
      siteID: "environment-site",
      token: "environment-token",
    })).toString("base64"))
    mockListPages({ first: { blobs: [], directories: [] } })

    await createDriver({ driver: "netlify-blobs", name: "vitehub-blob" }).list()

    const [input] = vi.mocked(fetch).mock.calls[0]!
    expect(new URL(input.toString()).pathname).toBe(
      "/.netlify/blobs/environment-site/site:vitehub-blob",
    )
  })

  it("decodes context and resumes cursors without Buffer", async () => {
    const context = btoa(JSON.stringify({ siteID: "environment-site", token: "environment-token" }))
    vi.stubGlobal("Buffer", undefined)
    vi.stubEnv("NETLIFY_BLOBS_CONTEXT", context)
    vi.stubGlobal("fetch", vi.fn(async () => ({
      status: 200,
      json: async () => ({
        blobs: [
          { etag: "one", key: "one.txt" },
          { etag: "two", key: "two.txt" },
        ],
        directories: [],
      }),
    })))
    store.getMetadata.mockResolvedValue({ metadata: {} })

    const driver = createDriver({ driver: "netlify-blobs", name: "vitehub-blob" })
    const first = await driver.list({ limit: 1 })
    const second = await driver.list({ cursor: first.cursor, limit: 1 })

    expect(first.items.map(blob => blob.pathname)).toEqual(["one.txt"])
    expect(second.items.map(blob => blob.pathname)).toEqual(["two.txt"])
  })

  it.each([
    ["invalid encoding", "!"],
    ["padded valid cursor", `${validNetlifyCursor}=`],
    ["nonzero pad bits with length remainder 2", `${validNetlifyCursor.slice(0, -1)}R`],
    ["nonzero pad bits with length remainder 3", `${longerNetlifyCursor.slice(0, -1)}1`],
    ["invalid JSON", btoa("invalid JSON")],
    ["null", btoa(JSON.stringify(null))],
    ["array", btoa(JSON.stringify([]))],
    ["missing fields", btoa(JSON.stringify({}))],
    ["string index", btoa(JSON.stringify({ directoriesConsumed: false, index: "0" }))],
    ["negative index", btoa(JSON.stringify({ directoriesConsumed: false, index: -1 }))],
    ["fractional index", btoa(JSON.stringify({ directoriesConsumed: false, index: 0.5 }))],
    ["non-boolean directory state", btoa(JSON.stringify({ directoriesConsumed: "false", index: 0 }))],
    ["non-string provider cursor", btoa(JSON.stringify({ directoriesConsumed: false, index: 0, providerCursor: 1 }))],
  ])("rejects malformed cursor with %s before listing", async (_, cursor) => {
    vi.stubGlobal("fetch", vi.fn())

    await expect(createDriver(options).list({ cursor })).rejects.toMatchObject({ code: "BLOB_INVALID_CURSOR" })

    expect(fetch).not.toHaveBeenCalled()
    expect(store.getMetadata).not.toHaveBeenCalled()
  })

  it("rejects a cursor index outside the fetched page", async () => {
    mockListPages({
      first: {
        blobs: [{ etag: "one", key: "one.txt" }],
        directories: [],
        next_cursor: "next",
      },
      next: {
        blobs: [{ etag: "two", key: "two.txt" }],
        directories: [],
      },
    })
    const cursor = btoa(JSON.stringify({
      directoriesConsumed: false,
      index: Number.MAX_SAFE_INTEGER,
    }))

    await expect(createDriver(options).list({ cursor })).rejects.toMatchObject({ code: "BLOB_INVALID_CURSOR" })

    expect(fetch).toHaveBeenCalledOnce()
    expect(store.getMetadata).not.toHaveBeenCalled()
  })

  it.each([
    ["non-array blobs", { blobs: {}, directories: [] }],
    ["non-array directories", { blobs: [], directories: {} }],
    ["non-string cursor", { blobs: [], directories: [], next_cursor: 1 }],
  ])("rejects malformed successful list payloads with %s", async (_, payload) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })))

    await expect(createDriver(options).list()).rejects.toThrow("Netlify Blobs list returned an invalid response.")
    expect(store.getMetadata).not.toHaveBeenCalled()
  })

  it("normalizes omitted blob and directory arrays", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })))

    await expect(createDriver(options).list()).resolves.toMatchObject({ cursor: null, folders: [], items: [] })
    expect(store.getMetadata).not.toHaveBeenCalled()
  })

  it("preserves blobs when directories are omitted", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      blobs: [{ etag: "one", key: "one.txt" }],
    }), { status: 200 })))
    store.getMetadata.mockResolvedValue({ metadata: {} })

    await expect(createDriver(options).list({ folded: true })).resolves.toMatchObject({
      items: [{ pathname: "one.txt", etag: "one" }],
      folders: [],
    })
    expect(store.getMetadata).not.toHaveBeenCalled()
  })

  it("preserves directories when blobs are omitted", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      directories: ["folder/"],
    }), { status: 200 })))

    await expect(createDriver(options).list({ folded: true })).resolves.toMatchObject({
      items: [],
      folders: ["folder/"],
    })
    expect(store.getMetadata).not.toHaveBeenCalled()
  })

  it("reports folders on a folded zero-limit page and keeps them for the next page", async () => {
    mockListPages({ first: { blobs: [{ etag: "one", key: "one.txt" }], directories: ["folder/"] } })
    const driver = createDriver(options)

    const probe = await driver.list({ folded: true, limit: 0 })
    expect(probe).toMatchObject({ items: [], folders: ["folder/"] })
    await expect(driver.list({ cursor: probe.cursor, folded: true, limit: 1 })).resolves.toMatchObject({
      items: [{ pathname: "one.txt" }],
      folders: ["folder/"],
    })
  })

  it("retries transient list failures", async () => {
    const cancel = vi.fn()
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ blobs: [], directories: [] }), { status: 200 })))

    await createDriver(options).list()

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([
    { status: 400, succeeds: false },
    { status: 404, succeeds: true },
  ])("cancels terminal $status list response bodies", async ({ status, succeeds }) => {
    const cancel = vi.fn()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ cancel }), { status })))

    const listing = createDriver(options).list()
    if (succeeds) await expect(listing).resolves.toMatchObject({ cursor: null, folders: [], items: [] })
    else await expect(listing).rejects.toThrow(`Netlify Blobs list failed with status ${status}.`)

    expect(fetch).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("cancels the final list response after exhausting server-error retries", async () => {
    const cancels = Array.from({ length: 6 }, () => vi.fn())
    let responseIndex = 0
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ cancel: cancels[responseIndex++] }), { status: 503 })))

    await expect(createDriver(options).list()).rejects.toThrow("Netlify Blobs list failed with status 503.")

    expect(fetch).toHaveBeenCalledTimes(6)
    for (const cancel of cancels) expect(cancel).toHaveBeenCalledOnce()
  })

  it("shares the retry budget across HTTP and network failures", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockRejectedValue(new Error("unreachable")))

    await expect(createDriver(options).list()).rejects.toThrow("unreachable")

    expect(fetch).toHaveBeenCalledTimes(6)
  })

  it("supports explicit credentials and retries without process", async () => {
    await new Promise<void>(resolve => process.nextTick(resolve))
    vi.useFakeTimers()
    vi.stubGlobal("process", undefined)
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ blobs: [], directories: [] }), { status: 200 })))

    onTestFinished(() => {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    })
    const listing = createDriver(options).list()
    await vi.advanceTimersByTimeAsync(5_000)
    await listing
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("does not read protected Deno environment variables with explicit credentials", async () => {
    const getEnvironmentVariable = vi.fn(() => {
      throw new Error("Requires env access")
    })
    vi.stubGlobal("Deno", {
      env: {
        get: getEnvironmentVariable,
      },
    })
    mockListPages({ first: { blobs: [], directories: [] } })

    await expect(createDriver(options).list()).resolves.toMatchObject({ cursor: null, folders: [], items: [] })
    expect(getEnvironmentVariable).not.toHaveBeenCalled()
  })

  it("buffers streams and records their actual byte length", async () => {
    store.set.mockResolvedValue({ etag: "etag" })
    const body = new Blob(["streamed"]).stream()

    const result = await createDriver(options).put("stream.txt", body)

    const [, normalizedBody, setOptions] = store.set.mock.calls[0]!
    expect(normalizedBody).toBeInstanceOf(ArrayBuffer)
    expect(new TextDecoder().decode(normalizedBody as ArrayBuffer)).toBe("streamed")
    expect(setOptions.metadata.__size).toBe(8)
    expect(result.size).toBe(8)
  })

  it("preserves the default content type across untyped writes and reads", async () => {
    store.set.mockResolvedValue({ etag: "etag" })
    const driver = createDriver(options)
    const put = await driver.put("untyped.txt", "content")
    const metadata = store.set.mock.calls[0]?.[2].metadata
    store.getWithMetadata.mockResolvedValue({ data: new Blob(["content"]), metadata })
    store.getMetadata.mockResolvedValue({ etag: "etag", metadata })

    const get = await driver.get("untyped.txt")
    const head = await driver.head("untyped.txt")

    expect(metadata.__contentType).toBe("application/octet-stream")
    expect(put.contentType).toBe("application/octet-stream")
    expect(get?.type).toBe("application/octet-stream")
    expect(head?.contentType).toBe("application/octet-stream")
  })

  it("preserves the provider content type when reading external blobs", async () => {
    store.getWithMetadata.mockResolvedValue({
      data: new Blob(["content"], { type: "application/json" }),
      metadata: { owner: "external-client" },
    })

    const result = await createDriver(options).get("external.json")

    expect(result?.type).toBe("application/json")
  })

  it("preserves direct Netlify custom metadata as user metadata", async () => {
    store.getMetadata.mockResolvedValue({
      etag: "etag",
      metadata: {
        contentType: "text/plain",
        owner: "external-client",
        size: 7,
        uploadedAt: "2026-08-27T12:34:56.000Z",
      },
    })

    const result = await createDriver(options).head("external.txt")

    expect(result?.metadata).toEqual({ contentType: "text/plain", owner: "external-client", uploadedAt: "2026-08-27T12:34:56.000Z" })
  })

  it("preserves prototype-named custom metadata from Netlify", async () => {
    store.getMetadata.mockResolvedValue({
      etag: "etag",
      metadata: { __user: JSON.parse('{"__proto__":"kept"}') },
    })

    const result = await createDriver(options).head("prototype.txt")

    expect(result?.metadata).toEqual(JSON.parse('{"__proto__":"kept"}'))
    expect(Object.hasOwn(result?.metadata ?? {}, "__proto__")).toBe(true)
  })

  it("preserves valid reserved-looking fields in direct custom metadata", async () => {
    const metadata = {
      contentType: "draft",
      uploadedAt: "2026-08-27T12:34:56.000Z",
    }
    store.getMetadata.mockResolvedValue({ etag: "etag", metadata })
    mockListPages({
      first: {
        blobs: [{ etag: "etag", key: "external.txt", size: 7, uploaded_at: "2026-08-28T12:34:56.000Z" }],
        directories: [],
      },
    })

    const driver = createDriver(options)
    const head = await driver.head("external.txt")
    const listed = await driver.list()

    expect(head).toMatchObject({
      metadata: metadata,
      uploadedAt: new Date(0),
    })
    expect(head).not.toHaveProperty("size")
    expect(listed.items[0]).toMatchObject({
      metadata: {},
      size: 7,
      uploadedAt: new Date("2026-08-28T12:34:56.000Z"),
    })
  })

  it("keeps invalid reserved Netlify metadata as custom metadata", async () => {
    store.getMetadata.mockResolvedValue({
      etag: "etag",
      metadata: {
        __user: { owner: "vitehub" },
        contentType: 42,
        customMetadata: "external-custom",
        size: "large",
        uploadedAt: "eventually",
      },
    })

    const result = await createDriver(options).head("external.txt")

    expect(result).toMatchObject({
      metadata: {
        customMetadata: "external-custom",
        owner: "vitehub",
        size: "large",
        uploadedAt: "eventually",
      },
      uploadedAt: new Date(0),
    })
    expect(result).not.toHaveProperty("size")
  })

  it("lists only what the list answer holds", async () => {
    mockListPages({
      first: {
        blobs: [{
          etag: "listed-etag",
          key: "legacy.txt",
          size: 42,
          uploaded_at: "2026-08-27T12:34:56.000Z",
        }],
        directories: [],
      },
    })
    store.getMetadata.mockResolvedValue({ metadata: { owner: "external-client" } })

    const result = await createDriver(options).list()

    expect(result.items).toEqual([{
      contentType: undefined,
      metadata: {},
      etag: "listed-etag",
      pathname: "legacy.txt",
      size: 42,
      uploadedAt: new Date("2026-08-27T12:34:56.000Z"),
    }])
    expect(store.getMetadata).not.toHaveBeenCalled()
  })

  it("leaves out the size and upload time that the list answer does not hold", async () => {
    mockListPages({ first: { blobs: [{ etag: "etag", key: "bare.txt" }], directories: [] } })

    const [blob] = (await createDriver(options).list()).items

    expect(blob).not.toHaveProperty("size")
    expect(blob?.uploadedAt).toEqual(new Date(0))
  })

  it("advances folder-only pages across folded cursors", async () => {
    mockListPages({
      first: { blobs: [{ etag: "skip", key: "skip.txt" }], directories: ["skipped/"], next_cursor: "page-2" },
      "page-2": { blobs: [], directories: ["folder-only/"], next_cursor: "page-3" },
      "page-3": { blobs: [{ etag: "keep", key: "keep.txt" }], directories: ["selected/"] },
    })
    store.getMetadata.mockResolvedValue({ metadata: {} })

    const driver = createDriver(options)
    const first = await driver.list({ folded: true, limit: 1 })
    const second = await driver.list({ cursor: first.cursor, folded: true, limit: 1 })

    expect(first.items.map(blob => blob.pathname)).toEqual(["skip.txt"])
    expect(first.folders).toEqual(["skipped/", "folder-only/"])
    expect(second.items.map(blob => blob.pathname)).toEqual(["keep.txt"])
    expect(second.folders).toEqual(["selected/"])
    expect(fetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ searchParams: expect.any(URLSearchParams) }),
      expect.objectContaining({ headers: { authorization: "Bearer secret" } }),
    )
    expect(new URL(vi.mocked(fetch).mock.calls.at(-1)![0].toString()).searchParams.get("cursor")).toBe("page-3")
  })

  it("does not repeat folded directories across repeated page resumes", async () => {
    mockListPages({
      first: {
        blobs: [
          { etag: "one", key: "one.txt" },
          { etag: "two", key: "two.txt" },
          { etag: "three", key: "three.txt" },
        ],
        directories: ["nested/"],
      },
    })
    store.getMetadata.mockResolvedValue({ metadata: {} })

    const driver = createDriver(options)
    const first = await driver.list({ folded: true, limit: 1 })
    const second = await driver.list({ cursor: first.cursor, folded: true, limit: 1 })
    const third = await driver.list({ cursor: second.cursor, folded: true, limit: 1 })

    expect(first.folders).toEqual(["nested/"])
    expect(second.folders).toEqual([])
    expect(third.folders).toEqual([])
    expect(third.items.map(blob => blob.pathname)).toEqual(["three.txt"])
  })

  it("resumes a flat list at a page boundary without fetching the next page twice", async () => {
    const blobs = Array.from({ length: 80 }, (_, index) => ({ etag: String(index), key: `${index}.txt` }))
    mockListPages({
      first: { blobs: blobs.slice(0, 40), directories: [], next_cursor: "page-2" },
      "page-2": { blobs: blobs.slice(40), directories: [] },
    })

    const driver = createDriver(options)
    const first = await driver.list({ limit: 40 })
    const firstReads = vi.mocked(fetch).mock.calls.length
    const second = await driver.list({ cursor: first.cursor, limit: 40 })

    expect(first.items).toHaveLength(40)
    expect([...first.items, ...second.items].map(blob => blob.pathname)).toEqual(blobs.map(blob => blob.key))
    expect(second.cursor).toBeNull()
    expect(store.getMetadata).not.toHaveBeenCalled()
    expect([firstReads, vi.mocked(fetch).mock.calls.length]).toEqual([1, 2])
  })

  it("skips empty pages and rejects a repeated cursor at a flat list boundary", async () => {
    mockListPages({
      first: { blobs: [{ etag: "one", key: "one.txt" }], directories: [], next_cursor: "empty" },
      empty: { blobs: [], directories: [], next_cursor: "last" },
      last: { blobs: [{ etag: "two", key: "two.txt" }], directories: [], next_cursor: "last" },
    })

    const driver = createDriver(options)
    const first = await driver.list({ limit: 1 })
    await expect(driver.list({ cursor: first.cursor, limit: 1 })).rejects.toThrow("Netlify Blobs listing returned a repeated pagination cursor.")
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it("makes one request for each list page and none for each blob", async () => {
    const page = (from: number) => Array.from({ length: 40 }, (_, index) => ({ etag: `etag-${from + index}`, key: `${from + index}.txt`, size: from + index }))
    mockListPages({
      first: { blobs: page(0), directories: [], next_cursor: "page-2" },
      "page-2": { blobs: page(40), directories: [] },
    })

    const result = await createDriver(options).list()

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.getMetadata).not.toHaveBeenCalled()
    expect(result.items.map(blob => blob.pathname)).toEqual([...page(0), ...page(40)].map(blob => blob.key))
    expect(result.items[41]).toMatchObject({ etag: "etag-41", size: 41 })
  })
})
