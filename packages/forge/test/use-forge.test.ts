import { createHmac, createPublicKey, generateKeyPairSync, verify } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { checkForge, useForge } from "../src/index.ts"

import type { AddressInfo } from "node:net"
import type { IncomingMessage, Server } from "node:http"

interface FakeRequest {
  method: string
  path: string
  authorization: string | undefined
}

class FakeGitHub {
  readonly appId = "123"
  readonly privateKey: string
  readonly requests: FakeRequest[] = []
  readonly installations = new Map([["acme/web", 42]])
  tokenStatus = 201
  private readonly publicKey: ReturnType<typeof createPublicKey>
  private minted = 0
  private server: Server | undefined
  url = ""

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    this.privateKey = privateKey.export({ format: "pem", type: "pkcs8" }).toString()
    this.publicKey = publicKey
  }

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      const reply = (status: number, body: unknown) => {
        response.writeHead(status, { "content-type": "application/json" })
        response.end(JSON.stringify(body))
      }
      const path = new URL(request.url ?? "/", "http://localhost").pathname
      this.requests.push({ method: request.method ?? "GET", path, authorization: request.headers.authorization })
      const installation = path.match(/^\/repos\/([^/]+\/[^/]+)\/installation$/)
      const tokens = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/)

      if (path === "/app" || installation || tokens) {
        if (!this.validAppJwt(request)) return reply(401, { message: "A JSON web token could not be decoded" })
        if (path === "/app") return reply(200, { id: Number(this.appId), slug: "acme-bot" })
        if (installation) {
          const id = this.installations.get(installation[1]!)
          return id ? reply(200, { id }) : reply(404, { message: "Not Found" })
        }
        if (this.tokenStatus !== 201) return reply(this.tokenStatus, { message: "Bad credentials" })
        this.minted++
        return reply(201, { token: `ghs_${tokens![1]}_${this.minted}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
      }
      if (path === "/users/acme-bot%5Bbot%5D") {
        if (request.headers.authorization) return reply(401, { message: "A JSON web token could not be decoded" })
        return reply(200, { id: 900, login: "acme-bot[bot]" })
      }
      if (path === "/repos/acme/web") {
        if (!request.headers.authorization?.startsWith("Bearer ghs_42_")) return reply(401, { message: "Bad credentials" })
        return reply(200, { full_name: "acme/web" })
      }
      reply(404, { message: "Not Found" })
    })
    await new Promise<void>(resolve => this.server!.listen(0, "127.0.0.1", resolve))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    await new Promise<void>(resolve => this.server?.close(() => resolve()) ?? resolve())
  }

  count(method: string, path: string): number {
    return this.requests.filter(request => request.method === method && request.path === path).length
  }

  private validAppJwt(request: IncomingMessage): boolean {
    const jwt = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
    const [header, payload, signature] = jwt?.split(".") ?? []
    if (!header || !payload || !signature) return false
    const signed = verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), this.publicKey, Buffer.from(signature, "base64url"))
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
    return signed && typeof claims === "object" && claims !== null && "iss" in claims && String(claims.iss) === this.appId
  }
}

let github: FakeGitHub

async function startGitHub() {
  github = new FakeGitHub()
  await github.start()
}

async function stopGitHub() {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await github.stop()
}

function appEnv(extra: Record<string, string> = {}) {
  return { VITEHUB_GITHUB_APP_ID: github.appId, VITEHUB_GITHUB_PRIVATE_KEY: github.privateKey, ...extra }
}

describe("useForge() with a GitHub App", () => {
  beforeEach(startGitHub)
  afterEach(stopGitHub)

  it("mints an installation token for the repository and caches it", async () => {
    const forge = useForge({ baseUrl: github.url, env: appEnv() })
    expect(forge).toMatchObject({ kind: "github", auth: "app", baseUrl: github.url })

    const [error, token] = await forge.token({ repository: "acme/web" })
    expect(error).toBeUndefined()
    expect(token?.token).toBe("ghs_42_1")
    expect(token?.expiresAt?.getTime()).toBeGreaterThan(Date.now() + 3_000_000)

    await expect(useForge({ baseUrl: github.url, env: appEnv() }).token({ repository: "acme/web" }))
      .resolves.toEqual([undefined, { token: "ghs_42_1", expiresAt: token?.expiresAt }])
    expect(github.count("POST", "/app/installations/42/access_tokens")).toBe(1)

    await expect(forge.token({ repository: "acme/web", refresh: true })).resolves.toMatchObject([undefined, { token: "ghs_42_2" }])
    expect(github.count("POST", "/app/installations/42/access_tokens")).toBe(2)
  })

  it("uses VITEHUB_GITHUB_INSTALLATION_ID for VITEHUB_GITHUB_APP_OWNER without a lookup", async () => {
    const forge = useForge({ baseUrl: github.url, env: appEnv({ VITEHUB_GITHUB_INSTALLATION_ID: "7", VITEHUB_GITHUB_APP_OWNER: "Acme" }) })

    await expect(forge.token()).resolves.toMatchObject([undefined, { token: "ghs_7_1" }])
    await expect(forge.token({ repository: "acme/web" })).resolves.toMatchObject([undefined, { token: "ghs_7_1" }])
    expect(github.count("GET", "/repos/acme/web/installation")).toBe(0)
  })

  it("uses the installation of the call before the routing, and mints a token that lasts minLifetime", async () => {
    const forge = useForge({ baseUrl: github.url, env: appEnv({ VITEHUB_GITHUB_INSTALLATION_ID: "7", VITEHUB_GITHUB_APP_OWNER: "acme" }) })

    await expect(forge.token({ repository: "acme/web", installation: 55 })).resolves.toMatchObject([undefined, { token: "ghs_55_1" }])
    await expect(forge.token({ installation: 55, minLifetime: 30 * 60_000 })).resolves.toMatchObject([undefined, { token: "ghs_55_1" }])
    await expect(forge.token({ installation: 55, minLifetime: 2 * 3_600_000 })).resolves.toMatchObject([undefined, { token: "ghs_55_2" }])
    expect(github.count("GET", "/repos/acme/web/installation")).toBe(0)
    expect(github.count("POST", "/app/installations/7/access_tokens")).toBe(0)
  })

  it("routes each repository owner to its installation", async () => {
    github.installations.set("third/app", 11)
    const forge = useForge({
      baseUrl: github.url,
      env: appEnv({ VITEHUB_GITHUB_INSTALLATION_ID: "7", VITEHUB_GITHUB_APP_OWNER: "acme", VITEHUB_GITHUB_APP_INSTALLATIONS: "{\"Other\":9}" }),
    })

    await expect(forge.token({ repository: "acme/web" })).resolves.toMatchObject([undefined, { token: "ghs_7_1" }])
    await expect(forge.token({ repository: "other/api" })).resolves.toMatchObject([undefined, { token: expect.stringMatching(/^ghs_9_/) }])
    await expect(forge.token({ repository: "third/app" })).resolves.toMatchObject([undefined, { token: expect.stringMatching(/^ghs_11_/) }])
    expect(github.count("GET", "/repos/third/app/installation")).toBe(1)
    expect(github.count("GET", "/repos/other/api/installation")).toBe(0)
  })

  it("looks up owners whose names are Object properties", async () => {
    github.installations.set("constructor/app", 12)
    github.installations.set("__proto__/app", 13)
    const forge = useForge({ baseUrl: github.url, env: appEnv({ VITEHUB_GITHUB_APP_INSTALLATIONS: "{\"__proto__\":14}" }) })

    await expect(forge.token({ repository: "constructor/app" })).resolves.toMatchObject([undefined, { token: expect.stringMatching(/^ghs_12_/) }])
    await expect(forge.token({ repository: "__proto__/app" })).resolves.toMatchObject([undefined, { token: expect.stringMatching(/^ghs_14_/) }])
  })

  it("reads an escaped key, a key file, and the FORGES_ names", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vitehub-forge-"))
    try {
      const keyFile = join(dir, "app.pem")
      await writeFile(keyFile, github.privateKey)
      const escaped = { VITEHUB_GITHUB_APP_ID: github.appId, VITEHUB_GITHUB_PRIVATE_KEY: github.privateKey.replace(/\n/g, "\\n") }
      const fromFile = { VITEHUB_GITHUB_APP_ID: github.appId, VITEHUB_GITHUB_PRIVATE_KEY_PATH: keyFile }
      const fromForges = { FORGES_GITHUB_APP_ID: github.appId, FORGES_GITHUB_PRIVATE_KEY: await readFile(keyFile, "utf8") }

      for (const env of [escaped, fromFile, fromForges]) {
        await expect(useForge({ baseUrl: github.url, env }).token({ repository: "acme/web", refresh: true }))
          .resolves.toMatchObject([undefined, { token: expect.stringMatching(/^ghs_42_/) }])
      }
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("gives a forges provider that calls the API with the installation token", async () => {
    const [error, provider] = await useForge({ baseUrl: github.url, env: appEnv() }).provider({ repository: "acme/web" })
    expect(error).toBeUndefined()

    const response = await provider!.request<{ full_name: string }>("GET", "/repos/acme/web")
    expect(response.data.full_name).toBe("acme/web")
    expect(github.requests.at(-1)?.authorization).toBe("Bearer ghs_42_1")
  })

  it("names the App, its bot user, and the bot's commit email, once per App", async () => {
    const identity = { id: 123, slug: "acme-bot", login: "acme-bot[bot]", email: "900+acme-bot[bot]@users.noreply.github.com" }
    await expect(useForge({ baseUrl: github.url, env: appEnv() }).app()).resolves.toEqual([undefined, identity])
    await expect(useForge({ baseUrl: github.url, env: appEnv() }).app()).resolves.toEqual([undefined, identity])
    expect(github.count("GET", "/app")).toBe(1)
    expect(github.count("GET", "/users/acme-bot%5Bbot%5D")).toBe(1)
  })

  it("returns FORGE_APP_NOT_INSTALLED when the App cannot reach the repository", async () => {
    const [error, token] = await useForge({ baseUrl: github.url, env: appEnv() }).token({ repository: "acme/private" })

    expect(token).toBeUndefined()
    expect(error).toMatchObject({
      code: "FORGE_APP_NOT_INSTALLED",
      why: "The GitHub App is not installed on acme/private.",
      docs: "https://vitehub.dev/docs/forge/diagnostics/forge_app_not_installed",
    })
  })

  it("returns FORGE_REQUEST_FAILED when GitHub rejects the token request", async () => {
    github.tokenStatus = 401
    const [error] = await useForge({ baseUrl: github.url, env: appEnv() }).token({ repository: "acme/web" })

    expect(error).toMatchObject({ code: "FORGE_REQUEST_FAILED", why: "POST /app/installations/42/access_tokens failed with HTTP 401." })
    expect(JSON.stringify(error)).not.toContain("BEGIN PRIVATE KEY")
  })

  it.each([401, 403, 404])("evicts cached repo installation after HTTP %i from token minting so the next call re-resolves", async (status) => {
    const forge = useForge({ baseUrl: github.url, env: appEnv() })
    await expect(forge.token({ repository: "acme/web" })).resolves.toMatchObject([undefined, { token: "ghs_42_1" }])
    await expect(forge.token({ repository: "acme/web" })).resolves.toMatchObject([undefined, { token: "ghs_42_1" }])
    expect(github.count("GET", "/repos/acme/web/installation")).toBe(1)

    github.tokenStatus = status
    const [error] = await forge.token({ repository: "acme/web", refresh: true })
    expect(error).toMatchObject({ code: "FORGE_REQUEST_FAILED" })
    expect(github.count("GET", "/repos/acme/web/installation")).toBe(2)

    github.tokenStatus = 201
    github.installations.set("acme/web", 99)
    await expect(forge.token({ repository: "acme/web" })).resolves.toMatchObject([undefined, { token: expect.stringMatching(/^ghs_99_/) }])
    expect(github.count("GET", "/repos/acme/web/installation")).toBe(3)
  })

  it("returns FORGE_REQUEST_FAILED when the private key does not belong to the App", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString()
    const [error] = await useForge({ baseUrl: github.url, env: appEnv({ VITEHUB_GITHUB_PRIVATE_KEY: other }) }).app()

    expect(error).toMatchObject({ code: "FORGE_REQUEST_FAILED", why: "GET /app failed with HTTP 401." })
  })

  it("rejects with the abort reason", async () => {
    const reason = new Error("stop")
    await expect(useForge({ baseUrl: github.url, env: appEnv() }).token({ repository: "acme/web", signal: AbortSignal.abort(reason) }))
      .rejects.toBe(reason)
  })

  it("throws config errors", async () => {
    expect(() => useForge({ env: {} })).toThrow(expect.objectContaining({ code: "FORGE_MISSING_ENV" }))
    expect(() => useForge({ env: { VITEHUB_GITHUB_APP_ID: "123" } }))
      .toThrow(expect.objectContaining({ code: "FORGE_MISSING_ENV", why: "The github Forge has no credentials. It reads VITEHUB_GITHUB_PRIVATE_KEY or VITEHUB_GITHUB_PRIVATE_KEY_PATH." }))
    expect(() => useForge({ env: { VITEHUB_GITHUB_PRIVATE_KEY: github.privateKey } }))
      .toThrow(expect.objectContaining({ code: "FORGE_MISSING_ENV", why: "The github Forge has no credentials. It reads VITEHUB_GITHUB_APP_ID." }))
    expect(() => useForge({ env: appEnv({ VITEHUB_GITHUB_INSTALLATION_ID: "acme", VITEHUB_GITHUB_APP_OWNER: "acme" }) }))
      .toThrow(expect.objectContaining({ code: "FORGE_INVALID_ENV" }))
    expect(() => useForge({ env: appEnv({ VITEHUB_GITHUB_INSTALLATION_ID: "7" }) }))
      .toThrow(expect.objectContaining({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("VITEHUB_GITHUB_INSTALLATION_ID needs VITEHUB_GITHUB_APP_OWNER") }))
    for (const value of ["[7]", "{\"acme\":0}", "not json"]) {
      expect(() => useForge({ env: appEnv({ VITEHUB_GITHUB_APP_INSTALLATIONS: value }) }))
        .toThrow(expect.objectContaining({ code: "FORGE_INVALID_ENV" }))
    }
    await expect(useForge({ baseUrl: github.url, env: appEnv() }).token())
      .rejects.toMatchObject({ code: "FORGE_MISSING_INSTALLATION" })
    await expect(useForge({ env: { VITEHUB_GITHUB_APP_ID: "1", VITEHUB_GITHUB_PRIVATE_KEY_PATH: "/missing/app.pem" } }).token({ repository: "acme/web" }))
      .rejects.toMatchObject({ code: "FORGE_INVALID_ENV" })
    expect(github.requests).toEqual([])
  })
})

describe("useForge() with a token", () => {
  beforeEach(startGitHub)
  afterEach(stopGitHub)

  it.each(["token", "provider"] as const)("%s rejects with the abort reason", async (method) => {
    const forge = useForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp_token" } })
    const reason = new Error("stop")

    await expect(forge[method]({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  })

  it("provider rejects when cancelled while obtaining the token", async () => {
    const forge = useForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp_token" } })
    const controller = new AbortController()
    const reason = new Error("stop")

    const provider = forge.provider({ signal: controller.signal })
    controller.abort(reason)

    await expect(provider).rejects.toBe(reason)
  })

  it("provider rejects when cancelled while loading the provider", async () => {
    const forge = useForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp_token" } })
    const controller = new AbortController()
    const reason = new Error("stop")

    const provider = forge.provider({ signal: controller.signal })
    queueMicrotask(() => controller.abort(reason))

    await expect(provider).rejects.toBe(reason)
  })

  it("returns VITEHUB_GITHUB_TOKEN and throws FORGE_NOT_APP for app()", async () => {
    const forge = useForge({ env: { VITEHUB_GITHUB_TOKEN: " ghp_token " } })

    expect(forge.auth).toBe("token")
    await expect(forge.token()).resolves.toEqual([undefined, { token: "ghp_token", expiresAt: undefined }])
    await expect(forge.app()).rejects.toMatchObject({ code: "FORGE_NOT_APP" })
  })

  it("reads process.env by default", async () => {
    vi.stubEnv("VITEHUB_GITHUB_TOKEN", "ghp_from_process")
    await expect(useForge().token()).resolves.toEqual([undefined, { token: "ghp_from_process", expiresAt: undefined }])
  })

  it("reads the GitHub Enterprise Server API base", async () => {
    const urls: string[] = []
    const fetcher: typeof fetch = async (input, init) => {
      urls.push(new Request(input, init).url)
      return Response.json({ id: 1, name: "web", owner: { login: "acme" } })
    }
    const forge = useForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp", VITEHUB_GITHUB_BASE_URL: "https://github.example.test/api/v3" }, fetch: fetcher })
    expect(forge.baseUrl).toBe("https://github.example.test/api/v3")

    const [error, provider] = await forge.provider({ repository: "acme/web" })
    expect(error).toBeUndefined()
    await provider!.request("GET", "/repos/acme/web")
    expect(urls).toEqual(["https://github.example.test/api/v3/repos/acme/web"])
  })

  it("reads the GitLab and Forgejo names", async () => {
    const gitlab = useForge({ forge: "gitlab", env: { VITEHUB_GITLAB_TOKEN: "glpat", VITEHUB_GITLAB_BASE_URL: "https://gitlab.example.test" } })
    expect(gitlab).toMatchObject({ kind: "gitlab", auth: "token", baseUrl: "https://gitlab.example.test" })
    await expect(gitlab.token()).resolves.toEqual([undefined, { token: "glpat", expiresAt: undefined }])

    expect(() => useForge({ forge: "forgejo", env: { VITEHUB_GITHUB_TOKEN: "ghp" } }))
      .toThrow(expect.objectContaining({ code: "FORGE_MISSING_ENV", why: "The forgejo Forge has no credentials. It reads VITEHUB_FORGEJO_TOKEN." }))
  })

  it("reads the Gitea names and calls the Gitea API of the instance", async () => {
    const requests: Array<{ authorization: string | null, url: string }> = []
    const fetcher: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      requests.push({ authorization: request.headers.get("authorization"), url: request.url })
      return Response.json({ id: 1, name: "web", owner: { login: "acme" } })
    }
    const forge = useForge({ forge: "gitea", env: { VITEHUB_GITEA_TOKEN: "gitea-token", VITEHUB_GITEA_BASE_URL: "https://git.example.test" }, fetch: fetcher })
    expect(forge).toMatchObject({ kind: "gitea", auth: "token", baseUrl: "https://git.example.test" })

    const [error, provider] = await forge.provider()
    expect(error).toBeUndefined()
    expect(provider!.forge).toBe("gitea")
    await provider!.request("GET", "/repos/acme/web")
    expect(requests).toEqual([{ authorization: "token gitea-token", url: "https://git.example.test/api/v1/repos/acme/web" }])

    expect(() => useForge({ forge: "gitea", env: {} }))
      .toThrow(expect.objectContaining({ code: "FORGE_MISSING_ENV", why: "The gitea Forge has no credentials. It reads VITEHUB_GITEA_TOKEN." }))
  })

  it.each([
    { VITEHUB_GITEA_WEBHOOK_SECRET: "gitea-secret", FORGES_GITEA_WEBHOOK_SECRET: "fallback-secret" },
    { FORGES_GITEA_WEBHOOK_SECRET: "gitea-secret" },
  ])("verifies Gitea webhooks with env %o", async (env) => {
    const [error, provider] = await useForge({ forge: "gitea", env: { VITEHUB_GITEA_TOKEN: "token", ...env } }).provider()
    expect(error).toBeUndefined()

    const body = JSON.stringify({ ref: "refs/heads/main" })
    const signature = createHmac("sha256", "gitea-secret").update(body).digest("hex")
    const headers = { "x-gitea-signature": signature }
    expect(await provider!.webhooks.verify({ headers, body })).toBe(true)
    expect(await provider!.webhooks.verify({ headers, body: "{}" })).toBe(false)
  })

  it.each(["github", "gitlab", "forgejo", "gitea"] as const)("sends a User-Agent from a %s provider on Cloudflare Workers", async (kind) => {
    vi.stubGlobal("WorkerGlobalScope", class {})
    const agents: Array<string | null> = []
    const fetcher: typeof fetch = async (input, init) => {
      agents.push(new Request(input, init).headers.get("user-agent"))
      return Response.json({})
    }
    const name = kind.toUpperCase()
    const [, provider] = await useForge({ forge: kind, env: { [`VITEHUB_${name}_TOKEN`]: "token", [`VITEHUB_${name}_BASE_URL`]: "https://forge.example.test" }, fetch: fetcher }).provider()
    await provider!.request("GET", "/user")
    expect(agents).toEqual(["vitehub"])
  })
})

it("documents each Forge error code with a heading or a link to its diagnostic page", async () => {
  const page = await readFile(new URL("../../../docs/content/docs/forge/limits-and-errors.md", import.meta.url), "utf8")
  const { forgeErrors } = await import("../src/errors.ts")
  for (const code of Object.keys(forgeErrors)) {
    if (page.includes(`\n### ${code}\n`)) continue
    expect(page, code).toContain(`[\`${code}\`](/docs/forge/diagnostics/${code.toLowerCase()})`)
  }
})

