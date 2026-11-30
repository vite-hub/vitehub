import { describe, expect, it } from "vitest"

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
