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

  it("plans and applies multi-repo GitLab sync with bounded concurrency, deterministic order, and no redundant re-lists", async () => {
    const repos = Array.from({ length: 20 }, (_, i) => `acme/repo-${String(i).padStart(2, "0")}`)
    const desiredUrl = "https://app.example.com/webhooks/gitlab"
    const hookState = new Map<string, Record<string, boolean>>()
    for (let i = 0; i < repos.length; i++) {
      hookState.set(repos[i]!, {
        push_events: false,
        note_events: true,
        confidential_note_events: i < 15,
      })
    }
    let inFlight = 0
    let maxInFlight = 0
    const applyGetRepos: string[] = []
    let phase: "plan" | "apply" = "plan"
    const fakeFetch: typeof fetch = async (input, init) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await new Promise<void>(resolve => setTimeout(resolve, 5))
        const req = new Request(input, init)
        const url = new URL(req.url)
        const match = url.pathname.match(/\/api\/v4\/projects\/([^/]+)\/hooks(?:\/(\d+))?/)
        const repo = match ? decodeURIComponent(match[1]!) : ""
        if (req.method === "GET") {
          if (phase === "apply") applyGetRepos.push(repo)
          return Response.json([{ id: 1, url: desiredUrl, ...hookState.get(repo), disabled_until: null, alert_status: "executable" }])
        }
        const body = await req.json() as Record<string, unknown>
        const next: Record<string, boolean> = {}
        for (const [key, value] of Object.entries(body)) {
          if (typeof value === "boolean") next[key] = value
        }
        hookState.set(repo, next)
        return Response.json({ id: 1, url: desiredUrl, ...next, disabled_until: null, alert_status: "executable" })
      }
      finally {
        inFlight--
      }
    }

    const sync = createForgeChannelSyncProvider({
      forge: "gitlab",
      baseUrl: "https://gitlab.example.com",
      token: "gl-token",
      webhookSecret: "gl-secret",
      repositories: [...repos].reverse(),
      pullRequest: true,
    })
    const plan = await sync.plan({ desiredUrl, fetch: fakeFetch, force: false })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    expect((plan.current as { repositories: Array<{ repository: string }> }).repositories.map(entry => entry.repository)).toEqual(repos)
    expect(plan.changes).toHaveLength(5)

    phase = "apply"
    maxInFlight = 0
    const applied = await sync.apply(plan, fakeFetch) as { repositories: Array<{ repository: string }> }
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    expect(applied.repositories.map(entry => entry.repository)).toEqual(repos)
    expect(applyGetRepos.sort()).toEqual(repos.slice(15))
  })
})
