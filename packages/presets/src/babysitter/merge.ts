import { createHash } from "node:crypto";
import * as v from "valibot";
import type { MergeBlockedError } from "@vite-hub/forge";
import type { GitHubCheckEvidence, GitHubRequiredCheckPolicy, GitHubRequiredCheckState } from "../github/index.ts";
import type { GitHubEvidence, GitHubReviewThread } from "./inbox/types.ts";
import type { Snapshot } from "./inbox/store.ts";
import type { ReadGraphql } from "./inbox/snapshot-sync.ts";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import { newestCheckRun } from "./inbox/ci-evidence.ts";
import { isBabysitterCheckRun } from "./check-run.ts";
import { hasGitHubLogin } from "./pull-request-filter.ts";
import { evaluateGitHubRequiredChecks, reviewerLabeledSevere } from "../github/index.ts";
import { approvalRequirement, hasWriteAccess, maintainerApproval } from "./approval.ts";

export type BabysitterMergeMethod = "squash" | "merge" | "rebase";

export interface BabysitterMergeReadinessInput {
  repository: string;
  number: number;
  /** The head SHA that the merge will require. */
  head: string;
  snapshot: Snapshot;
  requiredChecks: GitHubRequiredCheckState;
  /**
   * Lowercase logins of the reviewers whose write permission the host verified. The built-in gate
   * counts only their approvals; without it, each review's author association stands in.
   */
  writers?: ReadonlySet<string>;
}

/** Return `true` to allow the merge, or a reason that sends the PR to a normal pass. */
export type BabysitterMergeReady = (input: BabysitterMergeReadinessInput) => true | string | Promise<true | string>;

/**
 * - `false`: never merge.
 * - `"auto"`: the worker may request GitHub native auto-merge.
 * - `"direct"`: the host merges a ready PR before any model pass, with the `"approved-if-outside"` gate.
 * - `{ strategy: "direct", ready }`: a direct merge with another gate. `ready` is a
 *   {@link BabysitterMergeReady} callback or `"approved-if-outside"`, the default: a PR whose author
 *   is not an owner, member or collaborator of the repository merges only after a reviewer with write
 *   access approves its current head, and while no such reviewer's latest review requests changes.
 *   The approval carries over to the heads the host builds on the approved commit; a push by anyone
 *   else needs a new one. `ready: () => true` merges every ready PR.
 *   `trustedAuthors` lets more authors through the default gate, such as dependency bots.
 */
export type BabysitterMerge =
  | false
  | "auto"
  | "direct"
  | {
    strategy: "direct";
    method?: BabysitterMergeMethod;
    ready?: BabysitterMergeReady | "approved-if-outside";
    /**
     * Logins whose PRs the `"approved-if-outside"` gate merges without an approval, like an author with
     * write access, such as `renovate[bot]`. Write a bot with its `[bot]` suffix: an entry with it matches
     * only a bot account, and one without it matches only a user. Not allowed with a `ready` callback.
     */
    trustedAuthors?: readonly string[];
    /**
     * Required checks, by repository (`owner/name`), that the host may merge past when they fail only
     * because the same check fails the same way on the base branch tip. The merge bypasses branch
     * rules, so the GitHub App must be allowed to bypass them, and every other rule must be satisfied.
     */
    bypassInheritedChecks?: Record<string, readonly string[]>;
    /**
     * Checks, by repository (`owner/name`), that let a stack child land in its parent when its head has
     * not run the default branch's required checks, such as `{ "acme/app": ["stacked / ci"] }` for a
     * workflow that runs a shorter suite on pull requests into another pull request's branch.
     */
    foldChecks?: Record<string, readonly string[]>;
    /**
     * Logins whose reviewed drafts the host marks ready for review. Only drafts whose head
     * branch is in the repository itself qualify, so a fork's draft stays a draft.
     */
    markDraftsReady?: readonly string[];
    /**
     * A branch, by repository (`owner/name`), that receives a fork PR's head when a required check never
     * reported on it, such as `{ "acme/app": "preview/pr-{number}" }`. Checks that run only on pushes to
     * the repository itself, like pkg.pr.new, then report on the head. `{number}` is the PR number. The
     * host pushes only a head that a reviewer with write access approved and whose `.github` folder is the
     * base branch's, because a push runs the pushed commit's workflows with the repository's permissions.
     */
    forkHeadBranches?: Record<string, string>;
    /**
     * Merge a ready pull request into its parent's branch when its base is the head branch of another
     * open pull request in the same repository, so the stack lands with the parent. Default `true`.
     */
    foldStacks?: boolean;
    /**
     * Merge only a pull request whose title is a conventional commit, such as `fix(ui): keep the row`.
     * A pull request with another title gets a pass that renames it. A squash merge also uses the
     * title as the commit title, so a pull request with one commit lands its title, not its commit
     * message. Default `false`.
     */
    conventionalTitles?: boolean;
  };

