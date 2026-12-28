import type { TicketViewTicket } from "../../../registry/ticket-view/types.ts";
import { pullRequests, states } from "../../../registry/example-ticket-view/data.ts";
export { flip, full, move } from "../../../registry/example-ticket-view/data.ts";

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
