import { describe, expect, it, vi } from "vitest"

import { awsWebIdentityCredentials, entraClientAssertionToken, googleWorkloadIdentityToken } from "../src/runtime/oidc-exchange.ts"

const fail = (message: string) => new Error(message)

const stsXml = (key: string, expiration: string) => `<AssumeRoleWithWebIdentityResponse><AssumeRoleWithWebIdentityResult><Credentials>
<AccessKeyId>${key}</AccessKeyId><SecretAccessKey>secret-${key}</SecretAccessKey><SessionToken>session-${key}</SessionToken><Expiration>${expiration}</Expiration>
</Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`

function clock(start: number) {
  let time = start
  return { advance: (seconds: number) => { time += seconds * 1000 }, now: () => time }
}

describe("awsWebIdentityCredentials", () => {
  it("rejects a region that changes the STS host before reading the token", () => {
    const token = vi.fn(async () => "oidc")
    expect(() => awsWebIdentityCredentials({ fail, region: "example.invalid/path", roleArn: "arn", token })).toThrow("AWS region name")
    expect(token).not.toHaveBeenCalled()
  })

  it("sends the current identity token to the regional STS endpoint", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(stsXml("AKIA1", "2026-01-01T01:00:00Z")))
    const credentials = awsWebIdentityCredentials({ fail, fetch, now: () => Date.parse("2026-01-01T00:00:00Z"), region: "eu-west-1", roleArn: "arn:aws:iam::1:role/app", token: async () => "oidc-1" })
    await expect(credentials()).resolves.toEqual({ accessKeyId: "AKIA1", expiresAt: Date.parse("2026-01-01T01:00:00Z"), secretAccessKey: "secret-AKIA1", sessionToken: "session-AKIA1" })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("https://sts.eu-west-1.amazonaws.com/")
    expect(init?.redirect).toBe("manual")
    const body = new URLSearchParams(String(init?.body))
    expect(Object.fromEntries(body)).toMatchObject({ Action: "AssumeRoleWithWebIdentity", DurationSeconds: "3600", RoleArn: "arn:aws:iam::1:role/app", WebIdentityToken: "oidc-1" })
  })

  it("keeps credentials until five minutes remain, then renews with a fresh identity token", async () => {
    const time = clock(Date.parse("2026-01-01T00:00:00Z"))
    const tokens = ["oidc-1", "oidc-2"]
    const token = vi.fn(async () => tokens.shift()!)
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const key = new URLSearchParams(String(init?.body)).get("WebIdentityToken")!
      return new Response(stsXml(key, new Date(time.now() + 3600_000).toISOString()))
    })
    const credentials = awsWebIdentityCredentials({ fail, fetch, now: time.now, roleArn: "arn:aws:iam::1:role/app", token })
    expect((await credentials()).accessKeyId).toBe("oidc-1")
    time.advance(54 * 60)
    expect((await credentials()).accessKeyId).toBe("oidc-1")
    time.advance(2 * 60)
    expect((await credentials()).accessKeyId).toBe("oidc-2")
    expect(token).toHaveBeenCalledTimes(2)
  })

  it("renews early when the caller needs a longer lifetime", async () => {
    const time = clock(0)
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(stsXml("AKIA", new Date(time.now() + 3600_000).toISOString())))
    const credentials = awsWebIdentityCredentials({ fail, fetch, now: time.now, roleArn: "arn", token: async () => "oidc" })
    await credentials()
    time.advance(30 * 60)
    await credentials(10 * 60)
    expect(fetch).toHaveBeenCalledTimes(1)
    await credentials(45 * 60)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("shares one exchange between callers that ask at the same time", async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      await gate
      return new Response(stsXml("AKIA", "2999-01-01T00:00:00Z"))
    })
    const credentials = awsWebIdentityCredentials({ fail, fetch, roleArn: "arn", token: async () => "oidc" })
    const pending = [credentials(), credentials(), credentials()]
    release()
    const [first, ...rest] = await Promise.all(pending)
    expect(rest).toEqual([first, first])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("names the host and status, never the token or the response body", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("<Error><Message>token oidc-secret is bad</Message></Error>", { status: 403 }))
    const credentials = awsWebIdentityCredentials({ fail, fetch, roleArn: "arn", token: async () => "oidc-secret" })
    const error = await credentials().catch((error: unknown) => error)
    expect(error).toMatchObject({ message: "AWS STS refused the OIDC token (sts.amazonaws.com, HTTP 403)." })
  })

  it("fails without an identity token and tries again on the next call", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(stsXml("AKIA", "2999-01-01T00:00:00Z")))
    const token = vi.fn(async () => "oidc").mockRejectedValueOnce(new Error("No token."))
    const credentials = awsWebIdentityCredentials({ fail, fetch, roleArn: "arn", token })
    await expect(credentials()).rejects.toThrow("No token.")
    expect(fetch).not.toHaveBeenCalled()
    await expect(credentials()).resolves.toMatchObject({ accessKeyId: "AKIA" })
  })
})

