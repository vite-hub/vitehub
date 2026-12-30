import { ForgeApiError, NotFoundError } from "forges"
import { fake } from "forges/fake"
import type { ForgeProvider, ThreadRef } from "forges"
import type { FakeOptions } from "forges/fake"
import { describe, expect, it } from "vitest"

import { githubTickets } from "../src/tickets.ts"

const body = [
  "Picking June in the range picker also selects 1 July.",
  "",
  "- [x] The range ends on the last day of the picked month",
  "* [ ] The week view keeps its range",
  "",
  "```md",
  "- [ ] An example, not a task",
  "```",
].join("\r\n")

const ref = { source: "github", key: "acme/app#12" }

function tracker(support?: FakeOptions["support"]) {
  let time = Date.UTC(2026, 0, 1)
  const forge = fake({
    forge: "github",
    viewer: "leo",
    support,
    now: () => new Date(time += 60_000),
    seed: {
      repos: [{ repo: "acme/app", labels: ["bug", "calendar"] }],
      threads: [
        { repo: "acme/app", kind: "issue", number: 12, title: "Month range selects the first day of the next month", body, author: "mira", assignees: ["leo"], labels: ["bug", "calendar"] },
        { repo: "acme/app", kind: "issue", number: 13, title: "Another issue" },
        { repo: "acme/app", kind: "pull_request", number: 14, title: "fix: end the range on the last day", body: "Fixes #12", author: "leo" },
      ],
    },
  })
  const issue = forge.store.repos.get("acme/app")!.threads.get("12")!.thread
  issue.labels = [{ name: "bug", colour: "d73a4a" }, { name: "calendar", colour: "1d76db" }]
  return { forge, issue, pull: forge.store.repos.get("acme/app")!.threads.get("14")!.thread.ref, tickets: githubTickets(forge) }
}

function withThreads(forge: ForgeProvider, threads: Partial<ForgeProvider["threads"]>): ForgeProvider {
  return Object.assign(Object.create(forge), { threads: Object.assign(Object.create(forge.threads), threads) })
}

