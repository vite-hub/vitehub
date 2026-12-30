import type { ActivityTimelineEvent } from "../activity-timeline/types.ts";

const mira = { login: "mira", name: "Mira Chen" };
export const ticket: ActivityTimelineEvent[] = [
  { id: "t1", source: "ticket", kind: "opened", at: "2025-12-16T08:00:00Z", actor: mira, summary: "opened NOR-142" },
  { id: "t2", source: "ticket", kind: "state", at: Date.UTC(2025, 11, 17, 9), summary: "NOR-142 moved to In review" },
];
export const pull: ActivityTimelineEvent[] = [
  { id: "p1", source: "pull_request", kind: "opened", at: new Date("2025-12-17T23:30:00Z"), actor: { login: "leo", name: "Leo Park" }, summary: "opened pull request #128" },
  { id: "p2", source: "pull_request", at: "2025-12-18T10:00:00Z", actor: { login: "ana" }, summary: "approved" },
];
