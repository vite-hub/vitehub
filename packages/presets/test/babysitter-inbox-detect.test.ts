import { ForgeApiError, NotFoundError, RateLimitedError } from "@vite-hub/forge"
import { describe, expect, it, vi } from "vitest"
import { looksMergeReady } from "../src/babysitter/inbox/store.ts"
import { detectChangedPullRequests, openPullRequestFingerprint, probeChangedSnapshots } from "../src/babysitter/inbox/snapshot-sync.ts"
import { checkRunEvent, openInbox, openPullRequestsReply, sampleGraphqlPullRequest, samplePullRequest } from "./support/inbox.ts"

const repository = "acme/app"
const head = "a".repeat(40)
const pr = (number: number, patch: Record<string, unknown> = {}) => samplePullRequest(number, { user: { login: "dev" }, head: { sha: head, ref: `fix-${number}` }, base: { ref: "main" }, ...patch })

function node(number: number, patch: Record<string, unknown> = {}) {
  return sampleGraphqlPullRequest(repository, number, {
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING", contexts: { nodes: [{ __typename: "CheckRun", databaseId: 1, status: "IN_PROGRESS", conclusion: null }], pageInfo: { hasNextPage: false } } } } }] },
    ...patch,
  })
}

function setup(open: () => unknown[]) {
  let now = 1_000_000
  const inbox = openInbox({ repositories: [repository], clock: () => now })
  const graphql = vi.fn(async () => ({ data: { r0: { pullRequests: { nodes: open(), pageInfo: { hasNextPage: false, endCursor: null } } } } }))
  const { signal } = new AbortController()
  const rest = { state: "open" }
  const read = vi.fn(async (path: string) => {
    const number = Number(/\/pulls\/(\d+)$/.exec(path)?.[1])
    return number ? [pr(number, { state: rest.state, updated_at: "2026-10-01T01:00:00Z" })] : []
  })
  const tick = async (advance = 61_000) => {
    now += advance
    await detectChangedPullRequests(inbox, () => graphql, [repository], now, undefined, undefined, signal)
    return await probeChangedSnapshots(inbox, read, now, undefined, undefined, undefined, undefined, signal)
  }
  return { inbox, graphql, read, rest, signal, tick, clock: () => now }
}

