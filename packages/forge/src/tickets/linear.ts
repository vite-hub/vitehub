/*
 * Linear as a tracker, on Linear's GraphQL API with plain `fetch`.
 *
 * - `get()` is one request: the issue by its identifier, with the workflow states of its team, its labels, and its
 *   GitHub pull request attachments. The ticket's `states` are the team's states in workflow order: triage and
 *   backlog first, then by position within each type.
 * - The checklist is the task list of the description, read and written by the reader that the GitHub adapter uses.
 * - `events()` pages through the issue's history and comments. Linear's history has no entry for the opening, so it
 *   adds one from the issue.
 * - `forPullRequest()` reads the pull request from a `forges` provider, because a `ThreadRef` has no branch or title.
 *   It takes the Linear keys in the branch and the title, and asks Linear for the issues that have the pull request's
 *   URL as an attachment, in one request. Without a `provider` it rejects with `UnsupportedOperationError`.
 * - Errors are the classes of `forges`. The credential never reaches a message or a body.
 *
 * A pull request's state comes from `metadata.status` of Linear's GitHub attachment. Any other value reads as
 * `unknown`.
 */
import { ForbiddenError, ForgeApiError, NotFoundError, RateLimitedError, TokenRevokedError, UnsupportedOperationError } from "forges"
import type { ForgeProvider, ThreadState } from "forges"

import { forgeDiagnostics } from "../error-diagnostics.ts"
import { mapTasks, readChecklist } from "./checklist.ts"
import type { Ticket, TicketEvent, TicketEventKind, TicketOptions, TicketPerson, TicketPriority, TicketProvider, TicketPullRequest, TicketRef, TicketState, TicketStateType } from "./model.ts"

const source = "linear"
const name = "Linear"
const endpoint = "https://api.linear.app/graphql"
const keyPattern = /^([A-Z][A-Z0-9]*)-(\d+)$/i
const stateOrder = ["triage", "backlog", "unstarted", "started", "completed", "canceled"]
const priorities: Record<number, TicketPriority["level"]> = {
  1: "urgent",
  2: "high",
  3: "medium",
  4: "low",
}
const pullUrl = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/

export type LinearTicketsOptions =
  | {
      /** A personal API key. Linear takes it as the whole `Authorization` header. */
      apiKey: string
      accessToken?: undefined
      fetch?: typeof fetch
      /** Reads the pull request for `forPullRequest()`. */
      provider?: ForgeProvider
    }
  | {
      /** An OAuth access token, sent as a bearer token. */
      accessToken: string
      apiKey?: undefined
      fetch?: typeof fetch
      provider?: ForgeProvider
    }

interface LinearUser {
  id: string
  name: string
  displayName: string
  avatarUrl?: string | null
  url: string
}
interface LinearState {
  id: string
  name: string
  type: string
  position?: number
}
interface LinearHistory {
  id: string
  createdAt: string
  actor?: LinearUser | null
  fromState?: LinearState | null
  toState?: LinearState | null
  fromAssignee?: LinearUser | null
  toAssignee?: LinearUser | null
  addedLabels?: Array<{ name: string }> | null
  removedLabels?: Array<{ name: string }> | null
  toTitle?: string | null
  toPriority?: number | null
  updatedDescription?: boolean | null
}
interface LinearComment {
  id: string
  createdAt: string
  user?: LinearUser | null
}
interface LinearPage<T> {
  nodes: T[]
  pageInfo: { hasNextPage: boolean; endCursor?: string | null }
}
interface LinearIssue {
  id: string
  identifier: string
  title: string
  description?: string | null
  url: string
  priority: number
  priorityLabel: string
  createdAt: string
  updatedAt: string
  state: LinearState
  assignee?: LinearUser | null
  labels: { nodes: Array<{ name: string; color: string }> }
  team: { states: { nodes: LinearState[] } }
  attachments: { nodes: Array<{ title: string; url: string; metadata?: { status?: string } }> }
}

const userFields = "id name displayName avatarUrl url"
const issueFields = `id identifier title description url priority priorityLabel createdAt updatedAt
  state { id name type }
  assignee { ${userFields} }
  labels { nodes { name color } }
  team { states { nodes { id name type position } } }
  attachments { nodes { title url metadata } }`