export type ResolvedBabysitterMerge =
  | { mode: "off" }
  | { mode: "auto" }
  | {
    mode: "direct";
    method: BabysitterMergeMethod;
    ready?: BabysitterMergeReady;
    markDraftsReady?: ReadonlySet<string>;
    foldStacks: boolean;
    /** Lowercase check names by lowercase repository. */
    bypassInheritedChecks?: ReadonlyMap<string, ReadonlySet<string>>;
    /** Check names by lowercase repository. */
    foldChecks?: ReadonlyMap<string, readonly string[]>;
    /** Branch templates by lowercase repository. */
    forkHeadBranches?: ReadonlyMap<string, string>;
    conventionalTitles?: true;
  };

const conventionalTitle = /^(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(?:\([^()\s][^()]*\))?!?: (?!\p{Lu})\S/u;

/** Whether a PR title is a conventional commit: `type(scope): summary`, lowercase after the colon, `!` for a breaking change. */
export function isConventionalTitle(title: unknown): boolean {
  return hasRuntimeType(title, "string") && conventionalTitle.test(title);
}

export type MergeDecision = { ready: true; head: string } | { ready: false; reason: string };

const failing = new Set(["failure", "error", "timed_out", "cancelled", "action_required", "startup_failure", "stale"]);
const no = (reason: string): MergeDecision => ({ ready: false, reason });
const pending = new Set(["queued", "in_progress", "pending", "waiting", "requested", "rerequested", "created"]);

export interface BabysitterMergeEvidence {
  /** Verified host identities. Their comments and reviews are never external feedback. */
  workerAuthors?: ReadonlySet<string>;
  /** Configured logins, such as deployment preview bots, whose items never need an assessment. */
  ignoreFeedbackAuthors?: ReadonlySet<string>;
  /** Body prefixes of feedback that reports no findings. */
  noFindingsReviews?: readonly string[];
  /** Fingerprints of feedback that an earlier pass assessed or answered with a repair push. */
  assessedFeedback?: ReadonlySet<string>;
  /** Configured review integrations that block only while their current-head review is active. */
  pendingReviewChecks?: ReadonlySet<string>;
  /** Host-recorded evidence from an explicit assessment of this exact head and feedback. */
  reviewedEvidenceKey?: string;
  /**
   * The PR spent its review push budget. Bot feedback, bot-only review threads and running or failed
   * `pendingReviewChecks` no longer need an assessment, so required checks alone can merge it.
   */
  automatedReviewSettled?: boolean;
  /**
   * The PR spent twice its review push budget. Until then, bot findings that their reviewer labeled P0
   * or P1 still need an assessment after `automatedReviewSettled`.
   */
  severeReviewSettled?: boolean;
  /**
   * Review threads a worker declined while their reviewer labeled them P0 or P1. While one is
   * unresolved, the PR waits for a person.
   */
  heldThreads?: ReadonlySet<string>;
  /** Current-head checks that fail the same way on the base tip. They are the base's failures, not this PR's. */
  inheritedCheckIds?: ReadonlySet<number>;
  /** Unresolved review threads with only bot comments do not block once their comments are assessed. */
  ignoreAssessedBotThreads?: boolean;
  /** The PR title must be a conventional commit. */
  conventionalTitles?: boolean;
}

type FeedbackPolicy = Pick<BabysitterMergeEvidence, "workerAuthors" | "ignoreFeedbackAuthors" | "noFindingsReviews" | "automatedReviewSettled" | "severeReviewSettled">;

function feedbackAuthor(value: GitHubEvidence): string {
  return String(value.user?.login ?? value.author?.login ?? "").toLowerCase();
}

/** Feedback from a GitHub App or another bot account. GraphQL names an App by its login and a `Bot` typename. */
export function isAutomatedFeedback(value: GitHubEvidence): boolean {
  const user = value.user ?? value.author;
  return String(user?.type ?? user?.__typename ?? "").toLowerCase() === "bot" || feedbackAuthor(value).endsWith("[bot]");
}
const botAuthor = isAutomatedFeedback;

/** A review thread with a comment from a person. Comments from the worker and from bots do not count. */
export function hasHumanComment(thread: GitHubReviewThread, workerAuthors: ReadonlySet<string> = new Set()): boolean {
  const comments = Array.isArray(thread.comments) ? thread.comments : thread.comments?.nodes ?? [];
  return comments.some(comment => !comment.deleted && !isAutomatedFeedback(comment) && !hasGitHubLogin(workerAuthors, feedbackAuthor(comment)));
}

function ignoredFeedback(value: GitHubEvidence, policy: FeedbackPolicy): boolean {
  if (value.deleted) return true;
  if (policy.automatedReviewSettled && botAuthor(value) && (policy.severeReviewSettled || !reviewerLabeledSevere(value.body))) return true;
  if (String(value.state).toUpperCase() === "CHANGES_REQUESTED") return false;
  const author = feedbackAuthor(value);
  if (hasGitHubLogin(policy.workerAuthors, author) || hasGitHubLogin(policy.ignoreFeedbackAuthors, author)) return true;
  const body = String(value.body ?? "").trim();
  return !body || (policy.noFindingsReviews ?? []).some(prefix => body.startsWith(prefix));
}

type FeedbackItem = { id: string; body: unknown; state: unknown; user: unknown; commit: unknown; path: unknown; line: unknown };

function feedback(values: Record<string, GitHubEvidence>, policy: FeedbackPolicy, botBodies = true): FeedbackItem[] {
  return Object.entries(values).filter(([, value]) => !ignoredFeedback(value, policy))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, value]) => ({ id, body: botBodies || !botAuthor(value) ? value.body : undefined, state: value.state,
      user: value.user ?? value.author, commit: value.commit_id ?? value.commit?.oid, path: value.path, line: value.line }));
}

