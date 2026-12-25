import type { TicketViewChecklistItem, TicketViewPullRequest, TicketViewState, TicketViewTicket } from "../../../registry/ticket-view/types.ts";

const repo = { owner: "acme", name: "calendar" };

export const states: TicketViewState[] = [
  { id: "backlog", name: "Backlog", type: "backlog" },
  { id: "todo", name: "Todo", type: "unstarted" },
  { id: "doing", name: "In progress", type: "started" },
  { id: "done", name: "Done", type: "completed" },
  { id: "canceled", name: "Canceled", type: "canceled" },
];

const pullRequests: TicketViewPullRequest[] = [
  { ref: { number: "128", displayNumber: "128", repo }, title: "Fix the month range", state: "open", url: "https://example.com/pull/128" },
  { ref: { number: "129", repo }, title: "Rework the week view", state: "merged" },
  { title: "Closed without a name", state: "closed", url: "https://example.com/pull/130" },
  { ref: { number: "131", repo }, title: "State we do not know", state: "unknown" },
];

export const full: TicketViewTicket = {
  ref: { source: "linear", key: "CAL-42" },
  sourceName: "Linear",
  url: "https://example.com/CAL-42",
  title: "The month view ends a day early",
  state: states[2]!,
  states,
  assignees: [{ id: "1", login: "mira", name: "Mira Chen", avatarUrl: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }, { id: "2", login: "leo" }],
  priority: { level: "high", name: "High" },
  labels: [{ name: "bug", colour: "d73a4a", description: "Something is broken" }, { name: "calendar" }],
  checklist: [
    { id: "a", text: "Reproduce it", done: true },
    { id: "b", text: "Write a test", done: false },
    { id: "c", text: "Ship the fix", done: false },
  ],
  pullRequests,
};

export const single: TicketViewTicket = {
  ref: { source: "github", key: "acme/calendar#7" },
  sourceName: "GitHub",
  title: "One of each",
  state: states[1]!,
  assignees: [{ id: "3", login: "kai" }],
  labels: [],
  checklist: [],
  pullRequests: [pullRequests[0]!],
};

export const bare: TicketViewTicket = {
  ref: { source: "linear", key: "CAL-1" },
  sourceName: "Linear",
  title: "Nothing else on it",
  state: states[3]!,
  assignees: [],
  labels: [],
  checklist: [],
  pullRequests: [],
};

export const hostile: TicketViewTicket = JSON.parse(`{
  "ref": { "source": "x", "key": "CAL-9" },
  "sourceName": "Linear",
  "title": "Odd names",
  "state": { "id": "s", "name": "Odd", "type": "constructor" },
  "assignees": [],
  "labels": [],
  "checklist": [],
  "pullRequests": [
    { "title": "Constructor", "state": "constructor", "url": "https://example.com/pull/1" },
    { "title": "Proto", "state": "toString" },
    { "title": "Own", "state": "hasOwnProperty" }
  ]
}`);

export const flip = (ticket: TicketViewTicket, item: TicketViewChecklistItem, done: boolean): TicketViewTicket => ({
  ...ticket,
  checklist: ticket.checklist.map(entry => (entry.id === item.id ? { ...entry, done } : entry)),
});

export const move = (ticket: TicketViewTicket, state: TicketViewState): TicketViewTicket => ({ ...ticket, state });
