import { createServer } from "node:http"
import { once } from "node:events"

import { afterEach, describe, expect, it, vi } from "vitest"

import { normalizeBlobOptions } from "../src/config.ts"
import { azureIdentity } from "../src/drivers/azure-identity.ts"
import { createDriver } from "../src/drivers/azure.ts"
import { createBlobStorage } from "../src/storage.ts"
import { routeFetch } from "./fixtures/keyless-providers.ts"

const store = { accountName: "mystorage", container: "media", driver: "azure" } as const
const scope = "https://storage.azure.com/.default"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("azure identity", () => {
  it("asks the App Service endpoint for a token of the system-assigned or the user-assigned identity", async () => {
    const clientId = "7c0e2f6e-0000-4000-8000-000000000001"
    const requests: { clientId: string | null, header: unknown, resource: string | null }[] = []
    const server = createServer((request, response) => {
      const { searchParams } = new URL(request.url!, "http://localhost")
      requests.push({ clientId: searchParams.get("client_id"), header: request.headers["x-identity-header"], resource: searchParams.get("resource") })
      response.setHeader("content-type", "application/json")
      response.end(JSON.stringify({ access_token: "managed", expires_on: String(Math.floor(Date.now() / 1000) + 3600), resource: "https://storage.azure.com", token_type: "Bearer" }))
    }).listen(0, "127.0.0.1")
    await once(server, "listening")
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("The server has no port.")
      vi.stubEnv("IDENTITY_ENDPOINT", `http://127.0.0.1:${address.port}/msi/token`)
      vi.stubEnv("IDENTITY_HEADER", "identity-header")
      for (const identity of [{ managedIdentity: true }, { clientId, managedIdentity: true }]) {
        const credential = await azureIdentity({ ...store, ...identity })
        expect((await credential?.getToken(scope))?.token).toBe("managed")
      }
      expect(requests).toEqual([
        { clientId: null, header: "identity-header", resource: "https://storage.azure.com" },
        { clientId, header: "identity-header", resource: "https://storage.azure.com" },
      ])
    }
    finally {
      server.close()
    }
  })

  it("exchanges the Vercel OIDC token at Microsoft Entra", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    vi.stubGlobal("fetch", routeFetch({
      "login.microsoftonline.com": async (request) => {
        const form = new URLSearchParams(await request.text())
        expect(new URL(request.url).pathname).toBe("/tenant/oauth2/v2.0/token")
        expect(form.get("client_assertion")).toBe("oidc-token")
        expect(form.get("scope")).toBe(scope)
        return Response.json({ access_token: "entra", expires_in: 3600 })
      },
    }))
    const credential = await azureIdentity({ ...store, clientId: "client", tenantId: "tenant" })
    expect(await credential?.getToken(scope)).toEqual({ expiresOnTimestamp: expect.any(Number), token: "entra" })
  })

  it.each([{ managedIdentity: true }, { clientId: "client", tenantId: "tenant" }])("refuses a shortened delegation SAS with %o", async (identity) => {
    const storage = createBlobStorage(createDriver({ ...store, ...identity }), "default", { images: false })
    for (const method of ["GET", "PUT"] as const) {
      const [error] = await storage.sign("a.txt", { expiresIn: 604741, method })
      expect(error?.code).toBe("BLOB_OPERATION_UNSUPPORTED")
      expect(error?.message).toContain("at most 604740 seconds")
    }
  })

  it("never falls back to a stored key when the exchange fails", async () => {
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_NAME", "mystorage")
    vi.stubEnv("AZURE_STORAGE_KEY", "c3RvcmVkLWtleQ==")
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    vi.stubGlobal("fetch", routeFetch({ "login.microsoftonline.com": async () => new Response(null, { status: 401 }) }))
    const driver = createDriver({ ...store, clientId: "client", tenantId: "tenant" })
    await expect(driver.head("a.txt")).rejects.toThrow("login.microsoftonline.com, HTTP 401")
  })
})

describe("azure identity config", () => {
  it.each([
    { ...store, managedIdentity: true },
    { ...store, clientId: "client", managedIdentity: true },
    { ...store, clientId: "client", tenantId: "tenant" },
  ])("keeps %o", (options) => {
    expect(normalizeBlobOptions(options, { env: {} })?.store).toEqual(options)
  })

  it.each([
    [{ ...store, clientId: "client", managedIdentity: true, tenantId: "tenant" }, "sets both `managedIdentity` and `tenantId`"],
    [{ ...store, tenantId: "tenant" }, "`tenantId` without `clientId`"],
    [{ ...store, clientId: "client" }, "`clientId` without `managedIdentity` or `tenantId`"],
    [{ ...store, clientId: "client", tenantId: " " }, "non-empty `tenantId`"],
    [{ ...store, defaultUrlExpiresIn: 604800, managedIdentity: true }, "above 604740"],
    [{ ...store, accountKey: "key", managedIdentity: true }, "sets `accountKey` with `managedIdentity`"],
    [{ ...store, clientId: "client", sasToken: "sas", tenantId: "tenant" }, "sets `sasToken` with `tenantId`"],
  ])("refuses %o", (options, message) => {
    expect(() => createDriver(options)).toThrow(expect.objectContaining({ code: "BLOB_KEYLESS_OPTIONS_INVALID", message: expect.stringContaining(message) }))
    expect(() => normalizeBlobOptions(options, { env: {} })).toThrow(expect.objectContaining({ code: "BLOB_KEYLESS_OPTIONS_INVALID", message: expect.stringContaining(message) }))
  })
})