function mergeTarget(snapshot: Snapshot) {
  const base = snapshot.pr?.base;
  if (!base) return base;
  const repository = (base.repo?.full_name ?? snapshot.repository).toLowerCase();
  return { ref: base.ref, repository };
}

/** Assessment is bound to full feedback bodies and failed check evidence, never prose heuristics. */
export function mergeReviewEvidenceKey(snapshot: Snapshot, policy: FeedbackPolicy = {}): string {
  const head = snapshot.pr?.head?.sha;
  const failures = [...Object.values(snapshot.checks), ...Object.values(snapshot.statuses)]
    .filter(value => !value.deleted && (value.head_sha ?? value.sha) === head && !isBabysitterCheckRun(value)
      && failing.has(String(value.conclusion ?? value.state).toLowerCase()))
    .map(value => ({ id: value.id ?? value.context, name: value.name ?? value.context,
      state: value.conclusion ?? value.state, app: value.app, description: value.description, output: value.output }))
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));
  const threads = snapshot.threads.map(thread => ({ id: thread.node_id ?? thread.id, path: thread.path, isResolved: thread.isResolved,
    comments: (Array.isArray(thread.comments) ? thread.comments : thread.comments?.nodes ?? [])
      .filter(comment => !comment.deleted).map(comment => ({ id: comment.node_id ?? comment.id,
        body: comment.body, user: comment.user ?? comment.author, commit: comment.commit_id ?? comment.commit?.oid })) }))
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));
  return createHash("sha256").update(JSON.stringify({ head, headRef: snapshot.pr?.head?.ref, headRepository: snapshot.pr?.head?.repo?.full_name,
    draft: snapshot.pr?.draft, title: snapshot.pr?.title, body: snapshot.pr?.body,
    base: mergeTarget(snapshot),
    comments: feedback(snapshot.comments, policy, false), reviews: feedback(snapshot.reviews, policy),
    reviewComments: feedback(snapshot.reviewComments, policy), threads, failures })).digest("hex");
}

