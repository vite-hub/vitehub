import { ForbiddenError, NotFoundError, RateLimitedError, TokenRevokedError, UnsupportedOperationError } from "forges"
import { fake } from "forges/fake"
import { describe, expect, it } from "vitest"

import { linearTickets } from "../src/tickets.ts"

const apiKey = "lin_api_s3cr3t"
const ref = { source: "linear", key: "NOR-142" }
const description = ["Picking June in the range picker also selects 1 July.", "", "- [x] The range ends on the last day of the picked month", "- [ ] The week view keeps its range"].join("\n")

const mira = {
  id: "user-mira",
  name: "Mira Holt",
  displayName: "mira",
  avatarUrl: "https://linear.test/mira.png",
  url: "https://linear.app/acme/profiles/mira",
}
const leo = {
  id: "user-leo",
  name: "Leo Brandt",
  displayName: "leo",
  avatarUrl: null,
  url: "https://linear.app/acme/profiles/leo",
}
const todo = { id: "state-todo", name: "Todo", type: "unstarted", position: 0 }
const review = { id: "state-review", name: "In Review", type: "started", position: 2 }

const issue = {
  id: "issue-uuid",
  identifier: "NOR-142",
  title: "Month range selects the first day of the next month",
  description,
  url: "https://linear.app/acme/issue/NOR-142/month-range",
  priority: 2,
  priorityLabel: "High",
  createdAt: "2026-01-05T09:00:00.000Z",
  updatedAt: "2026-01-07T12:30:00.000Z",
  state: { id: "state-progress", name: "In Progress", type: "started" },
  assignee: leo,
  labels: {
    nodes: [
      { name: "Bug", color: "#EB5757" },
      { name: "Calendar", color: "#26b5ce" },
    ],
  },
  team: {
    states: {
      nodes: [
        { id: "state-done", name: "Done", type: "completed", position: 0 },
        review,
        { id: "state-progress", name: "In Progress", type: "started", position: 1 },
        { id: "state-duplicate", name: "Duplicate", type: "canceled", position: 1 },
        { id: "state-canceled", name: "Canceled", type: "canceled", position: 0 },
        todo,
        { id: "state-triage", name: "Triage", type: "triage", position: 0 },
        { id: "state-backlog", name: "Backlog", type: "backlog", position: 0 },
      ],
    },
  },
  attachments: {
    nodes: [
      {
        title: "fix: end the range on the last day",
        url: "https://github.com/acme/app/pull/14",
        metadata: { status: "merged" },
      },
      { title: "Draft of the week view", url: "https://github.com/acme/app/pull/15", metadata: {} },
      { title: "Sentry issue", url: "https://sentry.test/issues/9", metadata: { status: "open" } },
    ],
  },
}

type Reply = (request: { query: string; variables: Record<string, unknown> }) => unknown

function linear(reply: Reply, options: Partial<Parameters<typeof linearTickets>[0]> = {}) {
  const requests: Array<{
    url: string
    headers: Record<string, string>
    query: string
    variables: Record<string, unknown>
  }> = []
  const tickets = linearTickets({
    apiKey,
    ...options,
    fetch: async (url, init) => {
      const body = JSON.parse(String(init!.body))
      requests.push({ url, headers: init!.headers as Record<string, string>, ...body })
      const answer = reply(body)
      return answer instanceof Response ? answer : Response.json({ data: answer })
    },
  } as Parameters<typeof linearTickets>[0])
  return { requests, tickets }
}

function failure(status: number, type: string, headers?: Record<string, string>) {
  return new Response(
    JSON.stringify({
      errors: [{ message: type, extensions: { type, code: type.toUpperCase().replaceAll(" ", "_") } }],
    }),
    { status, headers },
  )
}