const issueQuery = `query($team: String!, $number: Float!) { issues(first: 1, filter: { team: { key: { eqIgnoreCase: $team } }, number: { eq: $number } }) { nodes { ${issueFields} } } }`
const eventsQuery = `query($team: String!, $number: Float!, $withHistory: Boolean!, $withComments: Boolean!, $history: String, $comments: String) {
  issues(first: 1, filter: { team: { key: { eqIgnoreCase: $team } }, number: { eq: $number } }) { nodes {
    identifier createdAt creator { ${userFields} }
    history(first: 100, after: $history) @include(if: $withHistory) { pageInfo { hasNextPage endCursor } nodes {
      id createdAt actor { ${userFields} } fromState { id name type } toState { id name type } fromAssignee { ${userFields} } toAssignee { ${userFields} }
      addedLabels { name } removedLabels { name } toTitle toPriority updatedDescription } }
    comments(first: 100, after: $comments) @include(if: $withComments) { pageInfo { hasNextPage endCursor } nodes { id createdAt user { ${userFields} } } }
  } }
}`
const updateQuery = "mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }"

/**
 * Linear as a tracker: an issue is a ticket, its workflow state is its state, and the task list of its description
 * is its checklist. Pass `apiKey` or `accessToken`. Pass `provider`, a `forges` provider for the repository, so that
 * `forPullRequest()` can read the pull request.
 */
