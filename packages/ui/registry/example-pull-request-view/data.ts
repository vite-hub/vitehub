import type { PullRequestViewCheck, PullRequestViewThread } from "../pull-request-view/types.ts";

const mira = { login: "mira", name: "Mira Chen" };
export const repo = { owner: "acme", name: "calendar" };

export const checks: PullRequestViewCheck[] = [
  { name: "lint", state: "failure", url: "https://example.com/checks/1" },
  { name: "build", state: "pending" },
  { name: "e2e", state: "neutral" },
  { name: "docs", state: "unknown" },
  ...[1, 2, 3, 4].map((index): PullRequestViewCheck => ({ name: `test ${index}`, state: "success" })),
];

export const full: PullRequestViewThread = {
  ref: { number: "128", displayNumber: "128", repo },
  title: "Fix the month range so it ends on the last day",
  state: "open",
  author: mira,
  url: "https://example.com/acme/calendar/pull/128",
  updatedAt: "2026-12-18T09:00:00Z",
  branches: { head: { ref: "fix/month-range" }, base: { ref: "main" } },
  labels: [{ name: "bug", colour: "d73a4a", description: "Something is broken" }, { name: "calendar" }],
  reviewers: [{ actor: { ...mira, login: "platform" }, state: "approved" }, { actor: { login: "platform" }, state: "pending", isTeam: true }],
  checks: { state: "failure", total: 8, failed: 1 },
  stats: { additions: 12, deletions: 3, changedFileCount: 1 },
};
