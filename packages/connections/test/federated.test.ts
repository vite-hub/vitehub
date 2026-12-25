import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { AwsV4Signer } from "aws4fetch"
import { afterEach, describe, expect, it, vi } from "vitest"

import { fakeIdentityProviders, LEAKED_BODY, routeFetch } from "../../blob/test/fixtures/keyless-providers.ts"
import { aws } from "../src/aws.ts"
import { azure } from "../src/azure.ts"
import { defineConnection } from "../src/definition.ts"
import { connectionsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { connectionResult } from "../src/errors.ts"
import { googleCloud } from "../src/google-cloud.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { approvalIdOf, createStore } from "./helpers.ts"

import type { ConnectionStore } from "../src/store.ts"
import type { ConnectionDefinition, ConnectionFederatedProvider, ConnectionRequestPolicy } from "../src/types.ts"

const REGION = "eu-west-1"
const ORIGIN = `https://dynamodb.${REGION}.amazonaws.com`
const ROLE = "arn:aws:iam::123456789012:role/orders"
const STS = `sts.${REGION}.amazonaws.com`

type Reply = (request: Request, call: number) => Response | Promise<Response>

const apis = {
  items: {
    rootUrl: "https://items.execute-api.eu-west-1.amazonaws.com/v1/",
    methods: { "items.upload": ["POST", "items/file", "binary"], "items.get": ["GET", "items/{id}", false], "items.put": ["POST", "items", true] },
  },
} as const

function recorder(reply: Reply = () => Response.json({ ok: true })) {
  const requests: Request[] = []
  return {
    requests,
    handle: async (request: Request) => {
      requests.push(request.clone())
      return await reply(request, requests.length)
    },
  }
}

function runtimeFor(provider: ConnectionFederatedProvider, options: { access?: ConnectionDefinition["access"], fetch?: typeof fetch, store?: ConnectionStore | (() => ConnectionStore) } = {}) {
  return createConnectionsRuntime({
    definitions: { orders: defineConnection({ access: options.access ?? { server: { read: true, write: ["fetch"] } }, provider }) },
    fetch: options.fetch ?? (() => Promise.reject(new Error("The runtime fetch must not send a signed request"))),
    store: options.store ?? createStore(),
  })
}

function withBinding<T>(binding: unknown, run: () => Promise<T>): Promise<T> {
  return Promise.resolve(runWithActiveCloudflareEnv({ ORDERS_AWS: binding }, run))
}

async function expectSigned(request: Request, sessionToken: string): Promise<void> {
  const authorization = request.headers.get("authorization") ?? ""
  const names = /SignedHeaders=([^,]+)/.exec(authorization)?.[1]?.split(";") ?? []
  const issued = /(\d+)$/.exec(sessionToken)?.[1]
  const expected = await new AwsV4Signer({
    accessKeyId: `AKIA${issued}`,
    body: await request.clone().text() || undefined,
    datetime: request.headers.get("x-amz-date") ?? undefined,
    headers: Object.fromEntries(names.filter(name => name !== "host" && name !== "x-amz-date" && name !== "x-amz-security-token").map(name => [name, request.headers.get(name) ?? ""])),
    method: request.method,
    region: REGION,
    secretAccessKey: `secret-${issued}`,
    sessionToken,
    url: request.url,
  }).sign()
  expect(request.headers.get("x-amz-security-token")).toBe(sessionToken)
  expect(authorization).toBe(expected.headers.get("authorization"))
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("aws() with a Cloudflare binding", () => {
  const provider = (requests?: ConnectionRequestPolicy) => aws({ apis, binding: "ORDERS_AWS", origins: [ORIGIN], requests })

  it("sends through the binding of the current request and records the use", async () => {
    const first = recorder()
    const second = recorder()
    const runtime = runtimeFor(provider())
    const client = runtime.client("orders", {})
    await withBinding({ fetch: first.handle }, () => client.fetch(`${ORIGIN}/`, { body: "{\"TableName\":\"orders\"}", headers: { "x-amz-target": "DynamoDB_20120810.GetItem" }, method: "POST" }))
    await withBinding({ fetch: second.handle }, () => client.fetch(`${ORIGIN}/`))
    expect(first.requests).toHaveLength(1)
    expect(await first.requests[0]!.text()).toBe("{\"TableName\":\"orders\"}")
    expect(first.requests[0]!.headers.get("x-amz-target")).toBe("DynamoDB_20120810.GetItem")
    expect(second.requests).toHaveLength(1)
    const activity = await runtime.activity({ name: "orders" })
    expect(activity.map(entry => `${entry.action} ${entry.outcome} ${entry.revision}`).sort()).toEqual([
      "use started aws:Worker binding ORDERS_AWS",
      "use started aws:Worker binding ORDERS_AWS",
      "use succeeded aws:Worker binding ORDERS_AWS",
      "use succeeded aws:Worker binding ORDERS_AWS",
    ])
  })

  it("calls a typed method on a catalog origin", async () => {
    const api = recorder(() => Response.json({ id: "7" }))
    const runtime = runtimeFor(provider())
    expect(await withBinding({ fetch: api.handle }, () => runtime.client("orders", {}).call("items.items.get", { id: "7" }))).toEqual({ id: "7" })
    expect(api.requests[0]!.url).toBe("https://items.execute-api.eu-west-1.amazonaws.com/v1/items/7")
  })

  it("throws a diagnostic for a missing binding", async () => {
    const run = () => runtimeFor(provider()).client("orders", {}).fetch(`${ORIGIN}/`)
    await expect(withBinding(undefined, () => connectionResult(run))).rejects.toMatchObject({ code: "CONNECTIONS_FEDERATED_BINDING_MISSING", why: expect.stringContaining("`ORDERS_AWS`") })
    await expect(run()).rejects.toMatchObject({ code: "CONNECTIONS_FEDERATED_BINDING_MISSING" })
  })

  it("rejects an origin outside the allowlist and removes caller credentials", async () => {
    const api = recorder()
    const runtime = runtimeFor(provider())
    await withBinding({ fetch: api.handle }, async () => {
      await expect(runtime.client("orders", {}).fetch("https://s3.eu-west-1.amazonaws.com/")).rejects.toMatchObject({ code: "CONNECTIONS_ORIGIN_NOT_ALLOWED" })
      await runtime.client("orders", {}).fetch(`${ORIGIN}/`, { headers: { "authorization": "AWS4-HMAC-SHA256 caller", "x-amz-date": "20200101T000000Z", "x-amz-security-token": "caller", "x-amz-target": "kept" } })
    })
    expect(api.requests).toHaveLength(1)
    expect(Object.fromEntries(api.requests[0]!.headers)).toEqual({ "accept": "application/json", "x-amz-target": "kept" })
  })

  it("applies access rules before it reads the binding", async () => {
    const api = recorder()
    const runtime = runtimeFor(provider(), { access: { server: { read: true } } })
    await withBinding({ fetch: api.handle }, async () => {
      await expect(runtime.client("orders", {}).fetch(`${ORIGIN}/`, { method: "POST" })).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
      expect((await runtime.client("orders", {}).fetch(`${ORIGIN}/`)).status).toBe(200)
    })
    expect(api.requests).toHaveLength(1)
  })

  it("stops signing for good after a redirect to another origin", async () => {
    const other = "https://other.example.com"
    const signed = recorder(() => Response.redirect(`${other}/next`, 307))
    const plain = recorder((_request, call) => call === 1 ? Response.redirect(`${ORIGIN}/back`, 307) : Response.json({ ok: true }))
    const runtime = runtimeFor(provider(), { fetch: async (input, init) => await plain.handle(new Request(input, init)) })
    expect((await withBinding({ fetch: signed.handle }, () => runtime.client("orders", {}).fetch(`${ORIGIN}/start`))).status).toBe(200)
    expect(signed.requests.map(request => request.url)).toEqual([`${ORIGIN}/start`])
    expect(signed.requests[0]!.redirect).toBe("manual")
    expect(plain.requests.map(request => request.url)).toEqual([`${other}/next`, `${ORIGIN}/back`])
  })

  it("replays an approved write, and refuses it after the identity changes", async () => {
    const api = recorder()
    const store = createStore()
    const access = { server: { approve: true, write: ["fetch"] } } as const
    const runtime = runtimeFor(provider(), { access, store })
    const request = () => runtime.client("orders", {}).fetch(`${ORIGIN}/`, { body: "{}", method: "POST" }).catch((error: unknown) => approvalIdOf(error))
    const ids = [String(await request()), String(await request()), String(await request())]
    expect(api.requests).toHaveLength(0)
    const approved = await withBinding({ fetch: api.handle }, () => runtime.approve({ actor: "user:owner", id: ids[0]! }))
    expect(approved).toMatchObject({ approval: { status: "executed" }, result: { status: 200 } })
    expect(await api.requests[0]!.text()).toBe("{}")

    const changed = runtimeFor(aws({ binding: "OTHER_AWS", origins: [ORIGIN] }), { access, store })
    await expect(changed.approve({ actor: "user:owner", id: ids[1]! })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })

    await expect(withBinding(undefined, () => runtime.approve({ actor: "user:owner", id: ids[2]! }))).rejects.toMatchObject({ code: "CONNECTIONS_FEDERATED_BINDING_MISSING" })
    expect(api.requests).toHaveLength(1)
  })

  it("is connected through the host, and refuses to connect, set a key, or revoke", async () => {
    const runtime = runtimeFor(provider())
    expect(await runtime.inspect("orders")).toEqual({
      account: { id: "Worker binding ORDERS_AWS" },
      actions: expect.any(Array),
      credential: "federated",
      name: "orders",
      provider: "aws",
      scopes: { declared: [], granted: [], missing: [] },
      status: "connected",
    })
    const refusal = { code: "CONNECTIONS_INVALID_REQUEST", why: expect.stringMatching(/stores no credential.*`federated_credentials` in the Wrangler config.*trust policy/) }
    await expect(runtime.setKey({ actor: "user:owner", key: "key", name: "orders" })).rejects.toMatchObject(refusal)
    await expect(runtime.revoke({ actor: "user:owner", name: "orders" })).rejects.toMatchObject(refusal)
    await expect(runtime.authorize({ actor: "user:owner", name: "orders", redirectUri: "http://127.0.0.1:8976/callback" })).rejects.toMatchObject(refusal)
  })

  it("runs without a Connections key, but not when the store fails", async () => {
    const api = recorder()
    const unconfigured = runtimeFor(provider(), { store: () => { throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "key" }) } })
    const broken = runtimeFor(provider(), { store: () => { throw new Error("database is down") } })
    await withBinding({ fetch: api.handle }, async () => {
      expect((await unconfigured.client("orders", {}).fetch(`${ORIGIN}/`)).status).toBe(200)
      expect(await unconfigured.inspect("orders")).toMatchObject({ status: "connected" })
      await expect(broken.client("orders", {}).fetch(`${ORIGIN}/`)).rejects.toThrow("database is down")
    })
    expect(api.requests).toHaveLength(1)
  })
})