describe("googleWorkloadIdentityToken", () => {
  const provider = "projects/123/locations/global/workloadIdentityPools/pool/providers/vercel"

  it("exchanges the identity token at Google STS", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ access_token: "federated", expires_in: 3599, token_type: "Bearer" }))
    const token = googleWorkloadIdentityToken({ fail, fetch, now: () => 0, token: async () => "oidc", workloadIdentityProvider: provider })
    await expect(token()).resolves.toEqual({ accessToken: "federated", expiresAt: 3599_000 })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("https://sts.googleapis.com/v1/token")
    expect(JSON.parse(String(init?.body))).toEqual({
      audience: `//iam.googleapis.com/${provider}`,
      grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
      requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
      scope: "https://www.googleapis.com/auth/cloud-platform",
      subjectToken: "oidc",
      subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
    })
  })

  it("impersonates the service account with the federated token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async url => String(url).startsWith("https://sts.")
      ? Response.json({ access_token: "federated", expires_in: 3599 })
      : Response.json({ accessToken: "impersonated", expireTime: "2026-01-01T01:00:00Z" }))
    const token = googleWorkloadIdentityToken({ fail, fetch, serviceAccount: "blob@app.iam.gserviceaccount.com", token: async () => "oidc", workloadIdentityProvider: provider })
    await expect(token()).resolves.toEqual({ accessToken: "impersonated", expiresAt: Date.parse("2026-01-01T01:00:00Z") })
    const [url, init] = fetch.mock.calls[1]!
    expect(url).toBe("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/blob%40app.iam.gserviceaccount.com:generateAccessToken")
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer federated")
    expect(JSON.parse(String(init?.body))).toEqual({ lifetime: "3600s", scope: ["https://www.googleapis.com/auth/cloud-platform"] })
  })

  it("renews before expiry and reports a refused impersonation by host and status", async () => {
    const time = clock(0)
    let impersonation = 200
    const fetch = vi.fn<typeof globalThis.fetch>(async url => String(url).startsWith("https://sts.")
      ? Response.json({ access_token: "federated-secret", expires_in: 3600 })
      : impersonation === 200
        ? Response.json({ accessToken: "impersonated", expireTime: new Date(time.now() + 3600_000).toISOString() })
        : Response.json({ error: { message: "federated-secret denied" } }, { status: impersonation }))
    const token = googleWorkloadIdentityToken({ fail, fetch, now: time.now, serviceAccount: "sa@p.iam.gserviceaccount.com", token: async () => "oidc", workloadIdentityProvider: provider })
    await token()
    time.advance(56 * 60)
    impersonation = 403
    const error = await token().catch((error: unknown) => error)
    expect(error).toMatchObject({ message: "Google IAM refused to impersonate the service account (iamcredentials.googleapis.com, HTTP 403)." })
    expect(fetch).toHaveBeenCalledTimes(4)
  })
})

describe("entraClientAssertionToken", () => {
  const options = { clientId: "client", fail, scope: "https://storage.azure.com/.default", tenantId: "tenant/../other", token: async () => "oidc-secret" }

  it("sends the identity token as the client assertion of the app registration", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ access_token: "entra", expires_in: 3599, token_type: "Bearer" }))
    await expect(entraClientAssertionToken({ ...options, fetch, now: () => 0 })()).resolves.toEqual({ accessToken: "entra", expiresAt: 3599_000 })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("https://login.microsoftonline.com/tenant%2F..%2Fother/oauth2/v2.0/token")
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      client_assertion: "oidc-secret",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_id: "client",
      grant_type: "client_credentials",
      scope: "https://storage.azure.com/.default",
    })
  })

  it("runs one exchange per caller without sharing, and still keeps the credential", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ access_token: "entra", expires_in: 3599 }))
    const source = entraClientAssertionToken({ ...options, fetch, shareExchange: false })
    await Promise.all([source(), source()])
    expect(fetch).toHaveBeenCalledTimes(2)
    await source()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("does not follow a redirect with the identity token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.redirect("https://other.example.com/", 307))
    await expect(entraClientAssertionToken({ ...options, fetch })()).rejects.toThrow("HTTP 307")
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("names the host and status of a refused exchange, never the token or the response body", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error_description: "oidc-secret is bad" }, { status: 401 }))
    const error = await entraClientAssertionToken({ ...options, fetch })().catch((error: unknown) => error)
    expect(error).toMatchObject({ message: "Microsoft Entra refused the OIDC token (login.microsoftonline.com, HTTP 401)." })
  })
})