describe("checkForge()", () => {
  it("returns how the Forge signs in and sends no request", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    expect(await checkForge({ env: { VITEHUB_GITHUB_TOKEN: "ghp_token" } })).toEqual([undefined, { kind: "github", auth: "token", user: false }])
    expect(await checkForge({ forge: "gitlab", env: { VITEHUB_GITLAB_TOKEN: "glpat" } })).toEqual([undefined, { kind: "gitlab", auth: "token", user: false }])
    expect(await checkForge({ fetch, env: { VITEHUB_GITHUB_APP_ID: "1", VITEHUB_GITHUB_PRIVATE_KEY: new FakeGitHub().privateKey.replaceAll("\n", "\\n") } }))
      .toEqual([undefined, { kind: "github", auth: "app", user: false }])
    const [malformed, result] = await checkForge({ fetch, env: { VITEHUB_GITHUB_APP_ID: "1", VITEHUB_GITHUB_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----" } })
    expect(result).toBeUndefined()
    expect(malformed).toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("VITEHUB_GITHUB_PRIVATE_KEY") })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(["github", "gitlab", "forgejo", "gitea"] as const)("checks the effective %s base URL", async (forge) => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const prefix = `VITEHUB_${forge.toUpperCase()}`
    const env = { [`${prefix}_TOKEN`]: "token", [`${prefix}_BASE_URL`]: "git.example.test" }
    const [invalid, result] = await checkForge({ forge, env, fetch })
    expect(result).toBeUndefined()
    expect(invalid).toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining(`${prefix}_BASE_URL`) })
    expect(await checkForge({ forge, env, fetch, baseUrl: "https://git.example.test" }))
      .toEqual([undefined, { kind: forge, auth: "token", user: false }])
    const [override] = await checkForge({ forge, env, fetch, baseUrl: "https://git.example.test?bad=1" })
    expect(override).toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("baseUrl") })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("validates the same credentials it resolves from an env callback", async () => {
    const values = new Map([["VITEHUB_GITHUB_APP_ID", "1"], ["VITEHUB_GITHUB_PRIVATE_KEY_PATH", tmpdir()]])
    const env = (name: string) => {
      const value = values.get(name)
      values.delete(name)
      return value
    }
    const [error, result] = await checkForge({ env })
    expect(result).toBeUndefined()
    expect(error).toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("VITEHUB_GITHUB_PRIVATE_KEY_PATH") })
  })

  it("returns the config error that useForge() throws", async () => {
    const [missing, none] = await checkForge({ env: {} })
    expect(none).toBeUndefined()
    expect(missing).toMatchObject({ code: "FORGE_MISSING_ENV", fix: expect.any(String) })
    const [noKey] = await checkForge({ env: { VITEHUB_GITHUB_APP_ID: "1" } })
    expect(noKey?.code).toBe("FORGE_MISSING_ENV")
    const [badRouting] = await checkForge({ env: { VITEHUB_GITHUB_APP_ID: "1", VITEHUB_GITHUB_PRIVATE_KEY: "key", VITEHUB_GITHUB_INSTALLATION_ID: "7" } })
    expect(badRouting?.code).toBe("FORGE_INVALID_ENV")
  })

  it("reads the private key file that the first token would read", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const dir = await mkdtemp(join(tmpdir(), "forge-check-"))
    try {
      const empty = join(dir, "empty.pem")
      const key = join(dir, "app.pem")
      await writeFile(empty, "")
      await writeFile(key, "-----BEGIN PRIVATE KEY-----")
      const [unreadable] = await checkForge({ fetch, env: { VITEHUB_GITHUB_APP_ID: "1", VITEHUB_GITHUB_PRIVATE_KEY_PATH: join(dir, "missing.pem") } })
      expect(unreadable).toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("cannot be read") })
      const [blank] = await checkForge({ env: { VITEHUB_GITHUB_APP_ID: "1", VITEHUB_GITHUB_PRIVATE_KEY_PATH: empty } })
      expect(blank).toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("empty file") })
      const env = { VITEHUB_GITHUB_APP_ID: "1", VITEHUB_GITHUB_PRIVATE_KEY_PATH: key }
      const [malformed, result] = await checkForge({ env, fetch })
      expect(result).toBeUndefined()
      expect(malformed).toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("VITEHUB_GITHUB_PRIVATE_KEY_PATH") })
      await writeFile(key, new FakeGitHub().privateKey)
      expect(await checkForge({ env, fetch }))
        .toEqual([undefined, { kind: "github", auth: "app", user: false }])
      expect(fetch).not.toHaveBeenCalled()
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