describe("aws() on Vercel", () => {
  const provider = (requests?: ConnectionRequestPolicy) => aws({ origins: [ORIGIN], region: REGION, requests, roleArn: ROLE })

  it("signs the final body again for each attempt", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const identity = fakeIdentityProviders()
    const api = recorder((_request, call) => {
      if (call > 1) return Response.json({ ok: true })
      vi.setSystemTime(Date.now() + 2000)
      return new Response(null, { status: 503 })
    })
    vi.useFakeTimers({ now: Date.parse("2026-09-29T10:00:00.000Z"), toFake: ["Date"] })
    const runtime = runtimeFor(provider({ retry: { attempts: 2, delay: "0ms", methods: ["POST"] } }), { fetch: routeFetch({ [new URL(ORIGIN).host]: api.handle, [STS]: identity.aws }) })
    expect((await runtime.client("orders", {}).fetch(`${ORIGIN}/`, { body: "{\"a\":1}", headers: { "x-amz-content-sha256": "stale", "x-amz-target": "T" }, method: "POST" })).status).toBe(200)
    expect(identity.exchanges).toEqual([`aws:${ROLE}`])
    expect(api.requests.map(request => request.headers.get("x-amz-date"))).toEqual(["20260929T100000Z", "20260929T100002Z"])
    for (const request of api.requests) expect(request.headers.has("x-amz-content-sha256")).toBe(false)
    for (const request of api.requests) await expectSigned(request, "session-1")
  })

  it("signs for `service` when the host has another name", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const identity = fakeIdentityProviders()
    const api = recorder()
    const host = `bedrock-runtime.${REGION}.amazonaws.com`
    const runtime = runtimeFor(aws({ origins: [`https://${host}`], region: REGION, roleArn: ROLE, service: "bedrock" }), { fetch: routeFetch({ [host]: api.handle, [STS]: identity.aws }) })
    await runtime.client("orders", {}).fetch(`https://${host}/foundation-models`)
    expect(api.requests[0]!.headers.get("authorization")).toContain(`/${REGION}/bedrock/aws4_request`)
  })

  it("signs the bytes of a Blob", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const identity = fakeIdentityProviders()
    const api = recorder()
    const runtime = runtimeFor(aws({ apis, origins: [ORIGIN], region: REGION, roleArn: ROLE }), { access: { server: { write: true } }, fetch: routeFetch({ [new URL(apis.items.rootUrl).host]: api.handle, [STS]: identity.aws }) })
    await runtime.client("orders", {}).call("items.items.upload", { requestBody: new Blob(["file"], { type: "text/plain" }) })
    expect(await api.requests[0]!.clone().text()).toBe("file")
    await expectSigned(api.requests[0]!, "session-1")
  })

  it("signs each hop of a same-origin redirect and no other origin", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const identity = fakeIdentityProviders()
    const api = recorder(request => new URL(request.url).pathname === "/a" ? Response.redirect(`${ORIGIN}/b`, 303) : Response.redirect("https://other.example.com/c", 307))
    const other = recorder()
    const runtime = runtimeFor(provider(), { fetch: routeFetch({ "other.example.com": other.handle, [new URL(ORIGIN).host]: api.handle, [STS]: identity.aws }) })
    await runtime.client("orders", {}).fetch(`${ORIGIN}/a`, { body: "{}", method: "POST" })
    expect(api.requests.map(request => `${request.method} ${new URL(request.url).pathname}`)).toEqual(["POST /a", "GET /b"])
    for (const request of api.requests) await expectSigned(request, "session-1")
    expect(Object.fromEntries(other.requests[0]!.headers)).toEqual({ accept: "application/json" })
  })

  it("shares one session between clients and renews it before it expires", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    vi.useFakeTimers({ toFake: ["Date"] })
    const identity = fakeIdentityProviders()
    const api = recorder()
    const runtime = runtimeFor(provider(), { fetch: routeFetch({ [new URL(ORIGIN).host]: api.handle, [STS]: identity.aws }) })
    await Promise.all([1, 2].map(() => runtime.client("orders", {}).fetch(`${ORIGIN}/`)))
    expect(identity.exchanges).toHaveLength(1)
    vi.setSystemTime(Date.now() + 56 * 60_000)
    await runtime.client("orders", {}).fetch(`${ORIGIN}/`)
    expect(identity.exchanges).toHaveLength(2)
    await expectSigned(api.requests[2]!, "session-2")
  })

  it("returns a failed exchange without the provider body, and throws without a token", async () => {
    const identity = fakeIdentityProviders()
    const api = recorder()
    const runtime = runtimeFor(provider(), { fetch: routeFetch({ [new URL(ORIGIN).host]: api.handle, [STS]: identity.aws }) })
    const run = () => connectionResult(() => runtime.client("orders", {}).fetch(`${ORIGIN}/`))
    vi.stubEnv("VERCEL_OIDC_TOKEN", "")
    await expect(run()).rejects.toMatchObject({ code: "CONNECTIONS_OIDC_TOKEN_MISSING" })
    vi.stubEnv("VERCEL_OIDC_TOKEN", "untrusted-token")
    const [error] = await run()
    expect(error).toMatchObject({ code: "CONNECTIONS_OIDC_EXCHANGE_FAILED", why: `AWS STS refused the OIDC token (${STS}, HTTP 403).` })
    const shown = `${JSON.stringify(error)} ${String(error)} ${JSON.stringify(await runtime.activity({ name: "orders" }))}`
    expect(shown).not.toContain(LEAKED_BODY)
    expect(shown).not.toContain("untrusted-token")
    expect(api.requests).toHaveLength(0)
  })

  it("stops waiting for the exchange when the attempt ends", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const runtime = runtimeFor(provider({ timeout: "20ms" }), { fetch: () => new Promise(() => {}) })
    await expect(runtime.client("orders", {}).fetch(`${ORIGIN}/`)).rejects.toMatchObject({ name: "TimeoutError" })
  })

  it("names the role and where to revoke it", async () => {
    const runtime = runtimeFor(provider())
    expect(await runtime.inspect("orders")).toMatchObject({ account: { id: ROLE }, credential: "federated" })
    await expect(runtime.revoke({ actor: "user:owner", name: "orders" })).rejects.toMatchObject({ why: expect.stringContaining(`trust policy of \`${ROLE}\` in AWS IAM`) })
  })
})