/** Whether a stored evidence key covers this snapshot. */
export function matchesMergeReviewEvidence(key: unknown, snapshot: Snapshot, policy: FeedbackPolicy = {}): boolean {
  return hasRuntimeType(key, "string") && key === mergeReviewEvidenceKey(snapshot, policy);
}

/**
 * Identities of the feedback items that need an assessment. An explicit assessment covers
 * the items it saw on the same merge target. A new base repository or ref needs reassessment,
 * while a later head or base commit on the same target only needs a pass for feedback that arrived since.
 */
export function feedbackFingerprints(snapshot: Snapshot, policy: FeedbackPolicy = {}): string[] {
  const kinds: Array<[string, FeedbackItem[]]> = [["comment", feedback(snapshot.comments, policy, false)],
    ["review", feedback(snapshot.reviews, policy)], ["review-comment", feedback(snapshot.reviewComments, policy)]];
  const target = mergeTarget(snapshot);
  return kinds.flatMap(([kind, values]) => values.map(value =>
    createHash("sha256").update(JSON.stringify([target, kind, value.id, value.body, value.state])).digest("hex").slice(0, 32)));
}

/**
 * The `"approved-if-outside"` merge gate. Each write-access reviewer's latest APPROVED or
 * CHANGES_REQUESTED review counts; comments, pending and dismissed reviews leave it standing. An
 * approval carries over to heads the host built on the approved commit, so its own repairs need no
 * new approval. A push by anyone else does.
 */
export function approvedIfOutside(input: BabysitterMergeReadinessInput): true | string {
  return approvedIfOutsideGate(input, new Set());
}

function accountLogin(user: GitHubEvidence["user"]): string {
  const login = String(user?.login ?? "").trim().toLowerCase();
  if (!login) return "";
  const bot = login.endsWith("[bot]") || String(user?.type ?? user?.__typename ?? "").toLowerCase() === "bot";
  return bot && !login.endsWith("[bot]") ? `${login}[bot]` : login;
}

function approvedIfOutsideGate({ head, snapshot, writers }: BabysitterMergeReadinessInput, trustedAuthors: ReadonlySet<string>): true | string {
  const pr = snapshot.pr;
  const author = accountLogin(pr?.user ?? pr?.author);
  if (hasWriteAccess(pr?.author_association ?? pr?.authorAssociation)) return true;
  if (trustedAuthors.has(author)) return true;
  const approval = maintainerApproval(snapshot, head, writers);
  if (approval.changesRequested.length) return `${approvalRequirement(head)}: ${approval.changesRequested.join(", ")} requested changes`;
  return approval.approved || approvalRequirement(head);
}

