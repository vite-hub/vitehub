export interface TicketViewPerson {
  id: string;
  login: string;
  name?: string;
  avatarUrl?: string;
  url?: string;
}

export interface TicketViewLabel {
  name: string;
  colour?: string;
  description?: string;
}

export interface TicketViewState {
  id: string;
  name: string;
  type: "backlog" | "unstarted" | "started" | "completed" | "canceled";
}

export interface TicketViewPriority {
  level: "urgent" | "high" | "medium" | "low";
  name: string;
}

export interface TicketViewChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TicketViewPullRequest {
  ref?: { number?: string; displayNumber?: string; repo: { owner: string; name: string } };
  title: string;
  state: "open" | "closed" | "merged" | "unknown";
  url?: string;
}

export interface TicketViewTicket {
  ref: { source: string; key: string };
  sourceName: string;
  url?: string;
  title: string;
  state: TicketViewState;
  states?: readonly TicketViewState[];
  assignees: readonly TicketViewPerson[];
  priority?: TicketViewPriority;
  labels: readonly TicketViewLabel[];
  checklist: readonly TicketViewChecklistItem[];
  pullRequests: readonly TicketViewPullRequest[];
}

export interface TicketViewProps {
  ticket?: TicketViewTicket;
  loading?: boolean;
  canSetState?: boolean;
  canCheck?: boolean;
  busy?: boolean;
  stateLabel?: string;
}

export interface TicketViewEmits {
  move: [change: { state: TicketViewState }];
  check: [change: { item: TicketViewChecklistItem; done: boolean }];
  open: [request: { pullRequest: TicketViewPullRequest; event: MouseEvent }];
}

export interface TicketViewSlots {
  before?: () => unknown;
  description?: () => unknown;
  default?: () => unknown;
}
