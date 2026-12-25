import type { BadgeTone } from "../badge/types.ts";
import type { PullRequestViewCheck, PullRequestViewCheckState, PullRequestViewChecksSummary, PullRequestViewMergeState, PullRequestViewReviewer, PullRequestViewReviewState, PullRequestViewThread } from "./types.ts";

export type PullRequestViewStateKey = "draft" | "open" | "merged" | "closed";

const stateLabels: Record<PullRequestViewStateKey, { label: string; tone: BadgeTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  open: { label: "Open", tone: "success" },
  merged: { label: "Merged", tone: "info" },
  closed: { label: "Closed", tone: "error" },
};
const checkLabels: Record<PullRequestViewCheckState, string> = {
  success: "Passed",
  failure: "Failed",
  pending: "Running",
  neutral: "Skipped",
  unknown: "Unknown",
};
const reviewLabels: Record<PullRequestViewReviewState, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  commented: "Commented",
  pending: "Waiting",
  dismissed: "Dismissed",
  unknown: "",
};
const mergeLabels: Record<PullRequestViewMergeState, string> = {
  clean: "Ready to merge",
  conflicts: "Has conflicts",
  blocked: "Merging is blocked",
  behind: "Behind the base branch",
};

const has = <Map extends object>(map: Map, key: string): key is Extract<keyof Map, string> => Object.hasOwn(map, key);

export function pullState(pull: PullRequestViewThread | undefined): { key: PullRequestViewStateKey; label: string; tone: BadgeTone } | undefined {
  if (!pull) return undefined;
  const key = pull.isDraft && pull.state === "open" ? "draft" : pull.state;
  return has(stateLabels, key) ? { key, ...stateLabels[key] } : undefined;
}

export function checkState(state: string): { key: PullRequestViewCheckState; label: string } {
  return has(checkLabels, state) ? { key: state, label: checkLabels[state] } : { key: "unknown", label: checkLabels.unknown };
}

export const reviewerKey = (reviewer: PullRequestViewReviewer) => `${reviewer.isTeam ? "team" : "user"}:${reviewer.actor.login}`;
export const reviewLabel = (state: string) => (has(reviewLabels, state) ? reviewLabels[state] : "");
export const mergeLabel = (state: string) => (has(mergeLabels, state) ? mergeLabels[state] : undefined);

export const pullRepo = (pull: PullRequestViewThread) => pull.ref.repo && `${pull.ref.repo.owner}/${pull.ref.repo.name}`;
export const pullNumber = (pull: PullRequestViewThread) => pull.ref.displayNumber ?? pull.ref.number;

const count = (total: number) => `${total} ${total === 1 ? "check" : "checks"}`;

export function checksSummary(pull: PullRequestViewThread | undefined, checks: readonly PullRequestViewCheck[] | undefined): (Omit<PullRequestViewChecksSummary, "state"> & { state: PullRequestViewCheckState; label: string }) | undefined {
  const list = checks ?? [];
  const failed = list.filter(check => check.state === "failure").length;
  const fromList: PullRequestViewChecksSummary | undefined = list.length
    ? { state: failed ? "failure" : list.some(check => check.state === "pending") ? "pending" : list.some(check => checkState(check.state).key === "unknown") ? "unknown" : "success", total: list.length, failed }
    : undefined;
  const summary = pull?.checks ?? fromList;
  if (!summary) return undefined;
  const state = summary.state === "failure" || summary.state === "pending" || summary.state === "success" ? summary.state : "unknown";
  if (!pull?.checks && state === "success") {
    const skipped = list.filter(check => check.state === "neutral").length;
    const passed = list.length - skipped;
    if (!passed) return { ...summary, state: "neutral", label: `${count(skipped)} skipped` };
    if (skipped) return { ...summary, state, label: `${count(passed)} passed, ${count(skipped)} skipped` };
  }
  const label = {
    failure: summary.failed && summary.total ? `${summary.failed} of ${count(summary.total)} failed` : "Checks failed",
    pending: "Checks are running",
    success: summary.total ? `${count(summary.total)} passed` : "Checks passed",
    unknown: "Checks have no state yet",
  }[state];
  return { ...summary, state, label };
}