export function resolveBabysitterMerge(merge: unknown): ResolvedBabysitterMerge {
  if (merge === false) return { mode: "off" };
  if (merge === "auto") return { mode: "auto" };
  if (merge === "direct") return { mode: "direct", method: "squash", ready: approvedIfOutside, foldStacks: true };
  if (isRuntimeRecord(merge) && merge.strategy === "direct") {
    const method = merge.method ?? "squash";
    if (method !== "squash" && method !== "merge" && method !== "rebase") {
      throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.method", expected: '"squash", "merge", or "rebase"' });
    }
    if (merge.ready !== undefined && merge.ready !== "approved-if-outside" && !hasRuntimeType(merge.ready, "function")) {
      throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.ready", expected: 'a function or "approved-if-outside"' });
    }
    const drafts = merge.markDraftsReady;
    if (drafts !== undefined && (!Array.isArray(drafts) || !drafts.every(login => hasRuntimeType(login, "string") && login.trim()))) {
      throw presetsErrorDiagnostics.PRESETS_MERGE_DRAFT_AUTHORS_INVALID();
    }
    const trusted = merge.trustedAuthors;
    if (trusted !== undefined && (!Array.isArray(trusted) || !trusted.every(login => hasRuntimeType(login, "string") && login.trim()))) {
      throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.trustedAuthors", expected: 'a list of GitHub logins, such as ["renovate[bot]"]' });
    }
    if (merge.foldStacks !== undefined && !hasRuntimeType(merge.foldStacks, "boolean")) {
      throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.foldStacks", expected: "a boolean" });
    }
    if (merge.conventionalTitles !== undefined && !hasRuntimeType(merge.conventionalTitles, "boolean")) {
      throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.conventionalTitles", expected: "a boolean" });
    }
    const builtIn = merge.ready === undefined || merge.ready === "approved-if-outside";
    if (trusted?.length && !builtIn) {
      throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.trustedAuthors", expected: 'left out with a ready callback, which decides every author itself' });
    }
    const trustedAuthors = new Set(trusted?.map((login: string) => login.trim().toLowerCase()));
    const gate = trustedAuthors.size ? (input: BabysitterMergeReadinessInput) => approvedIfOutsideGate(input, trustedAuthors) : approvedIfOutside;
    // SAFETY: the guard above proves ready is undefined, the built-in policy name, or a function with the documented contract.
    const ready = builtIn ? gate : merge.ready as BabysitterMergeReady | undefined;
    const bypassInheritedChecks = new Map<string, ReadonlySet<string>>();
    if (merge.bypassInheritedChecks !== undefined) {
      if (!isRuntimeRecord(merge.bypassInheritedChecks)) throw presetsErrorDiagnostics.PRESETS_MERGE_BYPASS_CHECKS_INVALID();
      for (const [repository, checks] of Object.entries(merge.bypassInheritedChecks)) {
        if (!Array.isArray(checks) || !checks.every(check => hasRuntimeType(check, "string") && check.trim())) throw presetsErrorDiagnostics.PRESETS_MERGE_BYPASS_CHECKS_INVALID();
        if (checks.length) bypassInheritedChecks.set(repository.toLowerCase(), new Set(checks.map((check: string) => check.toLowerCase())));
      }
    }
    const foldChecks = new Map<string, readonly string[]>();
    if (merge.foldChecks !== undefined) {
      const expected = 'an object of check names by repository, such as { "acme/app": ["stacked / ci"] }';
      if (!isRuntimeRecord(merge.foldChecks) || Array.isArray(merge.foldChecks)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.foldChecks", expected });
      for (const [repository, checks] of Object.entries(merge.foldChecks)) {
        if (!Array.isArray(checks) || !checks.every(check => hasRuntimeType(check, "string") && check.trim())) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: `merge.foldChecks["${repository}"]`, expected: "a list of check names" });
        if (checks.length) foldChecks.set(repository.toLowerCase(), checks);
      }
    }
    const forkHeadBranches = new Map<string, string>();
    if (merge.forkHeadBranches !== undefined) {
      const expected = 'an object of branch names by repository, such as { "acme/app": "preview/pr-{number}" }';
      if (!isRuntimeRecord(merge.forkHeadBranches) || Array.isArray(merge.forkHeadBranches)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge.forkHeadBranches", expected });
      for (const [repository, branch] of Object.entries(merge.forkHeadBranches)) {
        if (!hasRuntimeType(branch, "string") || !branch.includes("{number}") || !/^[\w.{}/-]+$/.test(branch)) {
          throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: `merge.forkHeadBranches["${repository}"]`, expected: 'a branch name with {number}, such as "preview/pr-{number}"' });
        }
        forkHeadBranches.set(repository.toLowerCase(), branch);
      }
    }
    return { mode: "direct", method, foldStacks: merge.foldStacks ?? true, ...ready ? { ready } : {}, ...drafts?.length ? { markDraftsReady: new Set(drafts.map(login => login.trim().toLowerCase())) } : {}, ...bypassInheritedChecks.size ? { bypassInheritedChecks } : {}, ...foldChecks.size ? { foldChecks } : {}, ...forkHeadBranches.size ? { forkHeadBranches } : {}, ...merge.conventionalTitles === true ? { conventionalTitles: true } : {} };
  }
  throw presetsErrorDiagnostics.PRESETS_BABYSITTER_OPTION_INVALID({ option: "merge", expected: 'false, "auto", "direct", or { strategy: "direct" }' });
}