describe("GitHub inbox change detection", () => {
  it("probes a PR once when its fingerprint changes and skips unchanged PRs", async () => {
    let checks = node(7)
    const f = setup(() => [checks])
    await f.inbox.seed(repository, pr(7))
    expect(await f.tick()).toBe(1)
    f.read.mockClear()
    expect(await f.tick()).toBe(0)
    expect(f.read).not.toHaveBeenCalled()
    checks = node(7, { commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: [{ __typename: "CheckRun", databaseId: 1, status: "COMPLETED", conclusion: "FAILURE" }], pageInfo: { hasNextPage: false } } } } }] } })
    expect(await f.tick()).toBe(1)
    expect(f.read).toHaveBeenCalledWith(`repos/${repository}/pulls/7`, ".", f.signal)
  })

  it("queries at most once a minute", async () => {
    const f = setup(() => [])
    await f.tick()
    await f.tick(10_000)
    expect(f.graphql).toHaveBeenCalledTimes(1)
  })

  it("skips summaries and pending probes for unchanged pull requests", async () => {
    const prs = Array.from({ length: 20 }, (_, index) => node(index + 1))
    const f = setup(() => prs)
    for (const item of prs) {
      await f.inbox.seed(repository, pr(Number(item.number)))
      await f.inbox.setMeta(`change-fingerprint:${repository}:${item.number}`, openPullRequestFingerprint(item))
    }
    const batch = vi.spyOn(f.inbox, "metaByKeys")
    const summaries = vi.spyOn(f.inbox, "summary")
    const meta = vi.spyOn(f.inbox, "meta")
    const get = vi.spyOn(f.inbox, "get")
    await detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock() + 61_000)
    expect(get).not.toHaveBeenCalled()
    expect(summaries).not.toHaveBeenCalled()
    expect(batch).toHaveBeenCalledExactlyOnceWith(prs.map(item => `change-fingerprint:${repository}:${item.number}`))
    expect(meta.mock.calls).toEqual([["change-detect-next"]])
  })

  it("retries a dropped fingerprint read next cycle without marking unchanged PRs", async () => {
    const f = setup(() => [node(7), node(8)])
    await f.inbox.seed(repository, pr(7))
    await f.inbox.seed(repository, pr(8))
    await f.inbox.setMeta(`change-fingerprint:${repository}:7`, openPullRequestFingerprint(node(7)))
    const error = new Error("storage disconnected")
    vi.spyOn(f.inbox, "metaByKeys").mockRejectedValueOnce(error)
    const onError = vi.fn()
    await detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock(), true, onError)
    expect(onError).toHaveBeenCalledWith(repository, error)
    expect(await f.inbox.metaEntries("snapshot-changed:")).toEqual([])
    expect(await f.tick()).toBe(1)
    expect(f.read).toHaveBeenCalledWith(`repos/${repository}/pulls/8`, ".", f.signal)
  })

  it("stops before seeding when cancelled during the fingerprint read", async () => {
    const f = setup(() => [node(7)])
    const controller = new AbortController()
    vi.spyOn(f.inbox, "metaByKeys").mockImplementationOnce(async () => {
      controller.abort()
      return new Map()
    })
    await expect(detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock(), true, undefined, controller.signal)).rejects.toThrow()
    expect(await f.inbox.get(repository, 7)).toBeUndefined()
  })

  it("keeps a PR tracked when it is inserted during the scan", async () => {
    const f = setup(() => [node(8)])
    f.graphql.mockImplementation(async () => {
      await f.inbox.seed(repository, pr(8))
      return { data: { r0: { pullRequests: { nodes: [node(8)], pageInfo: { hasNextPage: false, endCursor: null } } } } }
    })
    await detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock() + 61_000)
    expect(await f.inbox.meta("snapshot-changed:acme/app:8")).toBeTruthy()
  })

  it("coalesces concurrent scans before reading tracked pull requests", async () => {
    const f = setup(() => [])
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    f.graphql.mockImplementation(async () => {
      await gate
      return { data: { r0: { pullRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } }
    })
    const first = detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock() + 61_000)
    const second = detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock() + 61_000)
    release()
    await Promise.all([first, second])
    expect(f.graphql).toHaveBeenCalledTimes(1)
  })

  it("seeds open PRs that no delivery reported", async () => {
    const f = setup(() => [node(8)])
    await f.tick()
    expect((await f.inbox.get(repository, 8))?.pr?.head?.sha).toBe(head)
    expect((await f.inbox.claim(1)).map(claim => claim.snapshot.number)).toEqual([8])
  })

  it("reads the reviews of an outside PR whose approval is present on its first scan", async () => {
    let now = 1_000_000
    const inbox = openInbox({ repositories: [repository], clock: () => now, admitApproved: true, filter: { authorAssociation: { allow: ["OWNER", "MEMBER"] } } })
    const outside = node(9, { authorAssociation: "NONE", author: { login: "outsider" }, latestReviews: { nodes: [{ id: "R1", state: "APPROVED" }] } })
    const graphql = vi.fn(async () => ({ data: { r0: { pullRequests: { nodes: [outside], pageInfo: { hasNextPage: false, endCursor: null } } } } }))
    const read = vi.fn(async (path: string) => {
      if (path === `repos/${repository}/pulls/9`) return [pr(9, { user: { login: "outsider" }, author_association: "NONE" })]
      if (path.startsWith(`repos/${repository}/pulls/9/reviews`)) return [{ id: 1, state: "APPROVED", commit_id: head, user: { login: "onmax" }, author_association: "OWNER", submitted_at: "2026-10-01T00:00:00Z" }]
      return []
    })
    now += 61_000
    await detectChangedPullRequests(inbox, () => graphql, [repository], now)
    expect((await inbox.get(repository, 9))?.status).toBe("terminal")
    expect(await probeChangedSnapshots(inbox, read, now)).toBe(1)
    expect((await inbox.claim(1)).map(claim => claim.snapshot.number)).toEqual([9])
  })

  it("probes a PR that left the open list and records it closed", async () => {
    let open = [node(7)]
    const f = setup(() => open)
    await f.inbox.seed(repository, pr(7))
    await f.tick()
    open = []
    f.rest.state = "closed"
    expect(await f.tick()).toBe(1)
    expect((await f.inbox.get(repository, 7))?.status).toBe("terminal")
  })

  it("records a PR closed when it left the open list and GitHub no longer finds it", async () => {
    let open = [node(7)]
    const f = setup(() => open)
    await f.inbox.seed(repository, pr(7))
    await f.tick()
    open = []
    f.read.mockImplementationOnce(async () => { throw new NotFoundError("Nothing found at GET /repos/acme/app/pulls/7", 404, "") })
    expect(await f.tick()).toBe(1)
    expect((await f.inbox.get(repository, 7))?.status).toBe("terminal")
    expect(await f.inbox.metaEntries("snapshot-changed:")).toEqual([])
  })

  it("keeps a PR that is still in the open list when its read answers 404", async () => {
    let checks = node(7)
    const f = setup(() => [checks])
    await f.inbox.seed(repository, pr(7))
    await f.tick()
    checks = node(7, { commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: [{ __typename: "CheckRun", databaseId: 1, status: "COMPLETED", conclusion: "FAILURE" }], pageInfo: { hasNextPage: false } } } } }] } })
    f.read.mockImplementationOnce(async () => { throw new NotFoundError("Nothing found at GET /repos/acme/app/pulls/7", 404, "") })
    await expect(f.tick()).rejects.toThrow(NotFoundError)
    expect((await f.inbox.get(repository, 7))?.status).not.toBe("terminal")
  })

  it("marks nothing when the query fails", async () => {
    const f = setup(() => [])
    await f.inbox.seed(repository, pr(7))
    f.graphql.mockResolvedValueOnce({ errors: [{ message: "rate limited" }] } as never)
    await detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock() + 61_000)
    expect(await f.inbox.metaEntries("snapshot-changed:")).toEqual([])
  })

  it("retries a failed probe after two minutes, not on every tick", async () => {
    const f = setup(() => [node(7)])
    await f.inbox.seed(repository, pr(7))
    f.read.mockRejectedValueOnce(new Error("GitHub unavailable"))
    await expect(f.tick()).rejects.toThrow("GitHub unavailable")
    expect(await probeChangedSnapshots(f.inbox, f.read, f.clock() + 10_000)).toBe(0)
    expect(await probeChangedSnapshots(f.inbox, f.read, f.clock() + 121_000)).toBe(1)
  })

  it("probes PRs whose checks settled before PRs whose checks still run", async () => {
    const settled = (number: number) => node(number, { commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [{ __typename: "CheckRun", databaseId: number, status: "COMPLETED", conclusion: "SUCCESS" }], pageInfo: { hasNextPage: false } } } } }] } })
    const prs = [node(1), node(2), node(3), node(4), settled(9)]
    const f = setup(() => prs)
    for (const item of prs) await f.inbox.seed(repository, pr(Number(item.number)))
    await detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock() + 61_000)
    expect(await probeChangedSnapshots(f.inbox, f.read, f.clock() + 61_000, undefined, [], 1)).toBe(2)
    expect(f.read.mock.calls.map(([path]) => path)).toContain(`repos/${repository}/pulls/9`)
    expect(f.read.mock.calls.map(([path]) => path)).toContain(`repos/${repository}/pulls/1`)
    expect(f.read.mock.calls.map(([path]) => path)).not.toContain(`repos/${repository}/pulls/2`)
  })

  it("reports a repository whose query failed", async () => {
    const f = setup(() => [])
    f.graphql.mockRejectedValueOnce(new Error("GitHub 504"))
    const onError = vi.fn()
    await detectChangedPullRequests(f.inbox, () => f.graphql, [repository], f.clock() + 61_000, true, onError)
    expect(onError).toHaveBeenCalledWith(repository, expect.objectContaining({ message: "GitHub 504" }))
  })

  it("reads again a workflow run that a lost completed delivery left running", async () => {
    const run = { id: 77, name: "pkg.pr.new", head_sha: head, status: "in_progress", conclusion: null, updated_at: "2026-10-01T00:00:00Z" }
    const f = setup(() => [node(7)])
    await f.inbox.seed(repository, pr(7))
    await f.inbox.ingest("d-run", "workflow_run", { action: "in_progress", repository: { full_name: repository }, workflow_run: run })
    await f.inbox.ingest("d-check", "check_run", checkRunEvent(repository, { id: 1, name: "ci", head_sha: head, status: "completed", conclusion: "success" }))
    expect(looksMergeReady((await f.inbox.get(repository, 7))!)).toBe(false)
    f.read.mockImplementation(async (path: string): Promise<never[]> => {
      if (path.endsWith("/pulls/7")) return [pr(7, { updated_at: "2026-10-01T01:00:00Z" })] as never[]
      if (path.includes("/check-runs")) return [{ id: 1, name: "ci", head_sha: head, status: "completed", conclusion: "success" }] as never[]
      if (path.endsWith("/actions/runs/77")) return [{ ...run, status: "completed", conclusion: "success", updated_at: "2026-10-01T00:10:00Z" }] as never[]
      return []
    })
    expect(await f.tick()).toBe(1)
    expect(f.read).toHaveBeenCalledWith(`repos/${repository}/actions/runs/77`, ".", f.signal)
    expect(looksMergeReady((await f.inbox.get(repository, 7))!)).toBe(true)
  })

  it("ignores row order and keeps truncated connections visible", () => {
    const rows = (ids: number[]) => node(7, { latestReviews: { nodes: ids.map(id => ({ id: `R${id}`, state: "COMMENTED" })) } })
    expect(openPullRequestFingerprint(rows([1, 2]))).toBe(openPullRequestFingerprint(rows([2, 1])))
    expect(openPullRequestFingerprint(node(7, { mergeable: "UNKNOWN" }))).toBe(openPullRequestFingerprint(node(7)))
    expect(openPullRequestFingerprint(node(7, { mergeable: "CONFLICTING" }))).not.toBe(openPullRequestFingerprint(node(7)))
    expect(openPullRequestFingerprint(node(7, { reviewThreads: { nodes: [], pageInfo: { hasNextPage: true } } }))).not.toBe(openPullRequestFingerprint(node(7)))
  })
})

