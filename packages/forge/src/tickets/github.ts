/*
 * GitHub Issues as a tracker, on the thread verbs of a `forges` provider.
 *
 * - The id of a closed state is the `state_reason` of the issue, so `setState()` sends the id as the close reason.
 *   An issue closed with no reason is `completed`.
 * - The checklist is the task list of the issue body. Items in a code fence or an HTML comment are not tasks, as on
 *   GitHub. `mapTasks()` is the one reader and writer of the items, and it changes only the mark of an item, so the
 *   other bytes of the body stay.
 * - GitHub's timeline has no entry for the opening of the issue. `events()` adds it from the issue.
 * - A ref of another tracker, a key that is not `owner/name#number`, the number of a pull request, or a state id
 *   that is not in `states` rejects with `NotFoundError`, the same as an issue that does not exist. `get()` turns that error into `undefined`. GitHub's
 *   issues API also serves pull requests, so every verb reads the issue first and checks its kind before it writes.
 * - With a token, `get()` also asks GraphQL for the closing pull requests, and GraphQL reports a missing issue as a
 *   `ForgeApiError`, so the result of the REST read decides first.
 *
 * - GitHub lists the pull requests that close an issue only for a provider with a token. Without one, `get()`
 *   returns no `pullRequests`, and `forPullRequest()` rejects with the `UnsupportedOperationError` of `forges`.
 *
 * It does not read priorities, because GitHub issues have none.
 */
import { isUnsupported, NotFoundError, repoRef, threadSlug } from "forges"
import type { Actor, ForgeEvent, ForgeIterable, ForgeProvider, Thread, ThreadRef, ThreadState } from "forges"

import type { Ticket, TicketChecklistItem, TicketEvent, TicketEventKind, TicketOptions, TicketPerson, TicketProvider, TicketRef, TicketState } from "./model.ts"

const source = "github"
const name = "GitHub"
const open: TicketState = { id: "open", name: "Open", type: "unstarted" }
const completed: TicketState = { id: "completed", name: "Completed", type: "completed" }
const states = [open, completed, { id: "not_planned", name: "Not planned", type: "canceled" }, { id: "duplicate", name: "Duplicate", type: "canceled" }] satisfies TicketState[]
const eventKinds: Partial<Record<ForgeEvent["kind"], TicketEventKind>> = { assignment: "assignment", comment: "comment", label: "label" }
const fence = /^[ \t]*(`{3,}|~{3,})(.*)$/
const task = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]+)(.*)$/

/**
 * GitHub Issues as a tracker: an issue is a ticket, its close reason is its state, and the task list of its body is
 * its checklist. A pull request links to the issues that it closes.
 */
export function githubTickets(provider: ForgeProvider): Required<TicketProvider> {
  function issueRef(ref: TicketRef): ThreadRef {
    const [, repo, number] = (ref.source === source && /^([^/#\s]+\/[^/#\s]+)#(\d+)$/.exec(ref.key)) || []
    if (!repo || !number) throw new NotFoundError(`${ref.source} ${ref.key} is not a GitHub issue. A GitHub ticket has the key owner/name#number.`, 404, "")
    return { forge: provider.forge, instance: provider.instance, repo: repoRef(provider, repo), kind: "issue", number }
  }

  async function readIssue(issue: ThreadRef, options: TicketOptions | undefined): Promise<Thread> {
    const thread = await provider.threads.get(issue, options)
    if (thread.kind !== "issue") throw new NotFoundError(`${threadSlug(issue)} is a pull request, not a GitHub issue.`, 404, "")
    return thread
  }

  return {
    source,
    name,
    capabilities: { events: true, setState: true, setChecklistItem: true },
    async get(ref, options) {
      try {
        const issue = issueRef(ref)
        const pulls = isUnsupported(provider.capabilities.threads.closingPullRequests) ? [] : collect(provider.threads.closingPullRequests(issue, options))
        const [thread, pullRequests] = await Promise.allSettled([readIssue(issue, options), pulls])
        if (thread.status === "rejected") throw thread.reason
        if (pullRequests.status === "rejected") throw pullRequests.reason
        return toTicket(thread.value, pullRequests.value)
      }
      catch (error) {
        if (error instanceof NotFoundError) return undefined
        throw error
      }
    },
    async events(ref, options) {
      const issue = issueRef(ref)
      const thread = await readIssue(issue, options)
      const ticket = ticketRef(thread.ref)
      const events: TicketEvent[] = thread.createdAt
        ? [{ id: `${ticket.key}-opened`, ticket, kind: "opened", at: thread.createdAt, actor: thread.author && toPerson(thread.author), state: open, summary: "opened" }]
        : []
      for await (const event of provider.threads.events(issue, options)) {
        if (event.action !== "opened") events.push(toEvent(ticket, event))
      }
      return events.sort((a, b) => a.at.getTime() - b.at.getTime())
    },
    async forPullRequest(pull, options) {
      return (await collect(provider.threads.closingIssues(pull, options))).map(thread => ticketRef(thread.ref))
    },
    async setState(ref, state, options) {
      if (!states.some(candidate => candidate.id === state)) throw new NotFoundError(`A GitHub issue has no state ${state}. Use one of ${states.map(candidate => candidate.id).join(", ")}.`, 404, "")
      const issue = issueRef(ref)
      await readIssue(issue, options)
      if (state === open.id) await provider.threads.reopen(issue, options)
      else await provider.threads.close(issue, { ...options, reasonRaw: state })
    },
    async setChecklistItem(ref, item, done, options) {
      const issue = issueRef(ref)
      const current = (await readIssue(issue, options)).body ?? ""
      const body = mapTasks(current, task => task.id === item ? done : task.done)
      if (body !== current) await provider.threads.update(issue, { body }, options)
    },
  }
}

