import type { PullRequestViewCheck, PullRequestViewMergeState, PullRequestViewThread } from "../../../registry/pull-request-view/types.ts";
import { repo } from "../../../registry/example-pull-request-view/data.ts";
export { checks, full } from "../../../registry/example-pull-request-view/data.ts";

export const skippedChecks: PullRequestViewCheck[] = [{ name: "docs", state: "neutral" }];
export const mixedChecks: PullRequestViewCheck[] = [...skippedChecks, { name: "lint", state: "success" }];
export const unknownChecks: PullRequestViewCheck[] = [{ name: "lint", state: "unknown" }];

export const draft: PullRequestViewThread = { ref: { number: "129", repo }, title: "Draft: rework the week view", state: "open", isDraft: true };

export const merged: PullRequestViewThread = {
  ref: { number: "130", displayNumber: "130", repo },
  title: "Ship the year view",
  state: "merged",
  author: { login: "leo" },
  checks: { state: "success", total: 12 },
  stats: { changedFileCount: 0, additions: 0 },
  reviewers: [
    { actor: { login: "a1" }, state: "approved" },
    { actor: { login: "a2" }, state: "changes_requested" },
    { actor: { login: "a3" }, state: "commented" },
    { actor: { login: "a4" }, state: "pending" },
    { actor: { login: "a5" }, state: "dismissed" },
    { actor: { login: "a6", name: "Quiet Reviewer" }, state: "unknown" },
  ],
  labels: [{ name: "release", colour: "0e8a16" }],
};

export const closed: PullRequestViewThread = { ref: { number: "131" }, title: "Drop the old picker", state: "closed", checks: { state: "failure" }, stats: { changedFileCount: 7, deletions: 40 } };

export const both: PullRequestViewThread = { ref: { number: "132", repo }, title: "Summary and list together", state: "open", checks: { state: "pending", total: 5 } };

export const unknown: PullRequestViewThread = { ref: { number: "133" }, title: "Waiting for the host", state: "unknown", checks: { state: "unknown" } };

export const hostile: PullRequestViewThread = JSON.parse(`{
  "ref": { "number": "134" },
  "title": "Names from data",
  "state": "constructor",
  "checks": { "state": "hasOwnProperty" },
  "reviewers": [{ "actor": { "login": "who" }, "state": "toString" }]
}`);
export const hostileChecks: PullRequestViewCheck[] = JSON.parse(`[{ "name": "odd", "state": "constructor" }]`);
export const hostileMerge: PullRequestViewMergeState = JSON.parse(`"valueOf"`);