export function linearTickets(options: LinearTicketsOptions): Required<TicketProvider> {
  const token = options.apiKey ?? options.accessToken
  if (!token) throw forgeDiagnostics.FORGE_LINEAR_CREDENTIAL_MISSING()
  const authorization = options.apiKey ? token : `Bearer ${token}`
  const doFetch = options.fetch ?? fetch
  const context = { url: endpoint, method: "POST" }

  async function request(query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const response = await doFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: authorization },
      body: JSON.stringify({ query, variables }),
      signal,
    })
    const text = (await response.text()).replaceAll(token!, "[redacted]")
    let parsed:
      | {
          data?: unknown
          errors?: Array<{ message?: string; extensions?: { code?: string; type?: string } }>
        }
      | undefined
    try {
      parsed = JSON.parse(text)
    } catch {
      // An HTML error page has no JSON. The status decides.
    }
    const failure = parsed?.errors?.[0]
    const code = String(failure?.extensions?.code ?? failure?.extensions?.type ?? "")
      .toUpperCase()
      .replaceAll(" ", "_")
    const detail = failure?.message ?? `HTTP ${response.status}`
    if (response.status === 429 || code === "RATELIMITED") {
      throw new RateLimitedError(`Linear rate limited the request: ${detail}`, 429, text, {
        resetAt: resetAt(response.headers),
        ...context,
      })
    }
    if (response.status === 401 || code === "AUTHENTICATION_ERROR")
      throw new TokenRevokedError("Linear rejected the credential. Check the API key or the access token.", response.status, text, context)
    if (response.status === 403 || code === "FORBIDDEN") throw new ForbiddenError(`Linear refused the request: ${detail}`, response.status, text, "unknown", context)
    if (!response.ok || failure || !parsed?.data) throw new ForgeApiError(`Linear failed the request: ${detail}`, response.status, text, context)
    return parsed.data
  }

  async function readIssue(ref: TicketRef, signal?: AbortSignal): Promise<LinearIssue | undefined> {
    const key = keyPattern.exec(ref.source === source ? ref.key : "")
    if (!key) return undefined
    // SAFETY: the query selects exactly these fields, and request() threw unless Linear answered with data.
    const data = await request(issueQuery, { team: key[1]!.toUpperCase(), number: Number(key[2]) }, signal) as { issues: LinearPage<LinearIssue> }
    return data.issues.nodes[0]
  }

  async function existing(ref: TicketRef, signal?: AbortSignal): Promise<LinearIssue> {
    const issue = await readIssue(ref, signal)
    if (!issue) throw new NotFoundError(`${ref.source} ${ref.key} is not a Linear issue that the credential can see.`, 404, "", context)
    return issue
  }

  return {
    source,
    name,
    capabilities: { events: true, setState: true, setChecklistItem: true },
    async get(ref, { signal }: TicketOptions = {}) {
      const issue = await readIssue(ref, signal)
      return issue && toTicket(issue)
    },
    async events(ref, { signal }: TicketOptions = {}) {
      const key = keyPattern.exec(ref.source === source ? ref.key : "")
      if (!key) throw new NotFoundError(`${ref.source} ${ref.key} is not a Linear issue key such as NOR-142.`, 404, "", context)
      const team = key[1]!.toUpperCase()
      const number = Number(key[2])
      const history: LinearHistory[] = []
      const comments: LinearComment[] = []
      let opened: TicketEvent | undefined
      let cursors: { history?: string; comments?: string } = {}
      let more = { history: true, comments: true }
      while (more.history || more.comments) {
        const variables = {
          team,
          number,
          withHistory: more.history,
          withComments: more.comments,
          ...cursors,
        }
        // SAFETY: eventsQuery selects the creator and includes each event connection only while it has pages left.
        const page = await request(eventsQuery, variables, signal) as {
          issues: LinearPage<{
            identifier: string
            createdAt: string
            creator?: LinearUser | null
            history?: LinearPage<LinearHistory>
            comments?: LinearPage<LinearComment>
          }>
        }
        const issue = page.issues.nodes[0]
        if (!issue) throw new NotFoundError(`${ref.key} is not a Linear issue that the credential can see.`, 404, "", context)
        opened ??= {
          id: `${ref.key}-opened`,
          ticket: ref,
          kind: "opened",
          at: new Date(issue.createdAt),
          actor: issue.creator ? toPerson(issue.creator) : undefined,
          summary: "opened",
        }
        history.push(...(issue.history?.nodes ?? []))
        comments.push(...(issue.comments?.nodes ?? []))
        more = {
          history: more.history && !!issue.history?.pageInfo.hasNextPage,
          comments: more.comments && !!issue.comments?.pageInfo.hasNextPage,
        }
        cursors = {
          ...(more.history && { history: issue.history!.pageInfo.endCursor! }),
          ...(more.comments && { comments: issue.comments!.pageInfo.endCursor! }),
        }
      }
      const events = [
        opened!,
        ...history.map((node) => historyEvent(ref, node)),
        ...comments.map((comment) => ({
          id: comment.id,
          ticket: ref,
          kind: "comment" as const,
          at: new Date(comment.createdAt),
          actor: comment.user ? toPerson(comment.user) : undefined,
          summary: "commented",
        })),
      ]
      return events.sort((a, b) => a.at.getTime() - b.at.getTime())
    },
    async forPullRequest(pull, { signal }: TicketOptions = {}) {
      if (!options.provider) throw new UnsupportedOperationError("Linear's forPullRequest() needs the provider option, a forges provider that reads the pull request's branch, title and URL.")
      const thread = await options.provider.threads.get(pull, { signal })
      const keys = new Map<string, { team: string; number: number }>()
      for (const text of [thread.branches?.head.ref, thread.title]) {
        for (const [, team, number] of text?.matchAll(/(?<![A-Z0-9])([A-Z][A-Z0-9]*)-(\d+)(?![A-Z0-9])/gi) ?? [])
          keys.set(`${team!.toUpperCase()}-${number}`, {
            team: team!.toUpperCase(),
            number: Number(number),
          })
      }
      const filter = {
        or: [...keys.values()].map(({ team, number }) => ({
          team: { key: { eqIgnoreCase: team } },
          number: { eq: number },
        })),
      }
      if (!keys.size && !thread.url) return []
      const parts = [keys.size && "issues(filter: $filter) { nodes { identifier } }", thread.url && "attachmentsForURL(url: $url) { nodes { issue { identifier } } }"].filter(Boolean)
      const declared = [keys.size && "$filter: IssueFilter", thread.url && "$url: String!"].filter(Boolean)
      // SAFETY: each selected lookup returns issue identifiers, and the result type allows either lookup to be absent.
      const data = await request(`query(${declared.join(", ")}) { ${parts.join(" ")} }`, { ...(thread.url && { url: thread.url }), ...(keys.size && { filter }) }, signal) as {
        issues?: LinearPage<{ identifier: string }>
        attachmentsForURL?: { nodes: Array<{ issue: { identifier: string } }> }
      }
      const identifiers = [...(data.issues?.nodes.map((node) => node.identifier) ?? []), ...(data.attachmentsForURL?.nodes.map((node) => node.issue.identifier) ?? [])]
      return [...new Set(identifiers)].map((key) => ({ source, key }))
    },
    async setState(ref, state, { signal }: TicketOptions = {}) {
      if (!keyPattern.test(ref.source === source ? ref.key : "")) throw new NotFoundError(`${ref.source} ${ref.key} is not a Linear issue key such as NOR-142.`, 404, "", context)
      await update(ref.key, { stateId: state }, signal)
    },
    async setChecklistItem(ref, item, done, { signal }: TicketOptions = {}) {
      const issue = await existing(ref, signal)
      const current = issue.description ?? ""
      const description = mapTasks(current, (task) => (task.id === item ? done : task.done))
      if (description !== current) await update(issue.id, { description }, signal)
    },
  }

  async function update(id: string, input: Record<string, unknown>, signal?: AbortSignal) {
    // SAFETY: updateQuery selects the success flag and request() rejects GraphQL errors before returning data.
    const { issueUpdate } = await request(updateQuery, { id, input }, signal) as { issueUpdate: { success: boolean } }
    if (!issueUpdate.success) throw new ForgeApiError("Linear did not update the issue.", 200, "", context)
  }
}