function toTicket(thread: Thread, pulls: Thread[]): Ticket {
  const checklist: TicketChecklistItem[] = []
  mapTasks(thread.body ?? "", (task) => {
    checklist.push(task)
    return task.done
  })
  return {
    ref: ticketRef(thread.ref),
    sourceName: name,
    url: thread.url,
    title: thread.title,
    description: thread.body,
    state: stateOf(thread.state, thread.stateReason),
    states,
    assignees: thread.assignees.map(toPerson),
    labels: thread.labels,
    checklist,
    pullRequests: pulls.map(pull => ({ ref: pull.ref, title: pull.title, state: pull.state, url: pull.url })),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  }
}

function toEvent(ticket: TicketRef, event: ForgeEvent): TicketEvent {
  const change = event.detail?.type === "state_change" ? event.detail : undefined
  return {
    id: event.id,
    ticket,
    kind: change ? "state" : eventKinds[event.kind] ?? "other",
    at: event.occurredAt,
    actor: event.actor && toPerson(event.actor),
    state: change && stateOf(change.state, change.reason),
    summary: event.summary,
  }
}

function stateOf(state: ThreadState | undefined, reason: string | undefined): TicketState {
  return state === "open" ? open : states.find(candidate => candidate.id === reason) ?? completed
}

function ticketRef(thread: ThreadRef): TicketRef {
  return { source, key: threadSlug(thread) }
}

function toPerson(actor: Actor): TicketPerson {
  return { id: actor.id, login: actor.login, name: actor.name, avatarUrl: actor.avatarUrl, url: actor.url }
}

export function mapTasks(body: string, each: (task: TicketChecklistItem) => boolean): string {
  let fenced: string | undefined
  let comment = false
  let index = 0
  return body.replace(/^.*$/gm, (line) => {
    if (comment) {
      comment = !line.includes("-->")
      return line
    }
    const marker = fence.exec(line)
    if (fenced) {
      if (marker?.[1]![0] === fenced[0] && marker[1]!.length >= fenced.length && !marker[2]!.trim()) fenced = undefined
      return line
    }
    if (marker) {
      fenced = marker[1]
      return line
    }
    const start = /^[ \t]*<!--/.exec(line)
    if (start) {
      comment = !line.includes("-->", start[0].length)
      return line
    }
    const [, prefix, mark, suffix, text] = task.exec(line) ?? []
    if (prefix === undefined || text === undefined) return line
    const was = mark !== " "
    const done = each({ id: String(index++), text, done: was })
    return done === was ? line : `${prefix}${done ? "x" : " "}${suffix}${text}`
  })
}

async function collect<T>(listing: ForgeIterable<T>): Promise<T[]> {
  const items: T[] = []
  for await (const item of listing) items.push(item)
  return items
}