it("claims issue closers after priority labels, preferring other authors and dropping removed links", async () => {
  const inbox = openInbox({ repositories: [repository], issuePriorityOwner: "Owner", priorityLabels: ["urgent"] })
  for (const number of [1, 2, 3, 4, 5]) {
    await inbox.seed(repository, pr(number, { labels: number === 5 ? ["urgent"] : [] }))
  }
  const scan = async (now: number, linked: number[]) => {
    const nodes = [1, 2, 3, 4, 5].map(number => node(number, {
      author: { login: number === 3 ? "owner" : "dev" },
      closingIssuesReferences: { totalCount: linked.includes(number) ? 1 : 0 },
    }))
    const graphql = vi.fn(async (_query: string) => ({ data: { r0: { pullRequests: { nodes, pageInfo: { hasNextPage: false } } } } }))
    await detectChangedPullRequests(inbox, () => graphql, [repository], now)
    expect(graphql.mock.calls[0]?.[0]).toContain("closingIssuesReferences")
  }
  await scan(100_000, [2, 3, 4])
  await scan(161_000, [3, 4])
  expect((await inbox.claim(5)).map(claim => claim.snapshot.number)).toEqual([5, 4, 3, 1, 2])
})

describe("batched change detection", () => {
  const names = (owner: string, count: number) => Array.from({ length: count }, (_, index) => `${owner}/app-${index}`)
  const reply = (open: (repository: string, after: string | null) => { nodes: unknown[]; next?: string } | undefined) => {
    const requests: Array<{ tokenFor: string; variables: Record<string, string | null> }> = []
    const graphqlFor = (tokenFor: string) => async (_query: string, variables: Record<string, string | number | null>) => {
      requests.push({ tokenFor, variables: variables as Record<string, string | null> })
      return openPullRequestsReply(variables as Record<string, string | null>, open)
    }
    return { requests, graphql: graphqlFor }
  }

  it("sends ten repositories of one owner in one request, and never mixes owners in a request", async () => {
    const acme = names("acme", 25)
    const beta = names("beta", 3)
    const repositories = [...acme.slice(0, 7), ...beta, ...acme.slice(7)]
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const { requests, graphql } = reply(repository => ({ nodes: [sampleGraphqlPullRequest(repository, 1)] }))
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000)
    expect(requests).toHaveLength(4)
    expect(requests.flatMap(({ variables }) => queried(variables).map(name => `${variables.o0}/${name}`))).toEqual([...acme, ...beta])
    for (const { tokenFor, variables } of requests) {
      const owners = Object.entries(variables).filter(([key]) => key.startsWith("o")).map(([, owner]) => owner)
      expect(owners.length).toBeLessThanOrEqual(10)
      expect(new Set(owners)).toEqual(new Set([tokenFor.split("/")[0]]))
    }
    expect((await inbox.openStatuses()).size).toBe(28)
  })

  it("fails only the repository that GitHub could not resolve", async () => {
    const repositories = names("acme", 3)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const { graphql } = reply(repository => repository === "acme/app-1" ? undefined : { nodes: [sampleGraphqlPullRequest(repository, 1)] })
    const onError = vi.fn()
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000, true, onError)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith("acme/app-1", expect.objectContaining({ message: expect.stringContaining("Could not resolve to a Repository with the name 'acme/app-1'.") }))
    expect([...(await inbox.openStatuses()).keys()].sort()).toEqual(["acme/app-0", "acme/app-2"])
  })

  it("reads the other repositories when the App installation lookup of the first one answers 404", async () => {
    const repositories = names("acme", 3)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const { graphql } = reply(repository => ({ nodes: [sampleGraphqlPullRequest(repository, 1)] }))
    const missing = new Error("GitHub App request /repos/acme/app-0/installation failed with 404.", { cause: new NotFoundError("Not Found", 404, "") })
    const onError = vi.fn()
    await detectChangedPullRequests(inbox, repository => repository === "acme/app-0" ? async () => { throw missing } : graphql(repository), repositories, 1_000_000, true, onError)
    expect(onError.mock.calls).toEqual([["acme/app-0", missing]])
    expect([...(await inbox.openStatuses()).keys()].sort()).toEqual(["acme/app-1", "acme/app-2"])
  })

  const queried = (variables: Record<string, string | null>) => Object.entries(variables).filter(([key]) => key.startsWith("n")).map(([, name]) => name)
  const found = (repository: string) => ({ nodes: [sampleGraphqlPullRequest(repository, 1)] })

  it("reads each repository of a batch alone when the batch request drops, and loses none", async () => {
    const repositories = names("acme", 12)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const sizes: number[] = []
    const graphql = () => async (_query: string, variables: Record<string, string | number | null>) => {
      sizes.push(queried(variables as Record<string, string | null>).length)
      if (sizes.length === 1) throw new Error("socket hang up")
      return openPullRequestsReply(variables as Record<string, string | null>, found)
    }
    const onError = vi.fn()
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000, true, onError)
    expect(onError).not.toHaveBeenCalled()
    expect(sizes.filter(size => size === 10)).toHaveLength(1)
    expect(sizes.filter(size => size === 1)).toHaveLength(10)
    expect((await inbox.openStatuses()).size).toBe(12)
  })

  it("asks a batch again alone when GitHub answers with a query error that names no repository", async () => {
    const repositories = names("acme", 3)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const sizes: number[] = []
    const graphql = () => async (_query: string, variables: Record<string, string | number | null>) => {
      const count = queried(variables as Record<string, string | null>).length
      sizes.push(count)
      return count > 1 ? { errors: [{ message: "Query has exceeded the node limit" }] } : openPullRequestsReply(variables as Record<string, string | null>, found)
    }
    const onError = vi.fn()
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000, true, onError)
    expect(onError).not.toHaveBeenCalled()
    expect(sizes).toEqual([3, 1, 1, 1])
  })

  it("does not split a batch for a rate limit or a failed login", async () => {
    for (const failure of [new RateLimitedError("API rate limit exceeded", 403, ""), new ForgeApiError("Bad credentials", 401, "")]) {
      const repositories = names("acme", 12)
      const inbox = openInbox({ repositories, clock: () => 1_000_000 })
      const graphql = vi.fn(() => async () => { throw failure })
      const onError = vi.fn()
      await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000, true, onError)
      expect(graphql).toHaveBeenCalledTimes(2)
      expect(onError).toHaveBeenCalledTimes(12)
    }
  })

  const failures = {
    network: () => { throw new Error("fetch failed") },
    query: () => ({ errors: [{ message: "Query has exceeded the node limit" }] }),
  }

  it.each(["network", "query"] as const)("stops asking in a cycle after three repositories fail alone (%s)", async (kind) => {
    const repositories = names("acme", 40)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const graphql = vi.fn(() => async () => failures[kind]())
    const onError = vi.fn()
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000, true, onError)
    expect(onError).toHaveBeenCalledTimes(40)
    expect(graphql.mock.calls.length).toBeLessThanOrEqual(10)
  })

  it.each(["network", "query"] as const)("reads a repository that failed alone by itself in the next cycle, and the others in a batch (%s)", async (kind) => {
    const repositories = names("acme", 5)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const sizes: number[][] = [[], []]
    let cycle = 0
    const graphql = () => async (_query: string, variables: Record<string, string | number | null>) => {
      const asked = queried(variables as Record<string, string | null>)
      sizes[cycle]!.push(asked.length)
      if (asked.includes("app-2")) return failures[kind]()
      return openPullRequestsReply(variables as Record<string, string | null>, found)
    }
    const onError = vi.fn()
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000, true, onError)
    cycle = 1
    await detectChangedPullRequests(inbox, graphql, repositories, 2_000_000, true, onError)
    expect(onError.mock.calls.map(([repository]) => repository)).toEqual(["acme/app-2", "acme/app-2"])
    expect(sizes[0]!.sort()).toEqual([1, 1, 1, 1, 1, 5])
    expect(sizes[1]!.sort()).toEqual([1, 4])
  })

  it("reads healthy batches before retrying known failures", async () => {
    const repositories = names("acme", 40)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const failed = new Set<string | null>()
    let first = true
    const graphql = () => async (_query: string, variables: Record<string, string | number | null>) => {
      const asked = queried(variables as Record<string, string | null>)
      if (first && asked.length === 1) failed.add(asked[0]!)
      if (first || asked.some(name => failed.has(name))) throw new Error("fetch failed")
      return openPullRequestsReply(variables as Record<string, string | null>, found)
    }
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000, true, vi.fn())
    first = false
    await detectChangedPullRequests(inbox, graphql, repositories, 2_000_000, true, vi.fn())
    expect((await inbox.openStatuses()).size).toBe(repositories.length - failed.size)
  })

  it("asks again, with only the repositories that have another page", async () => {
    const repositories = names("acme", 3)
    const inbox = openInbox({ repositories, clock: () => 1_000_000 })
    const { requests, graphql } = reply((repository, after) => repository === "acme/app-2"
      ? { nodes: [sampleGraphqlPullRequest(repository, after ? 2 : 1)], ...(after ? {} : { next: "page-2" }) }
      : { nodes: [sampleGraphqlPullRequest(repository, 1)] })
    await detectChangedPullRequests(inbox, graphql, repositories, 1_000_000)
    expect(requests.map(({ variables }) => Object.entries(variables).filter(([key]) => key.startsWith("n")).map(([, name]) => name))).toEqual([["app-0", "app-1", "app-2"], ["app-2"]])
    expect(requests[1]?.variables).toMatchObject({ a0: "page-2" })
    expect((await inbox.openStatuses()).get("acme/app-2")?.size).toBe(2)
  })
})