/**
 * The checks a stack child must pass to fold. Where `merge.foldChecks` names checks for the repository,
 * a child whose head has not passed the default branch's checks folds on those instead: its parent
 * runs the default branch's checks before the stack lands.
 */
export function foldCheckPolicy(policy: GitHubRequiredCheckPolicy, snapshot: Snapshot, merge: ResolvedBabysitterMerge): GitHubRequiredCheckPolicy {
  const foldChecks = merge.mode === "direct" ? merge.foldChecks?.get(snapshot.repository.toLowerCase()) : undefined;
  if (!foldChecks || policy.status !== "known" || evaluateGitHubRequiredChecks(policy, snapshotCheckEvidence(snapshot)).state === "passed") return policy;
  return { ...policy, required: foldChecks.map(context => ({ context, appId: policy.required[0]?.appId ?? null })) };
}

/** The current-head check runs and statuses retained in an inbox snapshot. */
export function snapshotCheckEvidence(snapshot: Snapshot): GitHubCheckEvidence {
  const head = snapshot.pr?.head?.sha ?? "";
  const checkRuns = Object.values(snapshot.checks).flatMap((check) => {
    if (check.deleted || check.head_sha !== head || isBabysitterCheckRun(check) || !hasRuntimeType(check.id, "number") || !hasRuntimeType(check.name, "string")) return [];
    return [{ id: check.id, head_sha: head, name: check.name, app: hasRuntimeType(check.app?.id, "number") ? { id: check.app.id } : null,
      status: String(check.status ?? ""), conclusion: check.conclusion === undefined || check.conclusion === null ? null : String(check.conclusion) }];
  });
  const newest = new Map<string, (typeof checkRuns)[number]>();
  for (const check of checkRuns) {
    const key = `${check.name}\0${check.app?.id ?? ""}`;
    newest.set(key, newestCheckRun(newest.get(key), check));
  }
  const statuses = Object.values(snapshot.statuses).flatMap((status, index) => {
    if (status.deleted || status.sha !== head || !hasRuntimeType(status.context, "string")) return [];
    return [{ id: hasRuntimeType(status.id, "number") ? status.id : index, sha: head, context: status.context, state: String(status.state ?? "") }];
  });
  return { repository: snapshot.repository, branch: snapshot.pr?.base?.ref ?? "", headSha: head, checkRuns: [...newest.values()], statuses };
}

/** Whether the snapshot holds no check run and no commit status for the PR's head. */
export function headChecksUnreported(snapshot: Snapshot): boolean {
  const evidence = snapshotCheckEvidence(snapshot);
  return !evidence.checkRuns.length && !evidence.statuses.length;
}

/**
 * Decides from inbox evidence whether a PR needs only a merge. Any doubt returns a reason,
 * and the PR gets a normal pass. The live check in `liveMergeReadiness` still runs before merging.
 */
