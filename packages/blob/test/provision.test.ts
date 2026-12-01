import { describe, expect, it, vi } from "vitest"

import { createBlobCloudflareProvisionStep, createBlobVercelProvisionStep } from "../src/provision.ts"

import type { ProvisionContext } from "@vite-hub/internal/provision"

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, status })
}

function mockFetch(implementation: (input: string | URL | Request, init?: RequestInit) => Promise<Response>): typeof globalThis.fetch {
  return vi.fn(implementation)
}

async function captureError(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  }
  catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error("Expected promise to reject.")
}

describe("blob cloudflare provision step", () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "token", BLOB_BUCKET_NAME: "assets" }

  function context(fetchImpl: typeof globalThis.fetch): ProvisionContext {
    return { env, fetch: fetchImpl, logger: { log: () => {}, warn: () => {} } }
  }

  async function plan(fetchImpl: typeof globalThis.fetch) {
    return await createBlobCloudflareProvisionStep(() => ({ driver: "cloudflare", bucketName: "assets" })).plan(context(fetchImpl))
  }

  it("names the Wrangler login when it skips without credentials", async () => {
    const warn = vi.fn()
    const fetchImpl = vi.fn<typeof globalThis.fetch>()

    await expect(createBlobCloudflareProvisionStep(() => ({ driver: "cloudflare", bucketName: "assets" })).plan({ env: {}, fetch: fetchImpl, logger: { log: () => {}, warn } })).resolves.toEqual([])
    expect(warn).toHaveBeenCalledExactlyOnceWith("blob: skipping Cloudflare R2, missing CLOUDFLARE_ACCOUNT_ID/CLOUDFLARE_API_TOKEN. Install Wrangler in the project and run `npx wrangler login`, or set both variables. With more than one Cloudflare account, also set CLOUDFLARE_ACCOUNT_ID.")
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("finds an existing R2 bucket on the second cursor page", async () => {
    const urls: URL[] = []
    const fetchImpl = mockFetch(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") throw new Error("must not create existing bucket")
      const url = new URL(String(input))
      urls.push(url)
      return url.searchParams.get("cursor") === "next-page"
        ? jsonResponse({ success: true, result: { buckets: [{ name: "assets" }] } })
        : jsonResponse({ success: true, result: { buckets: [{ name: "other" }] }, result_info: { cursor: "next-page" } })
    })

    const actions = await plan(fetchImpl)
    expect(actions).toHaveLength(1)
    expect(actions[0]!.exists).toBe(true)
    await actions[0]!.apply()
    expect(urls).toHaveLength(2)
    expect(urls[0]!.searchParams.get("per_page")).toBe("1000")
    expect(urls[1]!.searchParams.get("cursor")).toBe("next-page")
  })

  it("creates a missing R2 bucket", async () => {
    const posted: unknown[] = []
    const fetchImpl = mockFetch(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted.push(JSON.parse(String(init.body)))
        return jsonResponse({ success: true, result: {} })
      }
      return jsonResponse({ success: true, result: { buckets: [] } })
    })

    const actions = await plan(fetchImpl)
    expect(actions[0]!.exists).toBe(false)
    await actions[0]!.apply()
    expect(posted).toEqual([{ name: "assets" }])
  })

  it.each([
    {},
    { buckets: {} },
    { buckets: [null] },
    [],
  ])("rejects malformed Cloudflare R2 bucket lists: %s", async (result) => {
    const fetchImpl = mockFetch(async () => jsonResponse({ success: true, result }))

    await expect(plan(fetchImpl)).rejects.toMatchObject({ code: "BLOB_R0018" })
  })

  it("rejects a Cloudflare bucket-list response without a result envelope", async () => {
    const fetchImpl = mockFetch(async () => jsonResponse({ success: true }))

    await expect(plan(fetchImpl)).rejects.toMatchObject({ code: "BLOB_R0018" })
  })

  it("rejects a repeated R2 pagination cursor", async () => {
    const fetchImpl = mockFetch(async () => jsonResponse({
      success: true,
      result: { buckets: [] },
      result_info: { cursor: "repeated" },
    }))

    await expect(plan(fetchImpl)).rejects.toThrow("repeated pagination cursor")
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it("continues R2 bucket pagination beyond 100 pages", async () => {
    let calls = 0
    const fetchImpl = mockFetch(async () => {
      calls++
      return jsonResponse({
        success: true,
        result: { buckets: calls === 101 ? [{ name: "assets" }] : [] },
        result_info: calls === 101 ? undefined : { cursor: `cursor-${calls}` },
      })
    })

    const actions = await plan(fetchImpl)
    expect(actions[0]!.exists).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(101)
  })

  it("accepts Cloudflare's duplicate-bucket error only after the exact R2 bucket becomes visible", async () => {
    const requests: Array<{ method: string | undefined, url: URL }> = []
    const fetchImpl = mockFetch(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push({ method: init?.method, url })
      if (url.pathname.endsWith("/r2/buckets/assets")) {
        return jsonResponse({ success: true, result: { name: "assets" } })
      }
      if (init?.method === "POST") {
        return jsonResponse({ errors: [{ code: 10004, message: "bucket already exists" }], success: false }, 400)
      }
      return jsonResponse({ success: true, result: { buckets: [] } })
    })

    const actions = await plan(fetchImpl)
    await expect(actions[0]!.apply()).resolves.toEqual({ ids: { cloudflare: { r2: { default: "default/assets" } } } })
    expect(requests.map(request => [request.method, request.url.pathname])).toEqual([
      ["GET", "/client/v4/accounts/acc/r2/buckets"],
      ["POST", "/client/v4/accounts/acc/r2/buckets"],
      ["GET", "/client/v4/accounts/acc/r2/buckets/assets"],
    ])
  })

  it("accepts the documented R2 duplicate-bucket code after the exact bucket becomes visible", async () => {
    const fetchImpl = mockFetch(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/r2/buckets/assets")) return jsonResponse({ success: true, result: { name: "assets" } })
      // https://developers.cloudflare.com/r2/api/error-codes/
      if (init?.method === "POST") return jsonResponse({ errors: [{ code: 10073, message: "Bucket name already exists." }], success: false }, 409)
      return jsonResponse({ success: true, result: { buckets: [] } })
    })

    const actions = await plan(fetchImpl)
    await expect(actions[0]!.apply()).resolves.toEqual({ ids: { cloudflare: { r2: { default: "default/assets" } } } })
  })

  it("does not treat another Cloudflare 400 response as a duplicate bucket", async () => {
    const fetchImpl = mockFetch(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResponse({ errors: [{ code: 10005, message: "provider-secret" }], success: false }, 400)
      }
      return jsonResponse({ success: true, result: { buckets: [] } })
    })

    const actions = await plan(fetchImpl)
    const error = await captureError(actions[0]!.apply())
    expect(error.message).toContain("POST /r2/buckets (400)")
    expect(error.message).not.toContain("provider-secret")
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it("preserves a create conflict when the exact R2 read returns a different bucket", async () => {
    const fetchImpl = mockFetch(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/r2/buckets/assets")) {
        return jsonResponse({ success: true, result: { name: "different" } })
      }
      if (init?.method === "POST") return jsonResponse({ success: false }, 409)
      return jsonResponse({ success: true, result: { buckets: [] } })
    })

    const actions = await plan(fetchImpl)
    await expect(actions[0]!.apply()).rejects.toThrow("POST /r2/buckets (409)")
  })

  it("rejects a create conflict when the exact R2 bucket cannot be read", async () => {
    const fetchImpl = mockFetch(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/r2/buckets/assets")) {
        return jsonResponse({ errors: [{ message: "provider-secret" }], success: false }, 403)
      }
      if (init?.method === "POST") return jsonResponse({ success: false }, 409)
      return jsonResponse({ success: true, result: { buckets: [] } })
    })

    const actions = await plan(fetchImpl)
    const error = await captureError(actions[0]!.apply())
    expect(error.message).toContain("GET /r2/buckets/assets (403)")
    expect(error.message).not.toContain("provider-secret")
  })

  it("propagates a redacted R2 authentication error", async () => {
    const fetchImpl = mockFetch(async () => jsonResponse({
      errors: [{ message: "invalid token token" }],
      success: false,
    }, 401))

    const error = await captureError(plan(fetchImpl))
    expect(error.message).toContain("GET /r2/buckets (401)")
    expect(error.message).not.toContain("token")
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("reuses the R2 bucket on repeated provision", async () => {
    let exists = false
    let creates = 0
    const fetchImpl = mockFetch(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        creates++
        exists = true
        return jsonResponse({ success: true, result: { name: "assets" } })
      }
      return jsonResponse({ success: true, result: { buckets: exists ? [{ name: "assets" }] : [] } })
    })

    const first = await plan(fetchImpl)
    expect(first[0]!.exists).toBe(false)
    await first[0]!.apply()
    const second = await plan(fetchImpl)
    expect(second[0]!.exists).toBe(true)
    await second[0]!.apply()
    expect(creates).toBe(1)
  })

  function jurisdictionFetch(existing: Record<string, string[]>) {
    const requests: Array<{ body?: unknown, jurisdiction: string | null, method: string, path: string }> = []
    const fetchImpl = mockFetch(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      const jurisdiction = new Headers(init?.headers).get("cf-r2-jurisdiction")
      const method = init?.method ?? "GET"
      requests.push({ ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), jurisdiction, method, path: url.pathname.replace("/client/v4/accounts/acc", "") })
      const names = existing[jurisdiction ?? "default"] ?? []
      if (method === "POST") return jsonResponse({ success: false, errors: [{ code: 10004 }] }, names.length ? 409 : 200)
      if (url.pathname.endsWith("/r2/buckets")) return jsonResponse({ success: true, result: { buckets: names.map(name => ({ name })) } })
      return jsonResponse({ success: true, result: { name: names[0] } })
    })
    return { fetchImpl, requests }
  }

  it("finds an existing R2 bucket in its jurisdiction", async () => {
    const { fetchImpl, requests } = jurisdictionFetch({ eu: ["assets"] })

    const actions = await createBlobCloudflareProvisionStep(() => ({ bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" })).plan(context(fetchImpl))

    expect(actions.map(action => [action.name, action.exists])).toEqual([["assets (eu)", true]])
    await actions[0]!.apply()
    expect(requests).toEqual([{ jurisdiction: "eu", method: "GET", path: "/r2/buckets" }])
  })

  it("creates a missing R2 bucket in its jurisdiction", async () => {
    const { fetchImpl, requests } = jurisdictionFetch({ default: ["assets"] })

    const actions = await createBlobCloudflareProvisionStep(() => ({ bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" })).plan(context(fetchImpl))

    expect(actions.map(action => [action.name, action.exists])).toEqual([["assets (eu)", false]])
    await actions[0]!.apply()
    expect(requests).toEqual([
      { jurisdiction: "eu", method: "GET", path: "/r2/buckets" },
      { body: { name: "assets" }, jurisdiction: "eu", method: "POST", path: "/r2/buckets" },
    ])
  })

  it("reads a duplicate R2 bucket in its jurisdiction", async () => {
    const requests: Array<[string, string | null]> = []
    let created = false
    const fetchImpl = mockFetch(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push([`${init?.method ?? "GET"} ${url.pathname.replace("/client/v4/accounts/acc", "")}`, new Headers(init?.headers).get("cf-r2-jurisdiction")])
      if (init?.method === "POST") {
        created = true
        return jsonResponse({ success: false, errors: [{ code: 10004 }] }, 409)
      }
      if (url.pathname.endsWith("/r2/buckets/assets")) return jsonResponse({ success: true, result: { name: created ? "assets" : undefined } })
      return jsonResponse({ success: true, result: { buckets: [] } })
    })

    const actions = await createBlobCloudflareProvisionStep(() => ({ bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" })).plan(context(fetchImpl))
    await actions[0]!.apply()

    expect(requests).toEqual([
      ["GET /r2/buckets", "eu"],
      ["POST /r2/buckets", "eu"],
      ["GET /r2/buckets/assets", "eu"],
    ])
  })

  it("plans the same bucket name separately in each jurisdiction", async () => {
    const { fetchImpl, requests } = jurisdictionFetch({ default: ["assets"] })

    const actions = await createBlobCloudflareProvisionStep(() => ({
      stores: {
        default: { bucketName: "assets", driver: "cloudflare" },
        eu: { binding: "EU", bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" },
        euAlias: { binding: "EU", bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" },
      },
    })).plan(context(fetchImpl))

    expect(actions.map(action => [action.name, action.exists])).toEqual([["assets", true], ["assets (eu)", false]])
    expect(requests.map(request => request.jurisdiction)).toEqual([null, "eu"])
  })

  it("records the bucket name and jurisdiction of each R2 Store, also for an existing bucket", async () => {
    const { fetchImpl } = jurisdictionFetch({ default: ["assets"] })

    const actions = await createBlobCloudflareProvisionStep(() => ({
      stores: {
        default: { bucketName: "assets", driver: "cloudflare" },
        eu: { binding: "EU", bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" },
        euAlias: { binding: "EU_ALIAS", bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" },
      },
    })).plan(context(fetchImpl))

    await expect(Promise.all(actions.map(action => action.apply()))).resolves.toEqual([
      { ids: { cloudflare: { r2: { default: "default/assets" } } } },
      { ids: { cloudflare: { r2: { eu: "eu/assets", euAlias: "eu/assets" } } } },
    ])
  })

  it("describes the R2 bucket names it records without network access", () => {
    const step = createBlobCloudflareProvisionStep(() => ({
      stores: {
        default: { driver: "fs" },
        files: { bucketName: "files", driver: "cloudflare" },
        uploads: { bucketName: "uploads", driver: "cloudflare", jurisdiction: "eu" },
      },
    }))

    const [category] = step.recordedState?.({ env: {} }) ?? []
    expect(category).toMatchObject({ category: "r2", declared: ["files", "uploads"] })
    expect(category?.declaredResourceIdentity?.("files")).toBe("r2:default/files")
    expect(category?.declaredResourceIdentity?.("uploads")).toBe("r2:eu/uploads")
    expect(category?.declaredResourceIdentity?.("removed")).toBeUndefined()
    expect(category?.deleteHint({ id: "old-assets", key: "old" })).toBe("run `wrangler r2 bucket delete old-assets` (add `--jurisdiction <jurisdiction>` if the bucket has one)")
    expect(category?.deleteHint({ id: "$(touch /tmp/x)", key: "old" })).toBe("delete the R2 bucket in the Cloudflare dashboard")
  })

  it("keeps recorded jurisdictions distinct and treats legacy bucket names as unknown identities", () => {
    const step = createBlobCloudflareProvisionStep(() => ({ bucketName: "assets", driver: "cloudflare" }))
    const [category] = step.recordedState?.({ env: {} }) ?? []

    expect(category?.resourceIdentity?.({ id: "default/assets", key: "current" })).toBe("r2:default/assets")
    expect(category?.resourceIdentity?.({ id: "eu/assets", key: "old" })).toBe("r2:eu/assets")
    expect(category?.resourceIdentity?.({ id: "assets", key: "legacy" })).toBeUndefined()
    expect(category?.deleteHint({ id: "default/assets", key: "old" })).toBe("run `wrangler r2 bucket delete assets`")
    for (const jurisdiction of ["eu", "us", "fedramp"]) {
      expect(category?.deleteHint({ id: `${jurisdiction}/assets`, key: "old" })).toBe(`run \`wrangler r2 bucket delete assets --jurisdiction ${jurisdiction}\``)
    }
    expect(category?.deleteHint({ id: "eu/$(touch /tmp/x)", key: "old" })).toBe("delete the R2 bucket in the Cloudflare dashboard")
  })
})

describe("blob vercel provision step", () => {
  const env = { VERCEL_TOKEN: "vtoken", VERCEL_PROJECT_ID: "prj_1", BLOB_READ_WRITE_TOKEN: "secret-token" }
  const requiredEnvironments = ["production", "preview", "development"]

  function context(fetchImpl: typeof globalThis.fetch): ProvisionContext {
    return { env, fetch: fetchImpl, logger: { log: () => {}, warn: () => {} } }
  }

  function connectedProject(projectId = "prj_1", environments = requiredEnvironments) {
    return { environments, projectId }
  }

  it("marks the plan unchecked without fetching when the project id is missing", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const markPlanUnchecked = vi.fn()
    const warn = vi.fn()

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan({
      env: { VERCEL_TOKEN: "vtoken" },
      fetch: fetchImpl,
      logger: { log: () => {}, warn },
      markPlanUnchecked,
    })

    expect(actions).toEqual([])
    expect(markPlanUnchecked).toHaveBeenCalledExactlyOnceWith()
    expect(warn).toHaveBeenCalledExactlyOnceWith("blob: skipping Vercel Blob, missing VERCEL_TOKEN/VERCEL_PROJECT_ID.")
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("does not mark nonapplicable Blob steps unchecked", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const markPlanUnchecked = vi.fn()
    const warn = vi.fn()
    const provisionContext: ProvisionContext = {
      env: {},
      fetch: fetchImpl,
      logger: { log: () => {}, warn },
      markPlanUnchecked,
    }

    for (const step of [
      createBlobCloudflareProvisionStep(() => ({ driver: "fs" })),
      createBlobVercelProvisionStep(() => ({ driver: "fs" })),
    ]) {
      expect(await step.plan(provisionContext)).toEqual([])
    }

    expect(markPlanUnchecked).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("re-reads list entries without connection metadata before connecting", async () => {
    const requests: Array<{ method: string, url: string, body: unknown }> = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      requests.push({ body: init?.body ? JSON.parse(String(init.body)) : undefined, method: init?.method ?? "GET", url })
      if (url.includes("/v1/storage/stores/store_1/connections")) return jsonResponse({}, 201)
      if (url.includes("/storage/stores/store_1")) return jsonResponse({ store: { projectsMetadata: [] } })
      return jsonResponse({ stores: [{ id: "store_1", name: "vitehub-blob", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl))
    expect(actions).toHaveLength(1)
    expect(actions[0]!.exists).toBe(true)
    expect(actions[0]!.pending).toBe(true)
    const result = await actions[0]!.apply()

    expect(result.ids).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain("secret-token")
    expect(JSON.stringify(requests)).not.toContain("secret-token")
    expect(requests).toEqual([
      { body: undefined, method: "GET", url: expect.stringContaining("/v1/storage/stores") },
      { body: undefined, method: "GET", url: expect.stringContaining("/storage/stores/store_1") },
      { body: undefined, method: "GET", url: expect.stringContaining("/storage/stores/store_1") },
      {
        body: { envVarEnvironments: requiredEnvironments, projectId: "prj_1", type: "integration" },
        method: "POST",
        url: expect.stringContaining("/v1/storage/stores/store_1/connections"),
      },
    ])
  })

  it("trusts the exact store state over omitted list metadata for an existing connection", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (init?.method === "POST") throw new Error("must not reconnect an equivalent store")
      if (url.includes("/storage/stores/store_private")) {
        return jsonResponse({ store: { projectsMetadata: [connectedProject()] } })
      }
      return jsonResponse({ stores: [{ access: "private", id: "store_private", name: "vitehub-blob", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "private", driver: "vercel" })).plan(context(fetchImpl))
    expect(actions).toHaveLength(1)
    expect(actions[0]!.exists).toBe(true)
    expect(actions[0]!.pending).toBe(false)
    await actions[0]!.apply()

    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it.each([
    [["BLOB_READ_WRITE_TOKEN"], true],
    [["BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID", "BLOB_WEBHOOK_PUBLIC_KEY"], false],
    [[], false],
    [undefined, false],
  ])("warns about a connection without BLOB_STORE_ID when it lists %j", async (environmentVariables, warns) => {
    const warn = vi.fn()
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "POST") throw new Error("must not reconnect an equivalent store")
      if (String(input).includes("/storage/stores/store_1")) {
        return jsonResponse({ store: { projectsMetadata: [{ ...connectedProject(), environmentVariables }] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", name: "vitehub-blob", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan({ env, fetch: fetchImpl, logger: { log: () => {}, warn } })

    expect(actions[0]!.pending).toBe(false)
    if (warns) {
      expect(warn).toHaveBeenCalledExactlyOnceWith("blob: Vercel Blob store vitehub-blob is connected without BLOB_STORE_ID, so deployments use BLOB_READ_WRITE_TOKEN. Reconnect the store to the project in the Vercel dashboard to use OIDC.")
    }
    else {
      expect(warn).not.toHaveBeenCalled()
    }
  })

  it.each([false, true])("accepts a complete matching connection regardless of entry order with completeFirst=%s", async (completeFirst) => {
    const projectsMetadata = [connectedProject("prj_1", ["production"]), connectedProject()]
    if (completeFirst) projectsMetadata.reverse()
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "POST") throw new Error("must not reconnect an equivalent store")
      if (String(input).includes("/storage/stores/store_1")) {
        return jsonResponse({ store: { projectsMetadata } })
      }
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl))
    expect(actions[0]!.exists).toBe(true)
    expect(actions[0]!.pending).toBe(false)
    await expect(actions[0]!.apply()).resolves.toEqual({})
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it("does not combine incomplete matching connections", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "POST") throw new Error("must not create a duplicate project connection")
      if (String(input).includes("/storage/stores/store_1")) {
        return jsonResponse({ store: { projectsMetadata: [
          connectedProject("prj_1", ["production"]),
          connectedProject("prj_1", ["preview", "development"]),
          connectedProject("prj_other"),
        ] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    await expect(createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl)))
      .rejects.toThrow("without all required environments")
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it("is idempotent across repeated provision runs", async () => {
    let connected = false
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.includes("/v1/storage/stores/store_1/connections")) {
        connected = true
        return jsonResponse({}, 201)
      }
      if (url.includes("/storage/stores/store_1")) {
        return jsonResponse({ store: { projectsMetadata: connected ? [connectedProject()] : [] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", name: "vitehub-blob", type: "blob" }] })
    })
    const fetchImpl = fetchMock

    const step = createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" }))
    await (await step.plan(context(fetchImpl)))[0]!.apply()
    await (await step.plan(context(fetchImpl)))[0]!.apply()

    const connectionRequests = fetchMock.mock.calls.filter(([input, init]) =>
      String(input).includes("/connections") && init?.method === "POST")
    expect(connectionRequests).toHaveLength(1)
  })

  it("creates and connects a private Blob store instead of selecting an existing public store", async () => {
    const requests: Array<{ method: string | undefined, url: string, body: unknown }> = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      requests.push({
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        method: init?.method,
        url,
      })
      if (url.includes("/v1/storage/stores/blob")) {
        return jsonResponse({ store: { access: "private", id: "store_private", name: "vitehub-blob", type: "blob" } })
      }
      if (url.includes("/storage/stores/store_private")) return jsonResponse({ store: { projectsMetadata: [] } })
      if (init?.method === "POST") return jsonResponse({}, 201)
      return jsonResponse({ stores: [{ access: "public", id: "store_public", name: "existing-public", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ driver: "vercel", serve: { authorize: true } })).plan(context(fetchImpl))
    expect(actions).toHaveLength(1)
    expect(actions[0]!.exists).toBe(false)
    expect(actions[0]!.pending).toBe(true)
    await actions[0]!.apply()

    expect(requests).toEqual([
      { body: undefined, method: "GET", url: expect.stringContaining("/v1/storage/stores") },
      {
        body: { access: "private", name: "vitehub-blob", region: "iad1" },
        method: "POST",
        url: expect.stringContaining("/v1/storage/stores/blob"),
      },
      {
        body: undefined,
        method: "GET",
        url: expect.stringContaining("/storage/stores/store_private"),
      },
      {
        body: { envVarEnvironments: requiredEnvironments, projectId: "prj_1", type: "integration" },
        method: "POST",
        url: expect.stringContaining("/v1/storage/stores/store_private/connections"),
      },
    ])
  })

  it("reuses the store connected to the project instead of another project's store", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (init?.method === "POST") throw new Error("must not connect another project's store")
      if (url.includes("/storage/stores/store_other")) return jsonResponse({ store: { projectsMetadata: [connectedProject("prj_other")] } })
      if (url.includes("/storage/stores/store_own")) return jsonResponse({ store: { projectsMetadata: [connectedProject()] } })
      return jsonResponse({ stores: [
        { access: "private", id: "store_other", name: "other-project-blob", type: "blob" },
        { access: "private", id: "store_own", name: "own-project-blob", type: "blob" },
      ] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "private", driver: "vercel" })).plan(context(fetchImpl))
    expect(actions).toHaveLength(1)
    expect(actions[0]!.name).toBe("own-project-blob")
    expect(actions[0]!.exists).toBe(true)
    expect(actions[0]!.pending).toBe(false)
    await expect(actions[0]!.apply()).resolves.toEqual({})
  })

  it("creates a store when every matching store belongs to another project", async () => {
    const posts: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (init?.method === "POST") {
        posts.push(url)
        if (url.includes("/v1/storage/stores/blob")) return jsonResponse({ store: { access: "private", id: "store_new", name: "vitehub-blob", type: "blob" } })
        return jsonResponse({}, 201)
      }
      if (url.includes("/storage/stores/store_other")) return jsonResponse({ store: { projectsMetadata: [connectedProject("prj_other")] } })
      if (url.includes("/storage/stores/store_new")) return jsonResponse({ store: { projectsMetadata: [] } })
      return jsonResponse({ stores: [{ access: "private", id: "store_other", name: "other-project-blob", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "private", driver: "vercel" })).plan(context(fetchImpl))
    expect(actions[0]!.exists).toBe(false)
    await actions[0]!.apply()
    expect(posts).toEqual([
      expect.stringContaining("/v1/storage/stores/blob"),
      expect.stringContaining("/v1/storage/stores/store_new/connections"),
    ])
  })

  it("rejects an existing project connection with incomplete environments", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "POST") throw new Error("must not create a duplicate project connection")
      const url = String(input)
      if (url.includes("/storage/stores/store_1")) {
        return jsonResponse({ store: { projectsMetadata: [connectedProject("prj_1", ["production"])] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    await expect(createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl)))
      .rejects.toThrow("without all required environments")
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it("rejects a project connection that becomes incomplete after planning", async () => {
    let reads = 0
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "POST") throw new Error("must not create a duplicate project connection")
      if (String(input).includes("/storage/stores/store_1")) {
        reads++
        return jsonResponse({ store: { projectsMetadata: reads === 1 ? [] : [connectedProject("prj_1", ["production"])] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl))
    expect(actions[0]!.pending).toBe(true)
    await expect(actions[0]!.apply()).rejects.toThrow("without all required environments")
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it("accepts a concurrent connection only after the exact store proves equivalence", async () => {
    let reads = 0
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (init?.method === "POST") return jsonResponse({ error: { code: "already_connected" } }, 400)
      if (url.includes("/storage/stores/store_1")) {
        reads++
        return jsonResponse({ store: { projectsMetadata: reads <= 2 ? [] : [connectedProject()] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl))
    await expect(actions[0]!.apply()).resolves.toEqual({})
    expect(reads).toBe(3)
  })

  it("reads the store again after a 409 conflict on connect", async () => {
    let reads = 0
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (init?.method === "POST") return jsonResponse({ error: { message: "conflict" } }, 409)
      if (url.includes("/storage/stores/store_1")) {
        reads++
        return jsonResponse({ store: { projectsMetadata: reads <= 2 ? [] : [connectedProject()] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl))
    await expect(actions[0]!.apply()).resolves.toEqual({})
    expect(reads).toBe(3)
  })

  it("does not treat an invalid connection type or a different project as success", async () => {
    const leakedSecret = "provider-secret-in-error-body"
    let connectedElsewhere = false
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (init?.method === "POST") {
        expect(String(init.body)).toBe(JSON.stringify({
          envVarEnvironments: requiredEnvironments,
          projectId: "prj_1",
          type: "integration",
        }))
        connectedElsewhere = true
        return jsonResponse({ error: { code: "invalid_connection_type", detail: leakedSecret } }, 400)
      }
      if (url.includes("/storage/stores/store_1")) {
        return jsonResponse({ store: { projectsMetadata: connectedElsewhere ? [connectedProject("prj_other")] : [] } })
      }
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    const actions = await createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl))
    let provisionError: Error | undefined
    try {
      await actions[0]!.apply()
    }
    catch (error) {
      provisionError = error instanceof Error ? error : new Error(String(error))
    }
    expect(provisionError?.message).toContain("POST /v1/storage/stores/store_1/connections (400)")
    expect(provisionError?.message).not.toContain(leakedSecret)
  })

  it("surfaces wrong-team authorization without attempting a connection", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.includes("/storage/stores/store_1")) return jsonResponse({ error: "wrong team" }, 403)
      if (init?.method === "POST") throw new Error("must not connect a store outside the team scope")
      return jsonResponse({ stores: [{ id: "store_1", type: "blob" }] })
    })

    await expect(createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" })).plan(context(fetchImpl)))
      .rejects.toThrow("GET /storage/stores/store_1 (403)")
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