function toTicket(issue: LinearIssue): Ticket {
  return {
    ref: { source, key: issue.identifier },
    sourceName: name,
    url: issue.url,
    title: issue.title,
    description: issue.description ?? undefined,
    state: toState(issue.state),
    states: issue.team.states.nodes
      .map((state, index) => ({ state, index }))
      .sort((a, b) => stateOrder.indexOf(a.state.type) - stateOrder.indexOf(b.state.type) || (a.state.position ?? 0) - (b.state.position ?? 0) || a.index - b.index)
      .map(({ state }) => toState(state)),
    assignees: issue.assignee ? [toPerson(issue.assignee)] : [],
    priority: priorities[issue.priority] && {
      level: priorities[issue.priority]!,
      name: issue.priorityLabel,
    },
    labels: issue.labels.nodes.map((label) => ({
      name: label.name,
      colour: label.color.replace(/^#/, "").toLowerCase(),
    })),
    checklist: readChecklist(issue.description ?? ""),
    pullRequests: issue.attachments.nodes.filter((attachment) => pullUrl.test(attachment.url)).map(toPullRequest),
    createdAt: new Date(issue.createdAt),
    updatedAt: new Date(issue.updatedAt),
  }
}

function toPullRequest(attachment: LinearIssue["attachments"]["nodes"][number]): TicketPullRequest {
  const status = attachment.metadata?.status
  const state: ThreadState = status === "open" || status === "closed" || status === "merged" ? status : "unknown"
  return { title: attachment.title, state, url: attachment.url }
}

function toState(state: LinearState): TicketState {
  return { id: state.id, name: state.name, type: isStateType(state.type) ? state.type : "backlog" }
}

function isStateType(type: string): type is TicketStateType {
  return type === "backlog" || type === "unstarted" || type === "started" || type === "completed" || type === "canceled"
}

function toPerson(user: LinearUser): TicketPerson {
  return {
    id: user.id,
    login: user.displayName,
    name: user.name,
    avatarUrl: user.avatarUrl ?? undefined,
    url: user.url,
  }
}

function historyEvent(ticket: TicketRef, node: LinearHistory): TicketEvent {
  const parts: Array<[TicketEventKind, string]> = []
  if (node.toState) parts.push(["state", node.fromState ? `moved from ${node.fromState.name} to ${node.toState.name}` : `moved to ${node.toState.name}`])
  if (node.toAssignee) parts.push(["assignment", `assigned to ${node.toAssignee.name}`])
  else if (node.fromAssignee) parts.push(["assignment", `unassigned ${node.fromAssignee.name}`])
  if (node.addedLabels?.length) parts.push(["label", `added the ${node.addedLabels.length > 1 ? "labels" : "label"} ${node.addedLabels.map((label) => label.name).join(", ")}`])
  if (node.removedLabels?.length) parts.push(["label", `removed the ${node.removedLabels.length > 1 ? "labels" : "label"} ${node.removedLabels.map((label) => label.name).join(", ")}`])
  if (node.toPriority != null) parts.push(["other", "changed the priority"])
  if (node.toTitle != null) parts.push(["other", "renamed the ticket"])
  if (node.updatedDescription) parts.push(["other", "edited the description"])
  return {
    id: node.id,
    ticket,
    kind: parts[0]?.[0] ?? "other",
    at: new Date(node.createdAt),
    actor: node.actor ? toPerson(node.actor) : undefined,
    state: node.toState ? toState(node.toState) : undefined,
    summary: parts.map((part) => part[1]).join(", ") || "updated the ticket",
  }
}

function resetAt(headers: Headers): Date | undefined {
  const wait = Number(headers.get("retry-after"))
  if (wait > 0) return new Date(Date.now() + wait * 1000)
  const reset = Number(headers.get("x-ratelimit-requests-reset"))
  return reset > 0 ? new Date(reset) : undefined
}