export function directMergeReadiness(snapshot: Snapshot, requiredChecks: GitHubRequiredCheckState, assessment: BabysitterMergeEvidence = {}): MergeDecision {
  const pr = snapshot.pr;
  const head = pr?.head?.sha;
  if (!pr || String(pr.state).toLowerCase() !== "open" || !head) return no("not an open pull request");
  if (pr.draft) return no("draft");
  if (assessment.conventionalTitles && !isConventionalTitle(pr.title)) return no("the title is not a conventional commit");
  if (requiredChecks !== "passed") return no(`required checks ${requiredChecks}`);
  const evidence = snapshotCheckEvidence(snapshot);
  evidence.checkRuns = evidence.checkRuns.filter(check => !assessment.inheritedCheckIds?.has(check.id));
  const reviewChecks = assessment.pendingReviewChecks ?? new Set<string>();
  const settled = assessment.automatedReviewSettled === true;
  if (!settled && (evidence.checkRuns.some(check => reviewChecks.has(check.name.toLowerCase()) && pending.has(check.status.toLowerCase()))
    || evidence.statuses.some(status => reviewChecks.has(status.context.toLowerCase()) && pending.has(status.state.toLowerCase())))) {
    return no("a current-head review is still running");
  }
  const failedChecks = evidence.checkRuns.some(check => failing.has(String(check.conclusion).toLowerCase()) && !(settled && reviewChecks.has(check.name.toLowerCase())))
    || evidence.statuses.some(status => failing.has(status.state.toLowerCase()) && !(settled && reviewChecks.has(status.context.toLowerCase())));
  const assessed = assessment.assessedFeedback ?? new Set<string>();
  const unassessed = feedbackFingerprints(snapshot, assessment).filter(id => !assessed.has(id)).length;
  const otherFailure = evidence.checkRuns.some(check => failing.has(String(check.conclusion).toLowerCase()) && !reviewChecks.has(check.name.toLowerCase()))
    || evidence.statuses.some(status => failing.has(status.state.toLowerCase()) && !reviewChecks.has(status.context.toLowerCase()));
  const reviewChecksAssessed = failedChecks && !otherFailure && !unassessed && hasRuntimeType(assessment.reviewedEvidenceKey, "string");
  if ((failedChecks || unassessed) && !reviewChecksAssessed && !matchesMergeReviewEvidence(assessment.reviewedEvidenceKey, snapshot, assessment)) {
    return no(failedChecks ? "current-head failures need assessment" : `${unassessed} new feedback item${unassessed === 1 ? " needs" : "s need"} assessment`);
  }
  if (!snapshot.threadsHydrated) return no("review threads not loaded");
  const held = (thread: GitHubReviewThread) => assessment.heldThreads?.has(String(thread.node_id ?? thread.id)) === true;
  const botThreadsSettled = settled || assessment.ignoreAssessedBotThreads === true;
  if (snapshot.threads.some((thread) => thread.isResolved !== true && !held(thread) && (!botThreadsSettled || hasHumanComment(thread, assessment.workerAuthors)))) return no("unresolved review threads");
  const waiting = snapshot.threads.filter(thread => thread.isResolved !== true && held(thread)).length;
  if (waiting) return no(`a person to resolve ${waiting === 1 ? "a review thread" : `${waiting} review threads`} the worker declined although the reviewer labeled ${waiting === 1 ? "it" : "them"} P0 or P1`);
  return { ready: true, head };
}