describe("githubTickets()", () => {
  it("reads an issue as a ticket", async () => {
    const { issue, tickets } = tracker()
    const ticket = await tickets.get(ref)
    expect(ticket).toEqual({
      ref,
      sourceName: "GitHub",
      url: issue.url,
      title: "Month range selects the first day of the next month",
      description: body,
      state: { id: "open", name: "Open", type: "unstarted" },
      states: [
        { id: "open", name: "Open", type: "unstarted" },
        { id: "completed", name: "Completed", type: "completed" },
        { id: "not_planned", name: "Not planned", type: "canceled" },
        { id: "duplicate", name: "Duplicate", type: "canceled" },
      ],
      assignees: [expect.objectContaining({ login: "leo" })],
      labels: [{ name: "bug", colour: "d73a4a" }, { name: "calendar", colour: "1d76db" }],
      checklist: [
        { id: "0", text: "The range ends on the last day of the picked month", done: true },
        { id: "1", text: "The week view keeps its range", done: false },
      ],
      pullRequests: [{ ref: expect.objectContaining({ kind: "pull_request", number: "14" }), title: "fix: end the range on the last day", state: "open", url: expect.any(String) }],
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
    })
    expect(ticket).not.toHaveProperty("priority")
    expect(Object.keys(ticket!.assignees[0]!).sort()).toEqual(["avatarUrl", "id", "login", "name", "url"])
  })

  it("reads a ticket without its pull requests when the provider cannot list them", async () => {
    const { tickets } = tracker({ "threads.closingPullRequests": false })
    expect(await tickets.get(ref)).toMatchObject({ ref, pullRequests: [] })
  })

  it("returns undefined for an issue that does not exist, and for a ref of another tracker", async () => {
    const { tickets } = tracker()
    expect(await tickets.get({ source: "github", key: "acme/app#99" })).toBeUndefined()
    expect(await tickets.get({ source: "linear", key: "NOR-142" })).toBeUndefined()
    await expect(tickets.events({ source: "linear", key: "NOR-142" })).rejects.toMatchObject({ name: "NotFoundError" })
  })

  it("says what it can write", () => {
    const { tickets } = tracker()
    expect(tickets).toMatchObject({ source: "github", name: "GitHub", capabilities: { events: true, setState: true, setChecklistItem: true } })
  })

  it("maps the close reason to a state, and sets it", async () => {
    const { issue, tickets } = tracker()
    await tickets.setState(ref, "not_planned")
    expect(issue).toMatchObject({ state: "closed", stateReason: "not_planned" })
    expect((await tickets.get(ref))!.state).toEqual({ id: "not_planned", name: "Not planned", type: "canceled" })
    issue.stateReason = undefined
    expect((await tickets.get(ref))!.state.id).toBe("completed")
    await tickets.setState(ref, "open")
    expect((await tickets.get(ref))!.state.id).toBe("open")
  })

  it("ticks one checklist item and leaves the other lines of the body as they are", async () => {
    const { issue, tickets } = tracker()
    await tickets.setChecklistItem(ref, "1", true)
    expect(issue.body).toBe(body.replace("* [ ] The week", "* [x] The week"))
    await tickets.setChecklistItem(ref, "0", false)
    expect((await tickets.get(ref))!.checklist.map(item => item.done)).toEqual([false, true])
  })

  it("lists the events of a ticket by time, from when it was opened", async () => {
    const { forge, issue, tickets } = tracker()
    await forge.as("mira").threads.createComment(issue.ref, "Still broken in the week view")
    await tickets.setState(ref, "not_planned")
    forge.store.events.at(-1)!.detail = { type: "state_change", state: "closed", reason: "not_planned" }
    await tickets.setState(ref, "open")
    forge.store.events.reverse()

    const events = await tickets.events(ref)
    expect(events.map(event => [event.kind, event.actor?.login, event.state?.id])).toEqual([
      ["opened", "mira", "open"],
      ["comment", "mira", undefined],
      ["state", "leo", "not_planned"],
      ["state", "leo", "open"],
    ])
    expect(events[0]).toMatchObject({ ticket: ref, at: issue.createdAt, summary: "opened" })
    expect(events.map(event => event.at.getTime())).toEqual(events.map(event => event.at.getTime()).sort((a, b) => a - b))
  })

  it("finds the tickets that a pull request closes", async () => {
    const { pull, tickets } = tracker()
    expect(await tickets.forPullRequest(pull)).toEqual([ref])
  })
  it("does not read or write a pull request as a ticket", async () => {
    const { forge } = tracker()
    const tickets = githubTickets(withThreads(forge, {
      get: (thread: ThreadRef, options?: { signal?: AbortSignal }) => forge.threads.get({ ...thread, kind: forge.store.repos.get("acme/app")!.threads.get(thread.number!)!.thread.kind }, options),
    }))
    const pull = { source: "github", key: "acme/app#14" }
    expect(await tickets.get(pull)).toBeUndefined()
    await expect(tickets.setState(pull, "completed")).rejects.toBeInstanceOf(NotFoundError)
    await expect(tickets.setChecklistItem(pull, "0", true)).rejects.toBeInstanceOf(NotFoundError)
    await expect(tickets.events(pull)).rejects.toBeInstanceOf(NotFoundError)
    expect(forge.store.repos.get("acme/app")!.threads.get("14")!.thread.state).toBe("open")
  })

  it("returns undefined for a missing issue when the closing pull requests fail first", async () => {
    const { forge } = tracker()
    const tickets = githubTickets(withThreads(forge, {
      get: async (thread: ThreadRef, options?: { signal?: AbortSignal }) => {
        await new Promise(resolve => setTimeout(resolve, 10))
        return forge.threads.get(thread, options)
      },
      closingPullRequests: () => {
        const failure = () => Promise.reject(new ForgeApiError("GraphQL ClosingPullRequests failed: Could not resolve to an Issue.", 200, ""))
        return { warnings: [], page: failure, [Symbol.asyncIterator]: () => ({ next: failure }) }
      },
    }))
    expect(await tickets.get({ source: "github", key: "acme/app#99" })).toBeUndefined()
  })

  it("rejects a state that a GitHub issue does not have, before it sends anything", async () => {
    const { issue, tickets } = tracker()
    await expect(tickets.setState(ref, "reopened")).rejects.toBeInstanceOf(NotFoundError)
    expect(issue.state).toBe("open")
  })

  it("reads and ticks a task after inline code delimited by three backticks", async () => {
    const { issue, tickets } = tracker()
    const original = [
      "~~~example `md`",
      "- [ ] Example",
      "~~~",
      "",
      "```npm run build```",
      "",
      "- [ ] Ship",
    ].join("\r\n")
    issue.body = original

    expect((await tickets.get(ref))!.checklist).toEqual([{ id: "0", text: "Ship", done: false }])
    await tickets.setChecklistItem(ref, "0", true)
    expect(issue.body).toBe(original.replace("[ ] Ship", "[x] Ship"))
  })

  it("skips task lines in code fences and HTML comments, as GitHub does", async () => {
    const { issue, tickets } = tracker()
    issue.body = [
      "<!--",
      "- [ ] A template hint",
      "-->",
      "```",
      "~~~",
      "- [ ] Inside the backtick fence",
      "```",
      "````md",
      "```",
      "- [ ] Inside the four-backtick fence",
      "````",
      "- [ ] The real task",
    ].join("\n")
    expect((await tickets.get(ref))!.checklist).toEqual([{ id: "0", text: "The real task", done: false }])
    await tickets.setChecklistItem(ref, "0", true)
    expect(issue.body.split("\n").at(-1)).toBe("- [x] The real task")
  })
})