describe("googleCloud()", () => {
  const BIGQUERY = "https://bigquery.googleapis.com"
  const POOL = "projects/123/locations/global/workloadIdentityPools/vercel/providers/vercel"
  const ACCOUNT = "analytics@example.iam.gserviceaccount.com"

  it("sends through the Cloudflare binding and removes a caller token", async () => {
    const api = recorder()
    const runtime = runtimeFor(googleCloud({ binding: "ORDERS_AWS", origins: [BIGQUERY] }))
    await withBinding({ fetch: api.handle }, () => runtime.client("orders", {}).fetch(`${BIGQUERY}/v2`, { headers: { authorization: "Bearer caller" } }))
    expect(Object.fromEntries(api.requests[0]!.headers)).toEqual({ accept: "application/json" })
    expect(await runtime.inspect("orders")).toMatchObject({ credential: "federated", provider: "google-cloud", status: "connected" })
  })

  it("exchanges the Vercel token, impersonates, and sends the token only to its origin", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const identity = fakeIdentityProviders()
    const api = recorder(() => Response.redirect("https://other.example.com/c", 307))
    const other = recorder()
    const fetcher = routeFetch({ "bigquery.googleapis.com": api.handle, "iamcredentials.googleapis.com": identity.google, "other.example.com": other.handle, "sts.googleapis.com": identity.google })
    const runtime = runtimeFor(googleCloud({ origins: [BIGQUERY], serviceAccount: ACCOUNT, workloadIdentityProvider: POOL }), { fetch: fetcher })
    await runtime.client("orders", {}).fetch(`${BIGQUERY}/v2`)
    expect(identity.exchanges).toEqual([`google://iam.googleapis.com/${POOL}`, `impersonate:${ACCOUNT}`])
    expect(api.requests[0]!.headers.get("authorization")).toBe("Bearer impersonated-2")
    expect(other.requests[0]!.headers.has("authorization")).toBe(false)
    expect(await runtime.inspect("orders")).toMatchObject({ account: { id: ACCOUNT } })
    await expect(runtime.revoke({ actor: "user:owner", name: "orders" })).rejects.toMatchObject({ why: expect.stringContaining(POOL) })
  })

  it("asks for the declared scopes and names the pool without a service account", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const scopes: unknown[] = []
    const runtime = runtimeFor(googleCloud({ origins: [BIGQUERY], scopes: ["https://www.googleapis.com/auth/bigquery.readonly"], workloadIdentityProvider: POOL }), {
      fetch: async (input, init) => {
        const request = new Request(input, init)
        if (request.url.startsWith(BIGQUERY)) return Response.json({ ok: true })
        scopes.push((await request.json() as { scope: string }).scope)
        return Response.json({ access_token: "token", expires_in: 3600 })
      },
    })
    await runtime.client("orders", {}).fetch(`${BIGQUERY}/v2`)
    expect(scopes).toEqual(["https://www.googleapis.com/auth/bigquery.readonly"])
    expect(await runtime.inspect("orders")).toMatchObject({ account: { id: POOL } })
  })

  it("limits the service account token to the declared scopes, not the token that impersonates it", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const scopes = new Map<string, unknown>()
    const runtime = runtimeFor(googleCloud({ origins: [BIGQUERY], scopes: ["https://www.googleapis.com/auth/bigquery.readonly"], serviceAccount: ACCOUNT, workloadIdentityProvider: POOL }), {
      fetch: async (input, init) => {
        const request = new Request(input, init)
        if (request.url.startsWith(BIGQUERY)) return Response.json({ ok: true })
        scopes.set(new URL(request.url).host, Reflect.get(Object(await request.json()), "scope"))
        return Response.json({ access_token: "token", expires_in: 3600 })
      },
    })
    await runtime.client("orders", {}).fetch(`${BIGQUERY}/v2`)
    expect(Object.fromEntries(scopes)).toEqual({
      "iamcredentials.googleapis.com": ["https://www.googleapis.com/auth/bigquery.readonly"],
      "sts.googleapis.com": "https://www.googleapis.com/auth/cloud-platform",
    })
  })

  it.each([
    { origins: [BIGQUERY], serviceAccount: "", workloadIdentityProvider: POOL },
    { origins: [BIGQUERY], serviceAccount: "  ", workloadIdentityProvider: POOL },
    { binding: "ANALYTICS_GCP", origins: [BIGQUERY], serviceAccount: ACCOUNT },
    { binding: "ANALYTICS_GCP", origins: ["https://*.googleapis.com"] },
    { origins: [BIGQUERY] },
  ])("rejects invalid options %j", (options) => {
    expect(() => Reflect.apply(googleCloud, undefined, [options])).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_PROVIDER" }))
  })
})

