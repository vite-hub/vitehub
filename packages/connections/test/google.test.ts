import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { describe, expect, it, vi } from "vitest"

import { providerAccount } from "../src/account.ts"
import { google } from "../src/google.ts"

const provider = google({ clientId: "client-id", clientSecret: "client-secret" })
function account(claims: unknown) {
  return providerAccount(provider, { access_token: "access-token", id_token: `header.${btoa(JSON.stringify(claims))}.signature` })
}

describe("Google account claims", () => {
  it("reads the account from the ID token through the OpenID Connect default", () => {
    expect(account({ sub: "account-1", email: "owner@example.com", aud: "client-id" })).toEqual({ id: "account-1", email: "owner@example.com" })
    expect(account({ sub: "account-1" })).toEqual({ id: "account-1" })
  })

  it("rejects claims that do not match the account contract", () => {
    for (const claims of [null, [], { email: "owner@example.com" }, { sub: 42 }]) {
      expect(account(claims)).toBeUndefined()
    }
    expect(providerAccount(provider, { access_token: "access-token", id_token: "invalid" })).toBeUndefined()
  })
})

describe("google() credentials", () => {
  it("reads active Worker bindings before process env and keeps explicit options", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "process-id")
    vi.stubEnv("GOOGLE_CLIENT_SECRET", undefined)
    try {
      const fromEnv = google()
      const explicit = google({ clientSecret: "own-secret" })
      const read = (value: typeof fromEnv.clientId | undefined) => typeof value === "function" ? value() : value
      await runWithActiveCloudflareEnv({ GOOGLE_CLIENT_ID: "worker-id", GOOGLE_CLIENT_SECRET: "worker-secret" }, async () => {
        expect(await read(fromEnv.clientId)).toBe("worker-id")
        expect(await read(fromEnv.clientSecret)).toBe("worker-secret")
        expect(await read(explicit.clientSecret)).toBe("own-secret")
      })
      expect(await read(fromEnv.clientId)).toBe("process-id")
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("reads GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET when the options omit them, and reports the one that has no value", async () => {
    const previous = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET }
    try {
      process.env.GOOGLE_CLIENT_ID = "env-client-id"
      process.env.GOOGLE_CLIENT_SECRET = "env-client-secret"
      const fromEnv = google()
      const read = async (value: typeof fromEnv.clientId | undefined) => typeof value === "function" ? await value() : value
      expect([await read(fromEnv.clientId), await read(fromEnv.clientSecret)]).toEqual(["env-client-id", "env-client-secret"])
      expect(await read(google({ clientId: "own-id" }).clientId)).toBe("own-id")
      delete process.env.GOOGLE_CLIENT_ID
      delete process.env.GOOGLE_CLIENT_SECRET
      await expect(read(google().clientId)).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_DEFINITION", message: expect.stringContaining("GOOGLE_CLIENT_ID") })
      await expect(read(google().clientSecret)).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_DEFINITION", message: expect.stringContaining("GOOGLE_CLIENT_SECRET") })
    }
    finally {
      for (const [name, value] of [["GOOGLE_CLIENT_ID", previous.id], ["GOOGLE_CLIENT_SECRET", previous.secret]] as const) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
})