/** GitHub's live PR must agree immediately before the merge. */
export function liveMergeReadiness(live: unknown, head: string, reviewPolicy: { automatedReviewSettled?: boolean; reviews?: readonly GitHubEvidence[]; foldInto?: string; conventionalTitles?: boolean } = {}): MergeDecision {
  if (!isRuntimeRecord(live)) return no("pull request unavailable");
  const liveHead = isRuntimeRecord(live.head) ? live.head.sha : undefined;
  const base = isRuntimeRecord(live.base) ? live.base : undefined;
  const repository = base && isRuntimeRecord(base.repo) ? base.repo : undefined;
  if (String(live.state).toLowerCase() !== "open") return no("pull request is no longer open");
  if (liveHead !== head) return no("head changed");
  if (live.draft === true) return no("draft");
  if (reviewPolicy.conventionalTitles && !isConventionalTitle(live.title)) return no("the title is not a conventional commit");
  if (live.mergeable === false) return no("merge conflict");
  const reviewDecision = String(live.reviewDecision ?? "").toUpperCase();
  if (reviewDecision === "CHANGES_REQUESTED" || reviewDecision === "REVIEW_REQUIRED") {
    const reviews = reviewPolicy.reviews ?? [];
    const humanChangesRequested = reviews.some(review => !isAutomatedFeedback(review) && String(review.state ?? "").toUpperCase() === "CHANGES_REQUESTED");
    if (reviewDecision === "REVIEW_REQUIRED" || !reviewPolicy.automatedReviewSettled || humanChangesRequested || reviews.length === 0) {
      return no("required review not satisfied");
    }
  }
  const defaultBranch = repository?.default_branch;
  const target = reviewPolicy.foldInto ?? defaultBranch;
  if (!hasRuntimeType(target, "string") || base?.ref !== target) return no(`base ${String(base?.ref ?? "unknown")} is not the default branch`);
  if (live.mergeable_state !== "clean" && live.mergeable_state !== "unstable") return no(`mergeable_state ${String(live.mergeable_state ?? "unknown")}`);
  return { ready: true, head };
}

const reviewDecisionSchema = v.object({ data: v.object({ repository: v.object({ pullRequest: v.object({ headRefOid: v.string(), baseRefName: v.string(), reviewDecision: v.nullable(v.string()) }) }) }) });

/**
 * The reason a person reads for a merge that GitHub's live state refuses, as `mergeSkipped()` arguments. The REST
 * pull request says only that it is blocked, so this asks for the review decision and names a missing approval.
 */
export async function mergeRefusal(graphql: ReadGraphql, { repository, number, base, head, reason }: { repository: string; number: number; base: string; head: string; reason: string }): Promise<[reason: string, fromPolicy?: boolean, action?: "approval" | "required"]> {
  if (reason !== "mergeable_state blocked") return [reason];
  const [owner = "", name = ""] = repository.split("/");
  const response = await graphql("query BabysitterReviewDecision($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){headRefOid baseRefName reviewDecision}}}", { owner, name, number }).catch(() => undefined);
  const parsed = v.safeParse(reviewDecisionSchema, response);
  const pull = parsed.success ? parsed.output.data.repository.pullRequest : undefined;
  if (pull?.headRefOid !== head || pull.baseRefName !== base) return [reason];
  return reviewRefusal(pull.reviewDecision, base, head, reason);
}

export function reviewRefusal(decision: unknown, base: string, head: string, reason: string): [reason: string, fromPolicy?: boolean, action?: "approval" | "required"] {
  if (decision === "CHANGES_REQUESTED") return [`A reviewer requested changes on this pull request into ${base}. Address the changes and ask that reviewer to approve ${head.slice(0, 7)}, or have an authorized maintainer dismiss the blocking review.`, false, "required"];
  if (decision !== "REVIEW_REQUIRED") return [reason];
  return [`The rules of ${base} require an approving review of ${head.slice(0, 7)} before it can merge.`, false, "approval"];
}

/**
 * GitHub settles most asynchronous merges in seconds, so poll a pending request less often as it ages:
 * after 30 seconds at first, then after as long as it has been pending, at most every five minutes.
 * A fixed 30-second poll can run for hours on a request that GitHub never settles.
 */
export function pendingMergeRetryAt(startedAt: number, now: number): number {
  return now + Math.min(5 * 60_000, Math.max(30_000, now - startedAt));
}

export function mergeResultStatus(error: MergeBlockedError): string | undefined {
  try {
    const body: unknown = JSON.parse(error.body);
    return isRuntimeRecord(body) && hasRuntimeType(body.status, "string") ? body.status : undefined;
  } catch {
    return undefined;
  }
}
