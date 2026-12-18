import type { RelativeTimeProps } from "../relative-time/index.ts";

export interface PullRequestViewPerson {
  login: string;
  name?: string;
  avatarUrl?: string;
  url?: string;
}

export interface PullRequestViewLabel {
  name: string;
  colour?: string;
  description?: string;
}

export type PullRequestViewState = "open" | "closed" | "merged" | "unknown";
export type PullRequestViewReviewState = "approved" | "changes_requested" | "commented" | "pending" | "dismissed" | "unknown";
export type PullRequestViewCheckState = "pending" | "success" | "failure" | "neutral" | "unknown";
export type PullRequestViewMergeState = "clean" | "conflicts" | "blocked" | "behind";
export type PullRequestViewReviewEvent = "approve" | "request_changes" | "comment";

export interface PullRequestViewReviewer {
  actor: PullRequestViewPerson;
  state: PullRequestViewReviewState;
  isTeam?: boolean;
}

export interface PullRequestViewChecksSummary {
  state: "pending" | "success" | "failure" | "unknown";
  total?: number;
  failed?: number;
  url?: string;
}

export interface PullRequestViewCheck {
  name: string;
  state: PullRequestViewCheckState;
  url?: string;
}

export interface PullRequestViewThread {
  ref: { number: string; displayNumber?: string; repo?: { owner: string; name: string } };
  title: string;
  state: PullRequestViewState;
  isDraft?: boolean;
  author?: PullRequestViewPerson;
  reviewers?: readonly PullRequestViewReviewer[];
  labels?: readonly PullRequestViewLabel[];
  url?: string;
  updatedAt?: RelativeTimeProps["at"];
  branches?: { head: { ref: string }; base: { ref: string } };
  checks?: PullRequestViewChecksSummary;
  stats?: { additions?: number; deletions?: number; changedFileCount?: number };
}

export interface PullRequestViewProps {
  pull?: PullRequestViewThread;
  checks?: readonly PullRequestViewCheck[];
  mergeState?: PullRequestViewMergeState;
  maxChecks?: number;
  loading?: boolean;
  canReview?: boolean;
  busy?: boolean;
  pending?: number;
  summary?: string;
  defaultSummary?: string;
  reviewLabel?: string;
  summaryLabel?: string;
  summaryPlaceholder?: string;
  approveLabel?: string;
  requestChangesLabel?: string;
  commentLabel?: string;
}

export interface PullRequestViewEmits {
  "update:summary": [summary: string];
  submit: [review: { event: PullRequestViewReviewEvent; body: string }];
  open: [request: { target: "diff" }];
}

export interface PullRequestViewSlots {
  "review-note"?: () => unknown;
  before?: () => unknown;
  description?: () => unknown;
  default?: () => unknown;
}