describe("linearTickets()", () => {
  it("reads an issue as a ticket, in one request", async () => {
    const { requests, tickets } = linear(() => ({ issues: { nodes: [issue] } }))
    const ticket = await tickets.get(ref)
    expect(ticket).toEqual({
      ref,
      sourceName: "Linear",
      url: issue.url,
      title: issue.title,
      description,
      state: { id: "state-progress", name: "In Progress", type: "started" },
      states: [
        { id: "state-triage", name: "Triage", type: "backlog" },
        { id: "state-backlog", name: "Backlog", type: "backlog" },
        { id: "state-todo", name: "Todo", type: "unstarted" },
        { id: "state-progress", name: "In Progress", type: "started" },
        { id: "state-review", name: "In Review", type: "started" },
        { id: "state-done", name: "Done", type: "completed" },
        { id: "state-canceled", name: "Canceled", type: "canceled" },
        { id: "state-duplicate", name: "Duplicate", type: "canceled" },
      ],
      assignees: [{ id: "user-leo", login: "leo", name: "Leo Brandt", avatarUrl: undefined, url: leo.url }],
      priority: { level: "high", name: "High" },
      labels: [
        { name: "Bug", colour: "eb5757" },
        { name: "Calendar", colour: "26b5ce" },
      ],
      checklist: [
        { id: "0", text: "The range ends on the last day of the picked month", done: true },
        { id: "1", text: "The week view keeps its range", done: false },
      ],
      pullRequests: [
        {
          title: "fix: end the range on the last day",
          state: "merged",
          url: "https://github.com/acme/app/pull/14",
        },
        {
          title: "Draft of the week view",
          state: "unknown",
          url: "https://github.com/acme/app/pull/15",
        },
      ],
      createdAt: new Date(issue.createdAt),
      updatedAt: new Date(issue.updatedAt),
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      url: "https://api.linear.app/graphql",
      variables: { team: "NOR", number: 142 },
    })
    expect(requests[0]!.headers.authorization).toBe(apiKey)
  })

  it("sends an OAuth access token as a bearer token", async () => {
    const { requests, tickets } = linear(() => ({ issues: { nodes: [] } }), {
      apiKey: undefined,
      accessToken: "lin_oauth_t0ken",
    })
    await tickets.get(ref)
    expect(requests[0]!.headers.authorization).toBe("Bearer lin_oauth_t0ken")
  })

  it("reads an issue without the optional fields", async () => {
    const { tickets } = linear(() => ({
      issues: {
        nodes: [
          {
            ...issue,
            description: null,
            assignee: null,
            priority: 0,
            priorityLabel: "No priority",
            labels: { nodes: [] },
            attachments: { nodes: [] },
          },
        ],
      },
    }))
    const ticket = await tickets.get(ref)
    expect(ticket).toMatchObject({
      ref,
      assignees: [],
      labels: [],
      checklist: [],
      pullRequests: [],
    })
    expect(ticket!.description).toBeUndefined()
    expect(ticket!.priority).toBeUndefined()
  })

  it("returns undefined for an issue that does not exist, and for a ref of another tracker", async () => {
    const { requests, tickets } = linear(() => ({ issues: { nodes: [] } }))
    expect(await tickets.get(ref)).toBeUndefined()
    expect(await tickets.get({ source: "github", key: "acme/app#12" })).toBeUndefined()
    expect(await tickets.get({ source: "linear", key: "not a key" })).toBeUndefined()
    expect(requests).toHaveLength(1)
    await expect(tickets.events(ref)).rejects.toBeInstanceOf(NotFoundError)
    await expect(tickets.setChecklistItem(ref, "0", true)).rejects.toBeInstanceOf(NotFoundError)
  })

  it("says what it can write", () => {
    const { tickets } = linear(() => ({}))
    expect(tickets).toMatchObject({
      source: "linear",
      name: "Linear",
      capabilities: { events: true, setState: true, setChecklistItem: true },
    })
  })

  it("rejects with the error classes of forges, and never with the credential", async () => {
    const cases = [
      [failure(401, "authentication error"), TokenRevokedError],
      [failure(400, "authentication error"), TokenRevokedError],
      [failure(403, "forbidden"), ForbiddenError],
      [failure(429, "ratelimited", { "retry-after": "30" }), RateLimitedError],
      [new Response("<html>Unauthorized</html>", { status: 401 }), TokenRevokedError],
    ] as const
    for (const [response, type] of cases) {
      const { tickets } = linear(() => response)
      const error = await tickets.get(ref).catch((error) => error)
      expect(error).toBeInstanceOf(type)
      expect(`${error.message} ${error.body} ${JSON.stringify(error)}`).not.toContain(apiKey)
      expect(error).toMatchObject({ url: "https://api.linear.app/graphql", method: "POST" })
    }
  })

  it("says when to send again after a rate limit", async () => {
    const reset = Date.UTC(2026, 0, 7, 13)
    const { tickets } = linear(() => failure(400, "ratelimited", { "x-ratelimit-requests-reset": String(reset) }))
    await expect(tickets.get(ref)).rejects.toMatchObject({
      name: "RateLimitedError",
      status: 429,
      resetAt: new Date(reset),
    })
  })

  it("rejects with a ForgeApiError when a query fails with status 200", async () => {
    const { tickets } = linear(() =>
      Response.json({
        errors: [{ message: "Cannot query field", extensions: { type: "graphql error" } }],
      }),
    )
    await expect(tickets.get(ref)).rejects.toMatchObject({
      name: "ForgeApiError",
      status: 200,
      message: "Linear failed the request: Cannot query field",
    })
  })

  it("moves the ticket to a state, by the id of the state", async () => {
    const { requests, tickets } = linear(() => ({ issueUpdate: { success: true } }))
    await tickets.setState(ref, "state-review")
    expect(requests).toHaveLength(1)
    expect(requests[0]!.query).toContain("issueUpdate(id: $id, input: $input)")
    expect(requests[0]!.variables).toEqual({ id: "NOR-142", input: { stateId: "state-review" } })
  })

  it("ticks one checklist item and leaves the other lines of the description as they are", async () => {
    const { requests, tickets } = linear(({ query }) => (query.includes("issueUpdate") ? { issueUpdate: { success: true } } : { issues: { nodes: [issue] } }))
    await tickets.setChecklistItem(ref, "1", true)
    expect(requests).toHaveLength(2)
    expect(requests[1]!.variables).toEqual({
      id: "issue-uuid",
      input: { description: description.replace("- [ ] The week", "- [x] The week") },
    })
    await tickets.setChecklistItem(ref, "0", true)
    expect(requests).toHaveLength(3)
  })

  it("lists the events of a ticket by time, from when it was created, across pages", async () => {
    const { requests, tickets } = linear(({ variables }) => ({
      issues: {
        nodes: [
          {
            identifier: "NOR-142",
            createdAt: issue.createdAt,
            creator: mira,
            history: variables.history
              ? {
                  pageInfo: { hasNextPage: false, endCursor: "h2" },
                  nodes: [
                    {
                      id: "h-3",
                      createdAt: "2026-01-07T10:00:00.000Z",
                      actor: null,
                      fromState: null,
                      toState: null,
                      fromAssignee: null,
                      toAssignee: null,
                      addedLabels: null,
                      removedLabels: null,
                      fromTitle: null,
                      toTitle: null,
                      fromPriority: 0,
                      toPriority: 2,
                      updatedDescription: true,
                    },
                  ],
                }
              : {
                  pageInfo: { hasNextPage: true, endCursor: "h1" },
                  nodes: [
                    {
                      id: "h-2",
                      createdAt: "2026-01-06T10:00:00.000Z",
                      actor: leo,
                      fromState: todo,
                      toState: review,
                      fromAssignee: null,
                      toAssignee: null,
                      addedLabels: null,
                      removedLabels: null,
                      fromTitle: null,
                      toTitle: null,
                      fromPriority: null,
                      toPriority: null,
                      updatedDescription: null,
                    },
                    {
                      id: "h-1",
                      createdAt: "2026-01-05T10:00:00.000Z",
                      actor: mira,
                      fromState: null,
                      toState: null,
                      fromAssignee: null,
                      toAssignee: leo,
                      addedLabels: [{ name: "Bug" }],
                      removedLabels: [],
                      fromTitle: null,
                      toTitle: null,
                      fromPriority: null,
                      toPriority: null,
                      updatedDescription: null,
                    },
                  ],
                },
            comments: variables.history
              ? undefined
              : {
                  pageInfo: { hasNextPage: false, endCursor: "c1" },
                  nodes: [{ id: "c-1", createdAt: "2026-01-06T11:00:00.000Z", user: mira }],
                },
          },
        ],
      },
    }))
    const events = await tickets.events(ref)
    expect(events.map((event) => [event.id, event.kind, event.actor?.login, event.state?.id, event.summary])).toEqual([
      ["NOR-142-opened", "opened", "mira", undefined, "opened"],
      ["h-1", "assignment", "mira", undefined, "assigned to Leo Brandt, added the label Bug"],
      ["h-2", "state", "leo", "state-review", "moved from Todo to In Review"],
      ["c-1", "comment", "mira", undefined, "commented"],
      ["h-3", "other", undefined, undefined, "changed the priority, edited the description"],
    ])
    expect(events[2]).toMatchObject({
      ticket: ref,
      at: new Date("2026-01-06T10:00:00.000Z"),
      state: { id: "state-review", name: "In Review", type: "started" },
    })
    expect(requests.map((request) => request.variables)).toEqual([
      { team: "NOR", number: 142, withHistory: true, withComments: true },
      { team: "NOR", number: 142, withHistory: true, withComments: false, history: "h1" },
    ])
  })

  describe("forPullRequest()", () => {
    function pullRequest(title: string, branch: string) {
      const forge = fake({
        forge: "github",
        viewer: "leo",
        seed: {
          repos: [{ repo: "acme/app" }],
          threads: [{ repo: "acme/app", kind: "pull_request", number: 14, title }],
        },
      })
      const thread = forge.store.repos.get("acme/app")!.threads.get("14")!.thread
      thread.branches = { head: { ref: branch }, base: { ref: "main" } }
      return { forge, thread }
    }

    it("finds the keys in the branch and the title, and the issues that link the pull request", async () => {
      const { forge, thread } = pullRequest("NOR-142: end the range on the last day (utf-8)", "leo/nor-142-eng-7-month-range")
      const { requests, tickets } = linear(
        () => ({
          issues: { nodes: [{ identifier: "NOR-142" }] },
          attachmentsForURL: {
            nodes: [{ issue: { identifier: "NOR-150" } }, { issue: { identifier: "NOR-142" } }],
          },
        }),
        { provider: forge },
      )
      expect(await tickets.forPullRequest(thread.ref)).toEqual([ref, { source: "linear", key: "NOR-150" }])
      expect(requests).toHaveLength(1)
      expect(requests[0]!.variables).toEqual({
        url: thread.url,
        filter: {
          or: [
            { team: { key: { eqIgnoreCase: "NOR" } }, number: { eq: 142 } },
            { team: { key: { eqIgnoreCase: "ENG" } }, number: { eq: 7 } },
            { team: { key: { eqIgnoreCase: "UTF" } }, number: { eq: 8 } },
          ],
        },
      })
    })

    it("asks only for the linked issues when the branch and the title name no key", async () => {
      const { forge, thread } = pullRequest("End the range on the last day", "leo/month-range")
      const { requests, tickets } = linear(() => ({ attachmentsForURL: { nodes: [] } }), {
        provider: forge,
      })
      expect(await tickets.forPullRequest(thread.ref)).toEqual([])
      expect(requests[0]!.query).not.toContain("issues(")
      expect(requests[0]!.variables).toEqual({ url: thread.url })
    })

    it("rejects without a forges provider, because a pull request ref has no branch, title or URL", async () => {
      const { thread } = pullRequest("NOR-142", "main")
      const { requests, tickets } = linear(() => ({}))
      await expect(tickets.forPullRequest(thread.ref)).rejects.toBeInstanceOf(UnsupportedOperationError)
      expect(requests).toHaveLength(0)
    })
  })
})
