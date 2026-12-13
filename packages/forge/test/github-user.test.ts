import { afterEach, describe, expect, it, vi } from "vitest"

import { checkForge, githubUser, useForge } from "../src/index.ts"

interface Sent {
  method: string
  url: string
  accept: string | null
  authorization: string | null
  body: Record<string, string>
}

const userEnv = { VITEHUB_GITHUB_TOKEN: "ghp_app", VITEHUB_GITHUB_CLIENT_ID: "Iv1.client", VITEHUB_GITHUB_CLIENT_SECRET: "secret" }

function fakeGitHub(token: () => Response, user: () => Response = () => Response.json({ login: "octocat", id: 1 })) {
  const sent: Sent[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const text = await request.text()
    sent.push({
      method: request.method,
      url: request.url,
      accept: request.headers.get("accept"),
      authorization: request.headers.get("authorization"),
      body: Object.fromEntries(new URLSearchParams(text)),
    })
    return new URL(request.url).pathname.endsWith("/login/oauth/access_token") ? token() : user()
  }
  return { sent, fetcher }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("forge.user", () => {
  it("can request user authorization without an installation or a service token", () => {
    const user = githubUser({ clientId: "id", clientSecret: "secret", userAgent: "example" })
    const url = new URL(user.authorizeUrl({ redirectUri: "https://example.test/callback", state: "state" }))
    expect(url.searchParams.get("client_id")).toBe("id")
    expect(url.searchParams.has("client_secret")).toBe(false)
  })

  it("is set only for GitHub with the client ID and secret", () => {
    expect(useForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp" } }).user).toBeUndefined()
    expect(useForge({ env: userEnv }).user).toBeDefined()
    expect(useForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp", FORGES_GITHUB_CLIENT_ID: "id", FORGES_GITHUB_CLIENT_SECRET: "secret" } }).user).toBeDefined()
    expect(useForge({ forge: "gitlab", env: { VITEHUB_GITLAB_TOKEN: "glpat", ...userEnv } }).user).toBeUndefined()
  })

  it.each(["VITEHUB_GITHUB_CLIENT_ID", "VITEHUB_GITHUB_CLIENT_SECRET"])("keeps token auth available with only %s", async (name) => {
    const forge = useForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp", [name]: "value" } })
    expect(forge.user).toBeUndefined()
    expect(await forge.token()).toEqual([undefined, { token: "ghp", expiresAt: undefined }])
  })

  it.each([
    [undefined, "https://github.com/login/oauth/authorize"],
    ["https://api.github.com", "https://github.com/login/oauth/authorize"],
    ["https://github.example.test/api/v3", "https://github.example.test/login/oauth/authorize"],
    ["https://api.git.example.test:8443/api/v3", "https://api.git.example.test:8443/login/oauth/authorize"],
    ["https://api.acme.ghe.com", "https://acme.ghe.com/login/oauth/authorize"],
  ])("builds the authorize URL for the API base %s", (baseUrl, page) => {
    const user = useForge({ env: { ...userEnv, ...(baseUrl ? { VITEHUB_GITHUB_BASE_URL: baseUrl } : {}) } }).user!
    const url = new URL(user.authorizeUrl({ redirectUri: "https://app.example.test/callback?x=1", state: "s t" }))
    expect(`${url.origin}${url.pathname}`).toBe(page)
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: "Iv1.client", redirect_uri: "https://app.example.test/callback?x=1", state: "s t" })
  })

  it("exchanges a code for a user token and reads who the person is", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-03T10:00:00Z"), toFake: ["Date"] })
    const { sent, fetcher } = fakeGitHub(() => Response.json({
      access_token: "ghu_user",
      expires_in: 28800,
      refresh_token: "ghr_refresh",
      refresh_token_expires_in: 15897600,
      token_type: "bearer",
      scope: "",
    }))
    const user = useForge({ env: userEnv, fetch: fetcher }).user!

    const [error, grant] = await user.exchange({ code: "abc", redirectUri: "https://app.example.test/callback" })

    expect(error).toBeUndefined()
    expect(grant).toEqual({
      token: "ghu_user",
      expiresAt: new Date("2026-12-03T18:00:00Z"),
      refreshToken: "ghr_refresh",
      refreshTokenExpiresAt: new Date(Date.parse("2026-12-03T10:00:00Z") + 15897600_000),
      login: "octocat",
      id: 1,
    })
    expect(sent).toEqual([
      {
        method: "POST",
        url: "https://github.com/login/oauth/access_token",
        accept: "application/json",
        authorization: null,
        body: { client_id: "Iv1.client", client_secret: "secret", code: "abc", redirect_uri: "https://app.example.test/callback" },
      },
      expect.objectContaining({ method: "GET", url: "https://api.github.com/user", authorization: "Bearer ghu_user" }),
    ])
  })

  it("returns no expiry or refresh token when the App has token expiry off", async () => {
    const { fetcher } = fakeGitHub(() => Response.json({ access_token: "ghu_user", token_type: "bearer", scope: "" }))
    const [, grant] = await useForge({ env: userEnv, fetch: fetcher }).user!.exchange({ code: "abc", redirectUri: "https://app.example.test/callback" })
    expect(grant).toMatchObject({ token: "ghu_user", expiresAt: undefined, refreshToken: undefined, refreshTokenExpiresAt: undefined })
  })

  it("refreshes a user token on the GitHub Enterprise Server web host", async () => {
    const { sent, fetcher } = fakeGitHub(() => Response.json({ access_token: "ghu_new", expires_in: 28800, refresh_token: "ghr_new", refresh_token_expires_in: 15897600 }))
    const user = useForge({ env: { ...userEnv, VITEHUB_GITHUB_BASE_URL: "https://api.git.example.test/api/v3" }, fetch: fetcher }).user!

    const [error, grant] = await user.refresh({ refreshToken: "ghr_old" })

    expect(error).toBeUndefined()
    expect(grant).toMatchObject({ token: "ghu_new", refreshToken: "ghr_new", login: "octocat", id: 1 })
    expect(sent.map(request => request.url)).toEqual(["https://api.git.example.test/login/oauth/access_token", "https://api.git.example.test/api/v3/user"])
    expect(sent[0]!.body).toEqual({ client_id: "Iv1.client", client_secret: "secret", grant_type: "refresh_token", refresh_token: "ghr_old" })
  })

  it("returns FORGE_USER_AUTH_FAILED when GitHub answers HTTP 200 with an error", async () => {
    const { sent, fetcher } = fakeGitHub(() => Response.json({ error: "bad_verification_code", error_description: "The code passed is incorrect or expired." }))
    const [error, grant] = await useForge({ env: userEnv, fetch: fetcher }).user!.exchange({ code: "old", redirectUri: "https://app.example.test/callback" })
    expect(grant).toBeUndefined()
    expect(error).toMatchObject({ code: "FORGE_USER_AUTH_FAILED", why: expect.stringContaining("The code passed is incorrect or expired. (bad_verification_code)") })
    expect(sent).toHaveLength(1)
  })

  it("returns FORGE_REQUEST_FAILED when the token request fails", async () => {
    const { fetcher } = fakeGitHub(() => new Response("unavailable", { status: 503 }))
    const [error] = await useForge({ env: userEnv, fetch: fetcher }).user!.refresh({ refreshToken: "ghr" })
    expect(error).toMatchObject({ code: "FORGE_REQUEST_FAILED", why: "POST /login/oauth/access_token failed with HTTP 503." })

    const [network] = await useForge({ env: userEnv, fetch: async () => { throw new TypeError("fetch failed") } }).user!.refresh({ refreshToken: "ghr" })
    expect(network).toMatchObject({ code: "FORGE_REQUEST_FAILED", cause: expect.any(TypeError) })
  })

  it("returns FORGE_REQUEST_FAILED when GET /user fails", async () => {
    const { fetcher } = fakeGitHub(() => Response.json({ access_token: "ghu_user" }), () => Response.json({ message: "Bad credentials" }, { status: 401 }))
    const [error] = await useForge({ env: userEnv, fetch: fetcher }).user!.exchange({ code: "abc", redirectUri: "https://app.example.test/callback" })
    expect(error).toMatchObject({ code: "FORGE_REQUEST_FAILED", why: "GET /user failed with HTTP 401." })
  })

  it("rejects with the abort reason", async () => {
    const reason = new Error("cancelled")
    const fetch = vi.fn<typeof globalThis.fetch>()
    await expect(useForge({ env: userEnv, fetch }).user!.exchange({ code: "abc", redirectUri: "https://app.example.test/callback", signal: AbortSignal.abort(reason) }))
      .rejects.toBe(reason)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("gives a provider that acts as the person", async () => {
    const { sent, fetcher } = fakeGitHub(() => Response.json({}), () => Response.json({ id: 7 }))
    const provider = useForge({ env: userEnv, fetch: fetcher }).user!.provider({ token: "ghu_user" })
    expect(provider.forge).toBe("github")
    await provider.request("POST", "/repos/acme/web/pulls/1/reviews", { body: { event: "COMMENT", body: "Looks good." } })
    expect(sent).toEqual([expect.objectContaining({ method: "POST", url: "https://api.github.com/repos/acme/web/pulls/1/reviews", authorization: "Bearer ghu_user" })])
  })
})

describe("checkForge() user auth", () => {
  it("reports whether forge.user is set", async () => {
    expect(await checkForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp" } })).toEqual([undefined, { kind: "github", auth: "token", user: false }])
    expect(await checkForge({ env: userEnv })).toEqual([undefined, { kind: "github", auth: "token", user: true }])
    expect(await checkForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp", VITEHUB_GITHUB_CLIENT_ID: "id" } }))
      .toEqual([undefined, { kind: "github", auth: "token", user: false }])
  })
})
