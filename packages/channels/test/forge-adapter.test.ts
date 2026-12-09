import { describe, expect, it } from "vitest"

import { forgejo, github, gitlab } from "../src/adapters.ts"
import { createForgeChannelSyncProvider, getForgeChannelConfig } from "../src/server/internal.ts"

describe("github(), gitlab() and forgejo()", () => {
  it("keep the options behind a brand that other copies of the package read", () => {
    const channel = gitlab({ baseUrl: "https://gitlab.example.com", sync: { repositories: ["acme/app"] } })
    expect(channel).toEqual({ kind: "gitlab", channelCapabilities: expect.objectContaining({ send: false }) })
    expect(Object.getOwnPropertySymbols(channel).map(symbol => Symbol.keyFor(symbol))).toEqual(["vitehub.channels.forge"])
    expect(getForgeChannelConfig(channel)).toEqual({ kind: "gitlab", options: { baseUrl: "https://gitlab.example.com", sync: { repositories: ["acme/app"] } } })
    expect(getForgeChannelConfig(github())).toEqual({ kind: "github", options: {} })
    expect(getForgeChannelConfig(forgejo())?.kind).toBe("forgejo")
    expect(getForgeChannelConfig({ kind: "github" })).toBeUndefined()
  })
})

describe("createForgeChannelSyncProvider()", () => {
  it("puts a code and a fix on bad sync options", () => {
    expect(() => createForgeChannelSyncProvider({ forge: "gitlab", repositories: [] })).toThrow(expect.objectContaining({
      code: "CHANNEL_FORGE_SYNC_REPOSITORIES_INVALID",
      fix: expect.stringContaining("sync.repositories"),
    }))
    expect(() => createForgeChannelSyncProvider({ forge: "forgejo", repositories: ["acme/app"] })).toThrow(expect.objectContaining({
      code: "CHANNEL_FORGE_SYNC_CREDENTIAL_MISSING",
      message: expect.stringContaining("VITEHUB_FORGEJO_TOKEN"),
    }))
    expect(() => createForgeChannelSyncProvider({ forge: "gitlab", repositories: ["acme/app"], token: "token" })).toThrow(expect.objectContaining({
      code: "CHANNEL_FORGE_SYNC_CREDENTIAL_MISSING",
      message: expect.stringContaining("VITEHUB_GITLAB_WEBHOOK_SECRET"),
    }))
  })
})
