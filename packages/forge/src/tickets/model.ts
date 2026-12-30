/*
 * The ticket that a pull request implements, in the words that every tracker shares.
 *
 * A tracker adapter returns a `TicketProvider`. People and labels have the shape of `forges`, so a forge issue
 * needs no conversion. This module has types only: no adapter and no request.
 */
import type { Actor, Label, ThreadRef, ThreadState } from "forges"

/** One ticket of one tracker. `key` is what a person reads: `acme/app#12` on GitHub, `NOR-142` on Linear. */
export interface TicketRef {
  /** The tracker, as `TicketProvider.source` names it. */
  source: string
  key: string
}

/** Where a state sits in the work, whatever the tracker calls it. */
export type TicketStateType = "backlog" | "unstarted" | "started" | "completed" | "canceled"

export interface TicketState {
  /** The tracker's own id of the state. Pass it to `setState()`. */
  id: string
  name: string
  type: TicketStateType
}

export type TicketPerson = Pick<Actor, "id" | "login" | "name" | "avatarUrl" | "url">

export interface TicketPriority {
  level: "urgent" | "high" | "medium" | "low"
  /** The tracker's own name of the priority. */
  name: string
}

export interface TicketChecklistItem {
  /** Pass it to `setChecklistItem()`. It is stable only until the checklist changes. */
  id: string
  text: string
  done: boolean
}

/** A pull request that the tracker links to the ticket. `ref` is absent when the tracker knows only its URL. */
export interface TicketPullRequest {
  ref?: ThreadRef
  title: string
  state: ThreadState
  url?: string
}

export interface Ticket {
  ref: TicketRef
  /** The tracker's name for people, such as `GitHub` or `Linear`. */
  sourceName: string
  url?: string
  title: string
  /** Markdown. */
  description?: string
  state: TicketState
  /** Every state the ticket can be in, in the tracker's order. */
  states: TicketState[]
  assignees: TicketPerson[]
  /** Absent when the tracker has no priorities, or the ticket has none. */
  priority?: TicketPriority
  labels: Label[]
  checklist: TicketChecklistItem[]
  pullRequests: TicketPullRequest[]
  createdAt?: Date
  updatedAt?: Date
}

export type TicketEventKind = "opened" | "state" | "assignment" | "label" | "comment" | "other"

export interface TicketEvent {
  id: string
  ticket: TicketRef
  kind: TicketEventKind
  at: Date
  actor?: TicketPerson
  /** The state the ticket moved to, for `opened` and `state`. */
  state?: TicketState
  /** One line that says what happened, without the actor. */
  summary: string
}

/** What a tracker can do, so that a UI shows only the controls that work. */
export interface TicketCapabilities {
  /** `false` when the tracker keeps no history. `events()` then returns an empty list. */
  events: boolean
  setState: boolean
  setChecklistItem: boolean
}

export interface TicketOptions {
  signal?: AbortSignal
}

/** One tracker. A method that `capabilities` marks `false` is absent. */
export interface TicketProvider {
  /** The id of the tracker, such as `github`. Every `TicketRef` of the tracker has it as `source`. */
  source: string
  /** The tracker's name for people. */
  name: string
  capabilities: TicketCapabilities
  /** The ticket, or `undefined` when the tracker has no such ticket or the credentials cannot see it. */
  get: (ref: TicketRef, options?: TicketOptions) => Promise<Ticket | undefined>
  /** What happened to the ticket, oldest first. */
  events: (ref: TicketRef, options?: TicketOptions) => Promise<TicketEvent[]>
  /** The tickets that a pull request implements. */
  forPullRequest: (pull: ThreadRef, options?: TicketOptions) => Promise<TicketRef[]>
  /** Move the ticket to one of its `states`, by id. */
  setState?: (ref: TicketRef, state: string, options?: TicketOptions) => Promise<void>
  setChecklistItem?: (ref: TicketRef, item: string, done: boolean, options?: TicketOptions) => Promise<void>
}