describe("azure()", () => {
  const ARM = "https://management.azure.com"
  const ENTRA = "login.microsoftonline.com"
  const APP = { clientId: "app-id", scope: `${ARM}/.default`, tenantId: "tenant-id" }

  it("exchanges the Vercel token and sends the access token only to its origin", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    const identity = fakeIdentityProviders()
    const api = recorder(() => Response.redirect("https://other.example.com/c", 307))
    const other = recorder()
    const runtime = runtimeFor(azure({ ...APP, origins: [ARM] }), { fetch: routeFetch({ [ENTRA]: identity.entra, "management.azure.com": api.handle, "other.example.com": other.handle }) })
    await Promise.all([1, 2].map(() => runtime.client("orders", {}).fetch(`${ARM}/subscriptions`, { headers: { authorization: "Bearer caller" } })))
    expect(identity.exchanges).toEqual([`entra:app-id:${ARM}/.default`])
    expect(api.requests.map(request => request.headers.get("authorization"))).toEqual(["Bearer entra-1", "Bearer entra-1"])
    expect(other.requests[0]!.headers.has("authorization")).toBe(false)
    expect(await runtime.inspect("orders")).toMatchObject({ account: { id: "app-id" }, credential: "federated", provider: "azure", status: "connected" })
    await expect(runtime.revoke({ actor: "user:owner", name: "orders" })).rejects.toMatchObject({ why: expect.stringContaining("app registration `app-id` in Microsoft Entra") })
  })

  it.each([{ tenantId: "another-tenant" }, { scope: "https://storage.azure.com/.default" }])("refuses an approved write after changing %j", async (change) => {
    const store = createStore()
    const access = { server: { approve: true, write: ["fetch"] } } as const
    const runtime = runtimeFor(azure({ ...APP, origins: [ARM] }), { access, store })
    const id = await runtime.client("orders", {}).fetch(ARM, { method: "POST" }).catch((error: unknown) => approvalIdOf(error))
    const changed = runtimeFor(azure({ ...APP, ...change, origins: [ARM] }), { access, store })
    await expect(changed.approve({ actor: "user:owner", id: String(id) })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
  })

  it("exchanges the token of the Cloudflare binding and never waits for another request", async () => {
    const identity = fakeIdentityProviders()
    const api = recorder()
    const runtime = runtimeFor(azure({ ...APP, binding: "ORDERS_AWS", origins: [ARM] }), { fetch: routeFetch({ [ENTRA]: identity.entra, "management.azure.com": api.handle }) })
    const run = () => withBinding({ getToken: async () => "oidc-token" }, () => runtime.client("orders", {}).fetch(`${ARM}/subscriptions`))
    await Promise.all([run(), run()])
    expect(identity.exchanges).toHaveLength(2)
    await run()
    expect(identity.exchanges).toHaveLength(2)
    expect(api.requests[2]!.headers.get("authorization")).toMatch(/^Bearer entra-\d$/)
    await expect(withBinding("wrong", () => runtime.client("orders", {}).fetch(ARM))).rejects.toMatchObject({ code: "CONNECTIONS_FEDERATED_BINDING_MISSING" })
    await expect(withBinding(undefined, () => runtime.client("orders", {}).fetch(ARM))).rejects.toMatchObject({ code: "CONNECTIONS_FEDERATED_BINDING_MISSING" })
    expect(api.requests).toHaveLength(3)
  })

  it("returns a refused exchange or a failed signer without its details, and throws for a missing binding", async () => {
    const identity = fakeIdentityProviders()
    const runtime = runtimeFor(azure({ ...APP, binding: "ORDERS_AWS", origins: [ARM] }), { fetch: routeFetch({ [ENTRA]: identity.entra }) })
    const run = (binding: unknown) => withBinding(binding, () => connectionResult(() => runtime.client("orders", {}).fetch(`${ARM}/subscriptions`)))
    const [refused] = await run({ getToken: async () => "untrusted-token" })
    expect(refused).toMatchObject({ code: "CONNECTIONS_OIDC_EXCHANGE_FAILED", why: `Microsoft Entra refused the OIDC token (${ENTRA}, HTTP 401).` })
    const [unsigned] = await run({ getToken: () => Promise.reject(new Error("Internal error")) })
    expect(unsigned).toMatchObject({ code: "CONNECTIONS_OIDC_EXCHANGE_FAILED", why: "Cloudflare issued no OIDC token for `ORDERS_AWS`." })
    await expect(run(undefined)).rejects.toMatchObject({ code: "CONNECTIONS_FEDERATED_BINDING_MISSING" })
  })

  it.each([
    { ...APP, origins: [] },
    { ...APP, clientId: "", origins: [ARM] },
    { ...APP, origins: [ARM], scope: undefined },
    { ...APP, binding: "", origins: [ARM] },
  ])("rejects invalid options %j", (options) => {
    expect(() => Reflect.apply(azure, undefined, [options])).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_PROVIDER" }))
  })
})

it.each([
  { binding: "ORDERS_AWS", origins: [] },
  { binding: "ORDERS_AWS", origins: ["https://*.amazonaws.com"] },
  { binding: "ORDERS_AWS", origins: [`${ORIGIN}/path`] },
  { binding: "ORDERS_AWS", origins: [ORIGIN], roleArn: ROLE },
  { origins: [ORIGIN], roleArn: ROLE },
  { binding: "ORDERS_AWS", apis: { items: { ...apis.items, rootUrl: "http://items.example.com/" } }, origins: [ORIGIN] },
])("aws() rejects invalid options %j", (options) => {
  expect(() => Reflect.apply(aws, undefined, [options])).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_PROVIDER" }))
})
