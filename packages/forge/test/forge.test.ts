import { generateKeyPairSync } from "node:crypto"

import { fixtureFetch } from "forges/testing"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  forgeErrorStatus,
  forgeProvider,
  githubAppCredentials,
} from "../src/index.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

function privateKeys(type: "pkcs1" | "pkcs8") {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  return privateKey.export({ format: "pem", type }).toString()
}

describe("internal Forge client", () => {
  it("retries the bot user lookup after returning its plain noreply email", async () => {
    let lookups = 0
    const fetcher: typeof fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname
      if (path === "/app") return Response.json({ id: 123, slug: "acme-bot" })
      expect(path).toBe("/users/acme-bot%5Bbot%5D")
      expect(new Headers(init?.headers).has("authorization")).toBe(false)
      if (++lookups === 1) return Response.json({ message: "Bot user lookup failed" }, { status: 403 })
      return Response.json({ id: 900 })
    }
    const credentials = githubAppCredentials({ appId: 123, privateKey: privateKeys("pkcs8"), fetch: fetcher })
    await expect(credentials.app()).resolves.toMatchObject({ email: "acme-bot[bot]@users.noreply.github.com" })
    await expect(credentials.app()).resolves.toMatchObject({ email: "900+acme-bot[bot]@users.noreply.github.com" })
    await expect(credentials.app()).resolves.toMatchObject({ email: "900+acme-bot[bot]@users.noreply.github.com" })
    expect(lookups).toBe(2)
  })

  it("caches installation tokens and refreshes them when asked", async () => {
    const key = privateKeys("pkcs8")
    const fixture = fixtureFetch([
      {
        request: { method: "POST", url: "https://api.github.com/app/installations/42/access_tokens" },
        response: { status: 201, body: { token: "first", expires_at: new Date(Date.now() + 3_600_000).toISOString() } },
      },
    ])
    const credentials = githubAppCredentials({ appId: 123, privateKey: key, fetch: fixture.fetch as typeof fetch })

    await expect(credentials.installationToken(42)).resolves.toMatchObject({ token: "first" })
    await expect(credentials.installationToken(42)).resolves.toMatchObject({ token: "first" })
    await expect(credentials.installationToken(42, { refresh: true })).resolves.toMatchObject({ token: "first" })
    expect(fixture.calls.filter(call => call.method === "POST")).toHaveLength(2)
  })

  it.each(["fresh", "cached"])("isolates %s token details from later callers", async (source) => {
    const now = Date.now()
    const expiresAt = now + 120_000
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    try {
      let calls = 0
      const fetcher: typeof fetch = async () => Response.json({ token: `token-${++calls}`, expires_at: new Date(expiresAt).toISOString() })
      const input = { appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher }
      const credentials = githubAppCredentials(input)
      if (source === "cached") await credentials.installationToken(42)
      const details = await credentials.installationToken(42)
      details.token = "caller-changed-token"
      details.expiresAt.setTime(now + 86_400_000)

      const other = githubAppCredentials(input)
      await expect(other.installationToken(42)).resolves.toEqual({ token: "token-1", expiresAt: new Date(expiresAt) })
      expect(calls).toBe(1)

      clock.mockReturnValue(now + 60_000)
      await expect(other.installationToken(42)).resolves.toMatchObject({ token: "token-2" })
      expect(calls).toBe(2)
    }
    finally {
      clock.mockRestore()
    }
  })

  it("replaces a cached token that expires within the requested lifetime", async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    try {
      let calls = 0
      const fetcher: typeof fetch = async () => Response.json({ token: `token-${++calls}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
      const credentials = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher })
      await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "token-1" })
      clock.mockReturnValue(now + 50 * 60_000)
      await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "token-1" })
      await expect(credentials.installationToken(1, { minLifetime: 55 * 60_000 })).resolves.toMatchObject({ token: "token-2" })
      await expect(credentials.installationToken(1, { minLifetime: 55 * 60_000 })).resolves.toMatchObject({ token: "token-2" })
      expect(calls).toBe(2)
    }
    finally {
      clock.mockRestore()
    }
  })

  it("renews tokens at the 60-second expiry margin", async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    try {
      let calls = 0
      const fetcher: typeof fetch = async () => Response.json({ token: `token-${++calls}`, expires_at: new Date(now + 120_000).toISOString() })
      const credentials = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher })
      await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "token-1" })
      clock.mockReturnValue(now + 59_999)
      await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "token-1" })
      clock.mockReturnValue(now + 60_000)
      await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "token-2" })
      expect(calls).toBe(2)
    }
    finally {
      clock.mockRestore()
    }
  })

  it("refreshes one installation without dropping the token of another", async () => {
    const key = privateKeys("pkcs8")
    const issued = new Map<string, number>()
    const fetcher: typeof fetch = async (input) => {
      const installation = String(input).split("/").at(-2)!
      const generation = (issued.get(installation) ?? 0) + 1
      issued.set(installation, generation)
      return Response.json({ token: `${installation}-${generation}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    }
    const credentials = githubAppCredentials({ appId: 321, privateKey: key, fetch: fetcher })
    await credentials.installationToken(1)
    await credentials.installationToken(2)
    await expect(credentials.installationToken(1, { refresh: true })).resolves.toMatchObject({ token: "1-2" })
    await expect(credentials.installationToken(2)).resolves.toMatchObject({ token: "2-1" })
  })

  it("does not share cached tokens between fetch functions", async () => {
    const key = privateKeys("pkcs8")
    const response = (token: string): typeof fetch => async () => Response.json({ token, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    await expect(githubAppCredentials({ appId: 654, privateKey: key, fetch: response("first") }).installationToken(5)).resolves.toMatchObject({ token: "first" })
    await expect(githubAppCredentials({ appId: 654, privateKey: key, fetch: response("second") }).installationToken(5)).resolves.toMatchObject({ token: "second" })
  })

  it("exposes the HTTP status and a missing token so callers keep their diagnostic codes", async () => {
    const key = privateKeys("pkcs8")
    const failed = githubAppCredentials({ appId: 987, privateKey: key, fetch: async () => Response.json({ message: "Bad credentials" }, { status: 401 }) })
    const error: unknown = await failed.installationToken(8).catch((reason: unknown) => reason)
    expect(forgeErrorStatus(error)).toBe(401)
    const empty = githubAppCredentials({ appId: 988, privateKey: key, fetch: async () => Response.json({ expires_at: new Date(Date.now() + 3_600_000).toISOString() }) })
    await expect(empty.installationToken(8)).rejects.toMatchObject({ code: "FORGE_RESPONSE_INVALID", fix: expect.stringContaining("GitHub App") })
  })

  it.each(["pkcs1", "pkcs8"] as const)("signs %s private keys", async type => {
    const fixture = fixtureFetch([
      {
        request: { method: "POST", url: "https://api.github.com/app/installations/7/access_tokens" },
        response: { status: 201, body: { token: "token", expires_at: new Date(Date.now() + 3_600_000).toISOString() } },
      },
    ])
    await expect(githubAppCredentials({ appId: 9, privateKey: privateKeys(type), fetch: fixture.fetch as typeof fetch }).installationToken(7)).resolves.toMatchObject({ token: "token" })
    expect(fixture.calls[0]?.authorization).toMatch(/^Bearer /)
  })

  it("resolves app metadata and installation ids", async () => {
    const fixture = fixtureFetch([
      { request: { method: "GET", url: "https://api.github.com/app" }, response: { status: 200, body: { id: 12, slug: "vitehub" } } },
      { request: { method: "GET", url: "https://api.github.com/users/vitehub%5Bbot%5D" }, response: { status: 404, body: { message: "Not Found" } } },
      { request: { method: "GET", url: "https://api.github.com/repos/acme/app/installation" }, response: { status: 200, body: { id: 33 } } },
    ])
    const credentials = githubAppCredentials({ appId: 12, privateKey: privateKeys("pkcs8"), fetch: fixture.fetch as typeof fetch })
    await expect(credentials.app()).resolves.toEqual({ id: 12, slug: "vitehub", login: "vitehub[bot]", email: "vitehub[bot]@users.noreply.github.com" })
    await expect(credentials.installation("acme/app")).resolves.toBe(33)
  })

  it("lists the repositories of every active installation", async () => {
    const page = (ids: number[], archived = false) => ids.map(id => ({ id, name: `repo-${id}`, full_name: `acme/repo-${id}`, owner: { login: "acme" }, archived, private: false, fork: false }))
    const fixture = fixtureFetch([
      {
        request: { method: "GET", url: "https://api.github.com/app/installations?per_page=100" },
        response: { status: 200, body: [{ id: 1, account: { login: "acme" } }, { id: 2, account: { login: "paused" }, suspended_at: "2026-01-01T00:00:00Z" }] },
      },
      {
        request: { method: "POST", url: "https://api.github.com/app/installations/1/access_tokens" },
        response: { status: 201, body: { token: "installation-1", expires_at: new Date(Date.now() + 3_600_000).toISOString() } },
      },
      {
        request: { method: "GET", url: "https://api.github.com/installation/repositories?per_page=100" },
        response: { status: 200, headers: { link: '<https://api.github.com/installation/repositories?per_page=100&page=2>; rel="next"' }, body: { total_count: 3, repositories: page([1, 2]) } },
      },
      {
        request: { method: "GET", url: "https://api.github.com/installation/repositories?per_page=100&page=2" },
        response: { status: 200, body: { total_count: 3, repositories: page([3], true) } },
      },
    ])
    const credentials = githubAppCredentials({ appId: 77, privateKey: privateKeys("pkcs8"), fetch: fixture.fetch as typeof fetch })
    await expect(credentials.repositories()).resolves.toEqual([
      { repository: "acme/repo-1", installationId: 1, archived: false },
      { repository: "acme/repo-2", installationId: 1, archived: false },
      { repository: "acme/repo-3", installationId: 1, archived: true },
    ])
    expect(fixture.calls.filter(call => call.url.includes("/installation/repositories")).map(call => call.authorization)).toEqual(["Bearer installation-1", "Bearer installation-1"])
  })

  it("maps a missing installation to the existing diagnostic", async () => {
    const fixture = fixtureFetch([
      { request: { method: "GET", url: "https://api.github.com/repos/acme/app/installation" }, response: { status: 404, body: {} } },
    ])
    await expect(githubAppCredentials({ appId: 12, privateKey: privateKeys("pkcs1"), fetch: fixture.fetch as typeof fetch }).installation("acme/app"))
      .rejects.toMatchObject({ code: "FORGE_R0001" })
  })

  it("uses the GitLab and Forgejo API paths and token auth", async () => {
    const gitlab = fixtureFetch([{ request: { method: "GET", url: "https://gitlab.com/api/v4/projects/acme%2Fapp" }, response: { status: 200, body: {} } }])
    const forgejo = fixtureFetch([{ request: { method: "GET", url: "https://codeberg.org/api/v1/repos/acme/app" }, response: { status: 200, body: {} } }])
    await (await forgeProvider({ forge: "gitlab", token: "gitlab-token", fetch: gitlab.fetch as typeof fetch })).request("GET", "/projects/acme%2Fapp")
    await (await forgeProvider({ forge: "forgejo", token: "forgejo-token", fetch: forgejo.fetch as typeof fetch })).request("GET", "/repos/acme/app")
    expect(gitlab.calls[0]?.authorization).toBe("Bearer gitlab-token")
    expect(forgejo.calls[0]?.authorization).toBe("token forgejo-token")
  })

  it("blocks writes in read-only mode", async () => {
    const provider = await forgeProvider({ forge: "github", readOnly: true })
    expect(provider.can("threads.createComment", "pull_request")).toBe(false)
    await expect(provider.threads.createComment({ forge: "github", instance: "github.com", repo: { forge: "github", instance: "github.com", owner: "acme", name: "app" }, kind: "pull_request", number: "1" }, "body"))
      .rejects.toThrow()
  })

  it("mints one token for calls that start before the first mint ends", async () => {
    let calls = 0
    const fetcher: typeof fetch = async () => {
      calls++
      await new Promise(resolve => setTimeout(resolve, 10))
      return Response.json({ token: `token-${calls}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    }
    const credentials = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher })
    const tokens = await Promise.all(Array.from({ length: 8 }, () => credentials.installationToken(1)))
    expect(tokens.map(details => details.token)).toEqual(Array.from({ length: 8 }, () => "token-1"))
    expect(calls).toBe(1)
    await expect(credentials.installationToken(1, { refresh: true })).resolves.toMatchObject({ token: "token-2" })
    expect(calls).toBe(2)
  })

  it("keeps a shared token fetch while another caller waits for it", async () => {
    const controller = new AbortController()
    let markStarted!: (signal: AbortSignal | null | undefined) => void
    const started = new Promise<AbortSignal | null | undefined>((resolve) => { markStarted = resolve })
    let respond!: () => void
    const responded = new Promise<void>((resolve) => { respond = resolve })
    let calls = 0
    const fetcher: typeof fetch = async (_input, init) => {
      calls++
      markStarted(init?.signal)
      await responded
      return Response.json({ token: "shared", expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    }
    const credentials = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher })
    const pending = credentials.installationToken(1, { signal: controller.signal })
    const rejected = expect(pending).rejects.toThrow("cancelled")
    const signal = await started
    const other = credentials.installationToken(1)
    controller.abort(new Error("cancelled"))
    await rejected
    expect(signal?.aborted).toBe(false)
    respond()
    await expect(other).resolves.toMatchObject({ token: "shared" })
    await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "shared" })
    expect(calls).toBe(1)
  })

  it("cancels a token fetch when every caller stops waiting, and mints again for the next caller", async () => {
    const first = new AbortController()
    const second = new AbortController()
    let markStarted!: (signal: AbortSignal | null | undefined) => void
    const started = new Promise<AbortSignal | null | undefined>((resolve) => { markStarted = resolve })
    let calls = 0
    const fetcher: typeof fetch = async (_input, init) => {
      calls++
      if (calls > 1) return Response.json({ token: "retry", expires_at: new Date(Date.now() + 3_600_000).toISOString() })
      markStarted(init?.signal)
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
      })
    }
    const credentials = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher })
    const pending = [credentials.installationToken(1, { signal: first.signal }), credentials.installationToken(1, { signal: second.signal })]
    const rejected = pending.map(call => expect(call).rejects.toThrow("cancelled"))
    const signal = await started
    first.abort(new Error("cancelled"))
    await rejected[0]
    expect(signal?.aborted).toBe(false)
    second.abort(new Error("cancelled"))
    await rejected[1]
    expect(signal?.aborted).toBe(true)
    await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "retry" })
    expect(calls).toBe(2)
  })

  it("keeps the token of the next mint when a stopped mint answers later", async () => {
    const controller = new AbortController()
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const fetcher: typeof fetch = async () => {
      calls++
      const expires_at = new Date(Date.now() + 3_600_000).toISOString()
      if (calls > 1) return Response.json({ token: "replacement", expires_at })
      markStarted()
      await released
      return Response.json({ token: "abandoned", expires_at })
    }
    const credentials = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher })
    const abandoned = credentials.installationToken(1, { signal: controller.signal })
    const rejected = expect(abandoned).rejects.toThrow("cancelled")
    await started
    controller.abort(new Error("cancelled"))
    await rejected
    await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "replacement" })
    release()
    await new Promise(resolve => setTimeout(resolve, 10))
    await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "replacement" })
    expect(calls).toBe(2)
  })

  it("mints a token for each call on Cloudflare Workers until a token is cached", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    const controller = new AbortController()
    const signals: (AbortSignal | null | undefined)[] = []
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const fetcher: typeof fetch = async (_input, init) => {
      signals.push(init?.signal)
      const expires_at = new Date(Date.now() + 3_600_000).toISOString()
      if (signals.length > 1) return Response.json({ token: `token-${signals.length}`, expires_at })
      markStarted()
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
      })
    }
    const credentials = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher })
    const first = credentials.installationToken(1, { signal: controller.signal })
    const rejected = expect(first).rejects.toThrow("cancelled")
    await started
    const second = credentials.installationToken(1)
    controller.abort(new Error("cancelled"))
    await rejected
    expect(signals[0]?.aborted).toBe(true)
    await expect(second).resolves.toMatchObject({ token: "token-2" })
    await expect(credentials.installationToken(1)).resolves.toMatchObject({ token: "token-2" })
    expect(signals).toHaveLength(2)
  })

  it("rejects an aborted token request", async () => {
    const controller = new AbortController()
    const fetcher: typeof fetch = async (_input, init) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
    })
    const pending = githubAppCredentials({ appId: 1, privateKey: privateKeys("pkcs8"), fetch: fetcher }).installationToken(1, { signal: controller.signal })
    controller.abort(new Error("cancelled"))
    await expect(pending).rejects.toThrow("cancelled")
  })

  it("shares cold repository lookups across clients and retries after a shared failure", async () => {
    let calls = 0
    const input = {
      appId: 12,
      privateKey: privateKeys("pkcs8"),
      fetch: async () => ++calls === 1 ? Response.json({ message: "missing" }, { status: 404 }) : Response.json({ id: 42 }),
    }
    const first = githubAppCredentials(input)
    const second = githubAppCredentials(input)
    const lookup = () => Promise.allSettled([first.installation("acme/app"), second.installation("ACME/APP")])
    expect(await lookup()).toMatchObject(Array.from({ length: 2 }, () => ({ status: "rejected", reason: { code: "FORGE_R0001" } })))
    expect(calls).toBe(1)
    expect(await lookup()).toEqual(Array.from({ length: 2 }, () => ({ status: "fulfilled", value: 42 })))
    expect(calls).toBe(2)
  })

  it("lets a refresh replace a pending lookup even when the older request finishes last", async () => {
    let finish!: (response: Response) => void
    const slow = new Promise<Response>((resolve) => { finish = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    let calls = 0
    const credentials = githubAppCredentials({
      appId: 12,
      privateKey: privateKeys("pkcs8"),
      fetch: async () => {
        if (++calls > 1) return Response.json({ id: 43 })
        markStarted()
        return slow
      },
    })
    const older = credentials.installation("acme/app")
    await started
    await expect(credentials.installation("acme/app", { refresh: true })).resolves.toBe(43)
    finish(Response.json({ id: 42 }))
    await expect(older).resolves.toBe(42)
    await expect(credentials.installation("acme/app")).resolves.toBe(43)
    expect(calls).toBe(2)
  })

  it("keeps cancellable requests and Cloudflare Worker requests independent", async () => {
    let calls = 0
    const credentials = githubAppCredentials({
      appId: 12,
      privateKey: privateKeys("pkcs8"),
      fetch: async () => Response.json({ id: ++calls }),
    })
    await Promise.all([credentials.installation("acme/app"), credentials.installation("acme/app", new AbortController().signal)])
    expect(calls).toBe(2)
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    await Promise.all([credentials.installation("acme/web"), credentials.installation("acme/web")])
    expect(calls).toBe(4)
  })

  it("caches repo installation lookups with TTL, evicts on refresh and 401/403/404, and keeps 200 installation tokens in LRU", async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    try {
      let lookups = 0
      let mints = 0
      let lookupStatus = 200
      let resolvedId = 42
      const fetcher: typeof fetch = async (input) => {
        const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname
        if (path === "/repos/acme/cached/installation") {
          lookups++
          if (lookupStatus !== 200) return Response.json({ message: "fail" }, { status: lookupStatus })
          return Response.json({ id: resolvedId })
        }
        if (path.endsWith("/access_tokens")) {
          mints++
          return Response.json({ token: `tok-${mints}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
        }
        return Response.json({})
      }
      const credentials = githubAppCredentials({ appId: 505, privateKey: privateKeys("pkcs8"), fetch: fetcher })
      await expect(credentials.installation("acme/cached")).resolves.toBe(42)
      await expect(credentials.installation("ACME/CACHED")).resolves.toBe(42)
      expect(lookups).toBe(1)

      resolvedId = 43
      await expect(credentials.installation("acme/cached", { refresh: true })).resolves.toBe(43)
      expect(lookups).toBe(2)

      clock.mockReturnValue(now + 6 * 60_000)
      lookupStatus = 404
      await expect(credentials.installation("acme/cached")).rejects.toMatchObject({ code: "FORGE_R0001" })
      expect(lookups).toBe(3)
      lookupStatus = 200
      resolvedId = 44
      await expect(credentials.installation("acme/cached")).resolves.toBe(44)
      expect(lookups).toBe(4)

      for (let id = 1; id <= 200; id++) await credentials.installationToken(id)
      const signal = AbortSignal.abort(new Error("cancelled"))
      await expect(credentials.installation("acme/cached", signal)).rejects.toThrow("cancelled")
      await expect(credentials.installationToken(1, { signal })).rejects.toThrow("cancelled")
      const afterWarm = mints
      for (let id = 1; id <= 200; id++) await credentials.installationToken(id)
      expect(mints).toBe(afterWarm)
    }
    finally {
      clock.mockRestore()
    }
  })

  it("fetches repositories across installations concurrently while preserving installation order", async () => {
    let active = 0
    let peak = 0
    const fetcher: typeof fetch = async (input) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname
      if (path === "/app/installations") {
        return Response.json(Array.from({ length: 12 }, (_, i) => ({ id: i + 1, account: { login: `org-${i + 1}` } })))
      }
      if (path.endsWith("/access_tokens")) {
        const id = path.split("/")[3]
        return Response.json({ token: `tok-${id}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
      }
      if (path === "/installation/repositories") {
        active++
        peak = Math.max(peak, active)
        await new Promise(resolve => setTimeout(resolve, 10))
        active--
        const auth = input instanceof Request ? input.headers.get("authorization") : ""
        const id = auth?.replace("Bearer tok-", "") ?? "0"
        return Response.json({
          total_count: 1,
          repositories: [{ id: Number(id), name: `r-${id}`, full_name: `org-${id}/r-${id}`, owner: { login: `org-${id}` }, archived: false, private: false, fork: false }],
        })
      }
      return Response.json({})
    }
    const repos = await githubAppCredentials({ appId: 506, privateKey: privateKeys("pkcs8"), fetch: fetcher }).repositories()
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(8)
    expect(repos.map(r => r.installationId)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
  })
})
