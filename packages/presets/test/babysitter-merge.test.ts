import { describe, expect, it } from "vitest";
import type { Snapshot } from "../src/babysitter/inbox/store.ts";
import { approvedIfOutside, directMergeReadiness, feedbackFingerprints, headChecksUnreported, isConventionalTitle, liveMergeReadiness, matchesMergeReviewEvidence, mergeReviewEvidenceKey, resolveBabysitterMerge, snapshotCheckEvidence } from "../src/babysitter/merge.ts";
import { directMergeBranchSafety, foldMethod, foldParent, isForkHead, runsOnPush, sameRepositoryBranches, stackRetargetBase } from "../src/babysitter/stack.ts";

const head = "a".repeat(40);
function snapshot(): Snapshot {
  return {
    repository: "acme/app", number: 12,
    pr: { number: 12, state: "open", draft: false, title: "Fix bug", body: "Details",
      head: { sha: head, ref: "fix", repo: { full_name: "acme/app" } },
      base: { sha: "c".repeat(40), ref: "main", repo: { full_name: "acme/app", default_branch: "main" } } },
    generation: 1, handled: 0, dirtyAt: 1, nextAt: 0, status: "ready", lease: null, leaseUntil: 0,
    attempts: 0, hydrated: true, refresh: false, feedbackRefresh: false, comments: {}, reviews: {},
    reviewComments: {}, checks: {}, statuses: {}, threads: [], threadsHydrated: true, reasons: [],
  };
}

describe("Babysitter merge evidence", () => {
  it("accepts only conventional commit titles", () => {
    for (const title of ["fix: keep the row", "feat(ui)!: drop the old menu", "docs(readme): add `pnpm` steps", "chore(deps): update vite to 8"]) expect(isConventionalTitle(title)).toBe(true);
    for (const title of ["Fix bug", "fix: Keep the row", "fix:keep the row", "feature: add a menu", "fix(): keep the row", undefined]) expect(isConventionalTitle(title)).toBe(false);
  });

  it("holds a PR whose title is not a conventional commit when the option is on", () => {
    const s = snapshot();
    expect(directMergeReadiness(s, "passed").ready).toBe(true);
    expect(directMergeReadiness(s, "passed", { conventionalTitles: true })).toEqual({ ready: false, reason: "the title is not a conventional commit" });
    s.pr!.title = "fix: repair the bug";
    expect(directMergeReadiness(s, "passed", { conventionalTitles: true })).toEqual({ ready: true, head });
    const live = { ...s.pr, mergeable: true, mergeable_state: "clean", title: "Fix bug" };
    expect(liveMergeReadiness(live, head, { conventionalTitles: true })).toEqual({ ready: false, reason: "the title is not a conventional commit" });
    expect(liveMergeReadiness({ ...live, title: "fix: repair the bug" }, head, { conventionalTitles: true }).ready).toBe(true);
    expect(() => resolveBabysitterMerge({ strategy: "direct", conventionalTitles: "yes" })).toThrow();
    expect(resolveBabysitterMerge({ strategy: "direct", conventionalTitles: true })).toMatchObject({ mode: "direct", conventionalTitles: true });
  });

  it("compares base repository identity without transport counters or owner metadata", () => {
    const s = snapshot(), original = mergeReviewEvidenceKey(s);
    s.pr!.base!.repo = { ...s.pr!.base!.repo!, pushed_at: "2026-10-08T20:00:00Z", size: 12345, open_issues_count: 20, owner: { login: "acme", avatar_url: "https://example.test/new-avatar" } };
    expect(mergeReviewEvidenceKey(s)).toBe(original);
    s.pr!.base!.repo!.full_name = "another/app";
    expect(mergeReviewEvidenceKey(s)).not.toBe(original);
  });

  it("allows optional pending checks and statuses after authoritative required checks pass", () => {
    const s = snapshot();
    s.checks.optional = { id: 1, name: "optional", head_sha: head, status: "in_progress", app: { id: 1 } };
    s.statuses.optional = { context: "optional-status", sha: head, state: "pending" };
    expect(directMergeReadiness(s, "passed")).toEqual({ ready: true, head });
    expect(directMergeReadiness(s, "pending").ready).toBe(false);
    expect(directMergeReadiness(s, "unknown").ready).toBe(false);
  });

  it("waits only for configured active current-head reviews", () => {
    const s = snapshot();
    s.checks.review = { id: 1, name: "Pullfrog", head_sha: head, status: "in_progress", app: { id: 1 } };
    const policy = { pendingReviewChecks: new Set(["pullfrog"]) };
    expect(directMergeReadiness(s, "passed", policy)).toEqual({ ready: false, reason: "a current-head review is still running" });
    s.checks.review.head_sha = "b".repeat(40);
    expect(directMergeReadiness(s, "passed", policy).ready).toBe(true);
    s.statuses.review = { context: "pullfrog", sha: head, state: "pending" };
    expect(directMergeReadiness(s, "passed", policy).ready).toBe(false);
  });

  it("merges on required checks without automated review findings once the review push budget is spent", () => {
    const s = snapshot();
    s.reviews.bot = { id: 5, state: "COMMENTED", commit_id: head, body: "Consider renaming this.", user: { login: "pullfrog[bot]", type: "Bot" } };
    s.checks.review = { id: 6, name: "pullfrog-approval", head_sha: head, status: "completed", conclusion: "failure", app: { id: 9 } };
    s.threads = [{ id: "T1", isResolved: false, comments: [{ id: 7, body: "Nit", author: { login: "pullfrog", __typename: "Bot" } }] }];
    const policy = { pendingReviewChecks: new Set(["pullfrog-approval"]) };
    expect(directMergeReadiness(s, "passed", policy).ready).toBe(false);
    expect(directMergeReadiness(s, "passed", { ...policy, automatedReviewSettled: true })).toEqual({ ready: true, head });
    s.threads.push({ id: "T2", isResolved: false, comments: [{ id: 8, body: "Why?", author: { login: "maintainer", __typename: "User" } }] });
    expect(directMergeReadiness(s, "passed", { ...policy, automatedReviewSettled: true })).toEqual({ ready: false, reason: "unresolved review threads" });
    s.threads.pop();
    s.comments.person = { id: 9, body: "Please also update the docs.", user: { login: "maintainer", type: "User" } };
    expect(directMergeReadiness(s, "passed", { ...policy, automatedReviewSettled: true }).ready).toBe(false);
    expect(directMergeReadiness(s, "failed", { ...policy, automatedReviewSettled: true }).ready).toBe(false);
  });

  it("needs an assessment of a P0 or P1 bot finding after the budget, until twice the budget", () => {
    const s = snapshot();
    s.reviews.bot = { id: 5, state: "COMMENTED", commit_id: head, body: "**P1 · Class: lost MAIL_KEY.** The tuple form drops it.", user: { login: "pullfrog[bot]", type: "Bot" } };
    expect(directMergeReadiness(s, "passed", { automatedReviewSettled: true })).toEqual({ ready: false, reason: "1 new feedback item needs assessment" });
    expect(directMergeReadiness(s, "passed", { automatedReviewSettled: true, severeReviewSettled: true })).toEqual({ ready: true, head });
    expect(directMergeReadiness(s, "passed", { automatedReviewSettled: true, assessedFeedback: new Set(feedbackFingerprints(s)) })).toEqual({ ready: true, head });
    s.reviews.bot.user = { login: "chatgpt-codex-connector[bot]", type: "Bot" };
    expect(directMergeReadiness(s, "passed", { automatedReviewSettled: true, ignoreFeedbackAuthors: new Set(["chatgpt-codex-connector[bot]"]) })).toEqual({ ready: true, head });
  });

  it("waits for a person while a declined P0 or P1 thread is open", () => {
    const s = snapshot();
    s.threads = [{ id: "T1", node_id: "T1", isResolved: false, comments: [{ id: 7 }] }, { id: "T2", node_id: "T2", isResolved: false, comments: [{ id: 8 }] }];
    const policy = { ignoreAssessedBotThreads: true, workerAuthors: new Set<string>() };
    s.threads.forEach(thread => { thread.comments = [{ id: 7, body: "Nit", author: { login: "pullfrog", __typename: "Bot" } }] });
    expect(directMergeReadiness(s, "passed", policy)).toEqual({ ready: true, head });
    expect(directMergeReadiness(s, "passed", { ...policy, heldThreads: new Set(["T1"]) })).toEqual({ ready: false, reason: "a person to resolve a review thread the worker declined although the reviewer labeled it P0 or P1" });
    expect(directMergeReadiness(s, "passed", { ...policy, heldThreads: new Set(["T1", "T2"]) })).toEqual({ ready: false, reason: "a person to resolve 2 review threads the worker declined although the reviewer labeled them P0 or P1" });
    expect(directMergeReadiness(s, "passed", { heldThreads: new Set(["T1"]) })).toEqual({ ready: false, reason: "unresolved review threads" });
    expect(directMergeReadiness(s, "passed", { heldThreads: new Set(["T1", "T2"]) })).toMatchObject({ ready: false, reason: expect.stringMatching(/^a person to resolve 2/) });
    s.threads[0]!.isResolved = true;
    expect(directMergeReadiness(s, "passed", { ...policy, heldThreads: new Set(["T1"]) })).toEqual({ ready: true, head });
  });

  it("does not wait for a running review once automated review is settled", () => {
    const s = snapshot();
    s.checks.review = { id: 6, name: "pullfrog", head_sha: head, status: "queued", app: { id: 9 } };
    s.statuses.approval = { context: "pullfrog-approval", sha: head, state: "pending" };
    const policy = { pendingReviewChecks: new Set(["pullfrog", "pullfrog-approval"]) };
    expect(directMergeReadiness(s, "passed", policy)).toEqual({ ready: false, reason: "a current-head review is still running" });
    expect(directMergeReadiness(s, "passed", { ...policy, automatedReviewSettled: true })).toEqual({ ready: true, head });
  });

  it("merges past assessed bot-only threads with ignoreAssessedBotThreads, but not past a person's thread", () => {
    const s = snapshot();
    const finding = { id: 7, body: "P2: handle aliases.", commit_id: head, user: { login: "chatgpt-codex-connector[bot]", type: "Bot" } };
    s.reviewComments["7"] = finding;
    s.threads = [{ id: "T1", isResolved: false, isOutdated: true, comments: [{ id: 7, body: finding.body, author: { login: "chatgpt-codex-connector", __typename: "Bot" } }] }];
    const assessedFeedback = new Set(feedbackFingerprints(s));
    expect(directMergeReadiness(s, "passed", { assessedFeedback })).toEqual({ ready: false, reason: "unresolved review threads" });
    expect(directMergeReadiness(s, "passed", { assessedFeedback, ignoreAssessedBotThreads: true })).toEqual({ ready: true, head });
    expect(directMergeReadiness(s, "passed", { ignoreAssessedBotThreads: true }).ready).toBe(false);
    s.threads.push({ id: "T2", isResolved: false, comments: [{ id: 8, body: "Why?", author: { login: "maintainer", __typename: "User" } }] });
    expect(directMergeReadiness(s, "passed", { assessedFeedback, ignoreAssessedBotThreads: true })).toEqual({ ready: false, reason: "unresolved review threads" });
  });

  it("requires explicit assessment for findings in a review body without inline threads", () => {
    const s = snapshot();
    s.reviews.review = { id: 3, state: "COMMENTED", commit_id: head, body: "The fallback drops customer records." };
    expect(directMergeReadiness(s, "passed").ready).toBe(false);
    const reviewedEvidenceKey = mergeReviewEvidenceKey(s);
    expect(directMergeReadiness(s, "passed", { reviewedEvidenceKey })).toEqual({ ready: true, head });
    s.reviews.review.body += " Also check concurrency.";
    expect(directMergeReadiness(s, "passed", { reviewedEvidenceKey }).ready).toBe(false);
  });

  it("does not infer an approval from prose containing success words", () => {
    const s = snapshot();
    s.comments.comment = { id: 4, body: "Approved overall, but the success path loses data." };
    expect(directMergeReadiness(s, "passed").ready).toBe(false);
  });

  it("ignores repair markers only from the verified host identity", () => {
    const s = snapshot();
    const policy = { workerAuthors: new Set(["repair[bot]"]) };
    s.comments.comment = { id: 4, body: "<!-- vitehub-babysitter-repair:repair -->\nFinding", user: { login: "outsider" } };
    expect(directMergeReadiness(s, "passed", policy).ready).toBe(false);
    s.comments.comment.user = { login: "repair[bot]" };
    expect(directMergeReadiness(s, "passed", policy).ready).toBe(true);
    expect(directMergeReadiness(s, "passed").ready).toBe(false);
  });

  it("requires failure assessment and invalidates it when failure details or head change", () => {
    const s = snapshot();
    s.checks.optional = { id: 5, name: "optional", head_sha: head, status: "completed", conclusion: "failure", output: { summary: "runner unavailable" } };
    expect(directMergeReadiness(s, "passed").ready).toBe(false);
    const reviewedEvidenceKey = mergeReviewEvidenceKey(s);
    expect(directMergeReadiness(s, "passed", { reviewedEvidenceKey }).ready).toBe(true);
    s.checks.optional.output = { summary: "assertion failed" };
    expect(directMergeReadiness(s, "passed", { reviewedEvidenceKey }).ready).toBe(false);
    s.pr!.head!.sha = "b".repeat(40);
    expect(mergeReviewEvidenceKey(s)).not.toBe(reviewedEvidenceKey);
  });

  it("preserves assessment across CI success and thread resolution transport metadata", () => {
    const s = snapshot();
    s.reviews.review = { id: 3, body: "Reviewed", state: "APPROVED", updated_at: "2026-10-01" };
    s.threads = [{ id: "thread", isResolved: true, comments: [{ id: "comment", body: "Finding" }] }];
    const key = mergeReviewEvidenceKey(s);
    s.checks.success = { id: 7, name: "test", head_sha: head, status: "completed", conclusion: "success" };
    s.reviews.review.updated_at = "2026-10-02";
    s.threads[0]!.resolutionObservedAt = "2026-10-02";
    expect(mergeReviewEvidenceKey(s)).toBe(key);
    s.threads[0]!.isResolved = false;
    expect(directMergeReadiness(s, "passed", { reviewedEvidenceKey: key }).ready).toBe(false);
  });

  it.each([false, true])("preserves an assessment after thread authors are loaded (legacy base key: %s)", (legacy) => {
    const current = snapshot();
    current.checks.optional = { id: 5, name: "optional", head_sha: head, status: "completed", conclusion: "failure", output: { summary: "runner unavailable" } };
    current.threads = [
      { id: "resolved", isResolved: true, comments: [{ id: "comment" }] },
      { id: "bot-only", isResolved: false, comments: [{ id: "reply", databaseId: 7 }] },
    ];
    const assessment = { reviewedEvidenceKey: mergeReviewEvidenceKey(current, {}, legacy), ignoreAssessedBotThreads: true };
    const maintainerComment = { id: "comment", user: { login: "maintainer", type: "User" } };
    current.threads = [
      { ...current.threads[0]!, comments: [maintainerComment] },
      { ...current.threads[1]!, comments: [{ id: "reply", databaseId: 7, author: { login: "review", __typename: "Bot" } }] },
    ];
    expect(directMergeReadiness(current, "passed", assessment)).toEqual({ ready: true, head });

    const resolved = current.threads[0]!;
    current.threads[0] = { ...resolved, comments: [{ ...maintainerComment, body: "New finding" }] };
    expect(directMergeReadiness(current, "passed", assessment)).toEqual({ ready: false, reason: "current-head failures need assessment" });
    current.threads[0] = resolved;
    current.checks.optional.output = { summary: "assertion failed" };
    expect(directMergeReadiness(current, "passed", assessment)).toEqual({ ready: false, reason: "current-head failures need assessment" });
    current.checks.optional.output = { summary: "runner unavailable" };

    current.threads[1] = { ...current.threads[1]!, comments: [{ id: "reply", databaseId: 7, author: { login: "maintainer", __typename: "User" } }] };
    expect(directMergeReadiness(current, "passed", assessment)).toEqual({ ready: false, reason: "unresolved review threads" });
  });

  const feedbackPolicy = {
    workerAuthors: new Set(["repair[bot]"]),
    ignoreFeedbackAuthors: new Set(["preview[bot]"]),
    noFindingsReviews: ["> ✅ No new issues found."],
  };

  it("merges without an assessment when feedback has no findings", () => {
    const s = snapshot();
    s.reviews.verdict = { id: 1, state: "COMMENTED", body: "> ✅ No new issues found.\n\nReviewed.", user: { login: "review[bot]", type: "Bot" } };
    s.reviews.empty = { id: 2, state: "COMMENTED", body: "", user: { login: "review[bot]", type: "Bot" } };
    s.comments.preview = { id: 3, body: "Preview ready", user: { login: "preview[bot]", type: "Bot" } };
    s.comments.verdict = { id: 4, body: "> ✅ No new issues found.", user: { login: "other[bot]", type: "Bot" } };
    s.reviewComments.own = { id: 5, body: "Fixed in abc123.", user: { login: "repair[bot]", type: "Bot" } };
    expect(directMergeReadiness(s, "passed", feedbackPolicy)).toEqual({ ready: true, head });
    expect(feedbackFingerprints(s, feedbackPolicy)).toEqual([]);
    expect(directMergeReadiness(s, "passed").ready).toBe(false);
  });

  it("ignores configured and worker authors in either bot spelling", () => {
    const s = snapshot();
    s.comments.preview = { id: 3, body: "Preview ready", author: { login: "preview", __typename: "Bot" } };
    s.reviewComments.own = { id: 5, body: "Fixed in abc123.", author: { login: "Repair", __typename: "Bot" } };
    expect(directMergeReadiness(s, "passed", feedbackPolicy)).toEqual({ ready: true, head });
  });

  it.each(["maintainer", "preview[bot]", "repair[bot]"])("always counts requested changes from %s, even without a body", (login) => {
    const s = snapshot();
    s.reviews.blocked = { id: 6, state: "CHANGES_REQUESTED", body: "", user: { login, type: "User" } };
    expect(directMergeReadiness(s, "passed", feedbackPolicy)).toEqual({ ready: false, reason: "1 new feedback item needs assessment" });
  });

  it("keeps assessed feedback assessed on later heads and asks only about new items", () => {
    const s = snapshot();
    s.reviews.finding = { id: 7, state: "COMMENTED", body: "P2: handle the empty cursor", user: { login: "review[bot]", type: "Bot" } };
    expect(directMergeReadiness(s, "passed", feedbackPolicy).ready).toBe(false);
    const assessedFeedback = new Set(feedbackFingerprints(s, feedbackPolicy));
    s.pr!.head!.sha = "b".repeat(40);
    expect(directMergeReadiness(s, "passed", { ...feedbackPolicy, assessedFeedback })).toEqual({ ready: true, head: "b".repeat(40) });
    s.reviews.another = { id: 8, state: "COMMENTED", body: "P1: new defect", user: { login: "review[bot]", type: "Bot" } };
    expect(directMergeReadiness(s, "passed", { ...feedbackPolicy, assessedFeedback })).toEqual({ ready: false, reason: "1 new feedback item needs assessment" });
    s.reviews.finding.body += " Also the full cursor.";
    expect(directMergeReadiness(s, "passed", { ...feedbackPolicy, assessedFeedback })).toEqual({ ready: false, reason: "2 new feedback items need assessment" });
  });

  it("keeps an assessment valid when only the base commit advances", () => {
    const s = snapshot();
    s.reviews.finding = { id: 7, state: "COMMENTED", body: "Handle the empty cursor", user: { login: "review[bot]", type: "Bot" } };
    s.checks.lint = { id: 3, name: "lint", head_sha: head, status: "completed", conclusion: "failure", app: { id: 1 } };
    const assessment = { ...feedbackPolicy, assessedFeedback: new Set(feedbackFingerprints(s, feedbackPolicy)), reviewedEvidenceKey: mergeReviewEvidenceKey(s, feedbackPolicy) };
    s.pr!.base!.sha = "d".repeat(40);
    expect(mergeReviewEvidenceKey(s, feedbackPolicy)).toBe(assessment.reviewedEvidenceKey);
    expect(directMergeReadiness(s, "passed", assessment).ready).toBe(true);
  });

  it("accepts assessments stored with the base commit", () => {
    const s = snapshot();
    s.reviews.finding = { id: 7, state: "COMMENTED", body: "Handle the empty cursor", user: { login: "review[bot]", type: "Bot" } };
    const legacyKey = mergeReviewEvidenceKey(s, feedbackPolicy, true);
    const legacyFeedback = new Set(feedbackFingerprints(s, feedbackPolicy, true));
    expect(legacyKey).not.toBe(mergeReviewEvidenceKey(s, feedbackPolicy));
    expect(matchesMergeReviewEvidence(legacyKey, s, feedbackPolicy)).toBe(true);
    expect(directMergeReadiness(s, "passed", { ...feedbackPolicy, assessedFeedback: legacyFeedback }).ready).toBe(true);
    s.pr!.base!.sha = "d".repeat(40);
    expect(matchesMergeReviewEvidence(legacyKey, s, feedbackPolicy)).toBe(false);
  });

  it.each(["repository", "ref"])("requires renewed feedback assessment after the base %s changes", (target) => {
    const s = snapshot();
    s.reviews.finding = { id: 7, state: "COMMENTED", body: "Handle the empty cursor", user: { login: "review[bot]", type: "Bot" } };
    const assessedFeedback = new Set(feedbackFingerprints(s, feedbackPolicy));
    const reviewedEvidenceKey = mergeReviewEvidenceKey(s, feedbackPolicy);
    const assessment = { ...feedbackPolicy, assessedFeedback, reviewedEvidenceKey };
    expect(directMergeReadiness(s, "passed", assessment).ready).toBe(true);
    if (target === "repository") s.pr!.base!.repo!.full_name = "another/app";
    if (target === "ref") s.pr!.base!.ref = "release";
    expect(directMergeReadiness(s, "passed", assessment)).toEqual({ ready: false, reason: "1 new feedback item needs assessment" });
    expect(directMergeReadiness(s, "passed", {
      ...assessment, assessedFeedback: new Set(feedbackFingerprints(s, feedbackPolicy)),
    }).ready).toBe(true);
  });

  it("identifies bot issue comments by identity and human comments by body", () => {
    const s = snapshot();
    s.comments.panel = { id: 9, body: "Reviewing…", user: { login: "summary[bot]", type: "Bot" } };
    s.comments.human = { id: 10, body: "Please rename the option.", user: { login: "maintainer", type: "User" } };
    const assessedFeedback = new Set(feedbackFingerprints(s, feedbackPolicy));
    const key = mergeReviewEvidenceKey(s, feedbackPolicy);
    s.comments.panel.body = "Done reviewing";
    expect(mergeReviewEvidenceKey(s, feedbackPolicy)).toBe(key);
    expect(directMergeReadiness(s, "passed", { ...feedbackPolicy, assessedFeedback }).ready).toBe(true);
    s.comments.human.body = "Please rename the option and the type.";
    expect(mergeReviewEvidenceKey(s, feedbackPolicy)).not.toBe(key);
    expect(directMergeReadiness(s, "passed", { ...feedbackPolicy, assessedFeedback }).ready).toBe(false);
  });

  it("counts a head as unreported while only an earlier head has checks", () => {
    const s = snapshot();
    expect(headChecksUnreported(s)).toBe(true);
    s.checks["check_run:1"] = { id: 1, name: "ci", head_sha: "b".repeat(40), status: "completed", conclusion: "success", app: { id: 5 } };
    expect(headChecksUnreported(s)).toBe(true);
    s.checks["check_run:2"] = { id: 2, name: "ci", head_sha: head, status: "queued", conclusion: null, app: { id: 5 } };
    expect(headChecksUnreported(s)).toBe(false);
  });

  it("uses only the newest run of a rerun check as merge evidence", () => {
    const s = snapshot();
    s.checks["check_run:1"] = { id: 1, name: "ci", head_sha: head, status: "completed", conclusion: "failure", app: { id: 5 } };
    s.checks["check_run:2"] = { id: 2, name: "ci", head_sha: head, status: "completed", conclusion: "success", app: { id: 5 } };
    s.checks["check_run:3"] = { id: 3, name: "ci", head_sha: head, status: "completed", conclusion: "failure", app: { id: 6 } };
    expect(snapshotCheckEvidence(s).checkRuns.map(check => check.id)).toEqual([2, 3]);
    delete s.checks["check_run:3"];
    expect(directMergeReadiness(s, "passed")).toEqual({ ready: true, head });
  });

  it("allows GitHub unstable only after required policy and assessment, and rejects feature bases", () => {
    const s = snapshot();
    const live = { ...s.pr, mergeable: true, mergeable_state: "unstable" };
    expect(liveMergeReadiness(live, head)).toEqual({ ready: true, head });
    expect(liveMergeReadiness({ ...live, reviewDecision: "REVIEW_REQUIRED" }, head).ready).toBe(false);
    expect(liveMergeReadiness({ ...live, reviewDecision: "REVIEW_REQUIRED" }, head, {
      automatedReviewSettled: true,
      reviews: [{ user: { login: "pullfrog[bot]", type: "Bot" }, state: "CHANGES_REQUESTED" }],
    }).ready).toBe(false);
    expect(liveMergeReadiness({ ...live, reviewDecision: "CHANGES_REQUESTED" }, head, {
      automatedReviewSettled: true,
      reviews: [{ user: { login: "pullfrog[bot]", type: "Bot" }, state: "CHANGES_REQUESTED" }],
    }).ready).toBe(true);
    expect(liveMergeReadiness({ ...live, reviewDecision: "CHANGES_REQUESTED" }, head, {
      automatedReviewSettled: true,
      reviews: [{ user: { login: "maintainer", type: "User" }, state: "CHANGES_REQUESTED" }],
    }).ready).toBe(false);
    expect(liveMergeReadiness({ ...live, mergeable: false }, head).ready).toBe(false);
    expect(liveMergeReadiness({ ...live, base: { ...live.base, ref: "feature" } }, head).ready).toBe(false);
  });
});

describe("Babysitter stacked PR preservation", () => {
  it("keeps parent branches with open children when GitHub automatically deletes merged branches", () => {
    const s = snapshot();
    const children = [{ state: "open", base: { ref: "fix" }, head: { ref: "child" } }];
    expect(directMergeBranchSafety({ delete_branch_on_merge: true }, s.pr, children)).toContain("open child");
    expect(directMergeBranchSafety({ delete_branch_on_merge: false }, s.pr, children)).toBe(true);
    expect(directMergeBranchSafety({}, s.pr, children)).toContain("unavailable");
    expect(children[0]!.base.ref).toBe("fix");
  });

  it("retargets only after the parent has landed on another branch", () => {
    const s = snapshot();
    s.pr!.base!.ref = "parent";
    s.pr!.base!.repo!.owner = { login: "acme" };
    const parent = { head: { ref: "parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" }, state: "closed", merged_at: "2026-10-01" };
    expect(stackRetargetBase(s.pr!, [parent])).toBe("main");
    expect(stackRetargetBase(s.pr!, [{ ...parent, state: "open" }])).toBeUndefined();
    expect(stackRetargetBase(s.pr!, [{ ...parent, base: { ref: "feature" } }])).toBe("feature");
  });

  it("folds only into the one open pull request whose same-repository branch is the base", () => {
    const s = snapshot();
    s.pr!.base!.ref = "parent";
    const parent = { number: 7, state: "open", head: { ref: "parent", repo: { full_name: "acme/app" } }, base: { ref: "main" } };
    expect(foldParent(s.pr, [parent])).toEqual({ number: 7, branch: "parent" });
    expect(foldParent(s.pr, [])).toBeUndefined();
    expect(foldParent(s.pr, [{ ...parent, state: "closed" }])).toBeUndefined();
    expect(foldParent(s.pr, [parent, { ...parent, number: 8 }])).toBeUndefined();
    expect(foldParent(s.pr, [{ ...parent, head: { ref: "parent", repo: { full_name: "someone/app" } } }])).toBeUndefined();
    expect(foldParent({ ...s.pr, head: { ...s.pr!.head, repo: { full_name: "someone/app" } } }, [parent])).toBeUndefined();
    expect(foldParent({ ...s.pr, base: { ...s.pr!.base, ref: "main" } }, [{ ...parent, head: { ref: "main", repo: { full_name: "acme/app" } } }])).toBeUndefined();
  });

  it("keeps a renamed repository's own branches out of the fork path", () => {
    const pr = { head: { ref: "fix", repo: { id: 1, full_name: "onmax/fleetrc" } }, base: { ref: "main", repo: { id: 1, full_name: "onmax/fleetrc" } } };
    expect(isForkHead(pr, "onmax/skillfleet")).toBe(false);
    expect(sameRepositoryBranches(pr, "onmax/skillfleet")).toEqual({ head: "fix", base: "main" });
    const byName = { head: { ref: "fix", repo: { full_name: "onmax/fleetrc" } }, base: { ref: "main", repo: { full_name: "onmax/fleetrc" } } };
    expect(isForkHead(byName, "onmax/skillfleet")).toBe(false);
    const fork = { head: { ref: "fix", repo: { id: 2, full_name: "someone/fleetrc" } }, base: { ref: "main", repo: { id: 1, full_name: "onmax/fleetrc" } } };
    expect(isForkHead(fork, "onmax/fleetrc")).toBe(true);
    expect(sameRepositoryBranches(fork, "onmax/fleetrc")).toBeUndefined();
    expect(isForkHead({ head: { ref: "fix", repo: { full_name: "someone/app" } } }, "acme/app")).toBe(true);
    expect(isForkHead({ head: { ref: "fix", repo: { full_name: "acme/app" } } }, "acme/app")).toBe(false);
  });

  it("folds with a merge commit unless the repository disallows it", () => {
    expect(foldMethod("squash", { allow_merge_commit: true })).toBe("merge");
    expect(foldMethod("rebase", {})).toBe("merge");
    expect(foldMethod("squash", { allow_merge_commit: false })).toBe("squash");
  });

  it("accepts the verified parent branch as a fold target only", () => {
    const s = snapshot();
    const live = { ...s.pr, base: { ...s.pr!.base, ref: "parent" }, mergeable: true, mergeable_state: "clean" };
    expect(liveMergeReadiness(live, head)).toEqual({ ready: false, reason: "base parent is not the default branch" });
    expect(liveMergeReadiness(live, head, { foldInto: "parent" })).toEqual({ ready: true, head });
    expect(liveMergeReadiness(live, head, { foldInto: "other" }).ready).toBe(false);
  });

  it("validates merge.foldStacks and turns it on by default", () => {
    expect(resolveBabysitterMerge("direct")).toMatchObject({ foldStacks: true });
    expect(resolveBabysitterMerge({ strategy: "direct", foldStacks: false })).toMatchObject({ foldStacks: false });
    expect(() => resolveBabysitterMerge({ strategy: "direct", foldStacks: "yes" })).toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_OPTION_INVALID" }));
  });
});

describe("Babysitter approved-if-outside merge gate", () => {
  const merge = resolveBabysitterMerge({ strategy: "direct", ready: "approved-if-outside" });
  const ready = (s: Snapshot, writers?: ReadonlySet<string>) => {
    if (merge.mode !== "direct" || !merge.ready) throw new Error("expected a direct merge with a ready gate");
    return merge.ready({ repository: s.repository, number: s.number, head, snapshot: s, requiredChecks: "passed", writers });
  };
  const outside = (association: string | undefined = "CONTRIBUTOR") => {
    const s = snapshot();
    s.pr = { ...s.pr!, user: { login: "outsider" }, author_association: association };
    return s;
  };
  let at = 0;
  const review = (login: string, state: string, commit = head, association = "MEMBER") =>
    ({ id: ++at, user: { login }, state, commit_id: commit, author_association: association, submitted_at: `2026-11-12T10:00:${String(at).padStart(2, "0")}Z` });

  it("merges a PR from an author with write access without a review", async () => {
    for (const association of ["OWNER", "MEMBER", "COLLABORATOR", "member"]) {
      const s = snapshot();
      s.pr = { ...s.pr!, author_association: association };
      expect(await ready(s)).toBe(true);
    }
  });

  it("holds a PR from an author without write access until a maintainer approves its head", async () => {
    for (const association of ["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "NONE", undefined]) {
      expect(await ready(outside(association))).toBe("a maintainer's approval of aaaaaaa");
    }
    const s = outside();
    s.reviews.a = review("maintainer", "APPROVED");
    expect(await ready(s)).toBe(true);
  });

  it("needs a new approval after a push", async () => {
    const s = outside();
    s.reviews.a = review("maintainer", "APPROVED", "b".repeat(40));
    expect(await ready(s)).toBe("a maintainer's approval of aaaaaaa");
  });

  it("carries an approval over to heads the host built on the approved commit, and not past someone else's push", async () => {
    const approved = "b".repeat(40), repaired = "c".repeat(40);
    const s = outside();
    s.reviews.a = review("maintainer", "APPROVED", approved);
    s.hostHeads = [{ head: repaired, parent: approved }, { head, parent: repaired }];
    expect(await ready(s)).toBe(true);
    s.hostHeads = [{ head: repaired, parent: approved }];
    expect(await ready(s)).toBe("a maintainer's approval of aaaaaaa");
    s.hostHeads = [{ head, parent: repaired }, { head: repaired, parent: head }];
    expect(await ready(s)).toBe("a maintainer's approval of aaaaaaa");
  });

  it("counts only the reviewers whose write permission the host verified", async () => {
    const s = outside();
    s.reviews.a = review("reader", "APPROVED");
    expect(await ready(s, new Set())).toBe("a maintainer's approval of aaaaaaa");
    expect(await ready(s, new Set(["reader"]))).toBe(true);
    s.reviews.b = review("writer", "APPROVED");
    s.reviews.c = review("reader", "CHANGES_REQUESTED");
    expect(await ready(s, new Set(["writer"]))).toBe(true);
  });

  it("ignores approvals from reviewers without write access, deleted reviews and pending ones", async () => {
    const s = outside();
    s.reviews.a = review("friend", "APPROVED", head, "CONTRIBUTOR");
    s.reviews.b = { ...review("maintainer", "APPROVED"), deleted: true };
    s.reviews.c = review("maintainer", "PENDING");
    expect(await ready(s)).toBe("a maintainer's approval of aaaaaaa");
  });

  it("keeps an approval standing through later comments and dismissed reviews", async () => {
    const s = outside();
    s.reviews.a = review("maintainer", "APPROVED");
    s.reviews.b = review("maintainer", "COMMENTED");
    s.reviews.c = review("maintainer", "DISMISSED");
    expect(await ready(s)).toBe(true);
  });

  it("blocks while any maintainer's latest decisive review requests changes", async () => {
    const s = outside();
    s.reviews.a = review("alice", "APPROVED");
    s.reviews.b = review("Bob", "CHANGES_REQUESTED", "b".repeat(40), "COLLABORATOR");
    expect(await ready(s)).toBe("a maintainer's approval of aaaaaaa: bob requested changes");
    s.reviews.c = review("bob", "APPROVED", head, "COLLABORATOR");
    expect(await ready(s)).toBe(true);
    s.reviews.d = review("alice", "CHANGES_REQUESTED");
    expect(await ready(s)).toBe("a maintainer's approval of aaaaaaa: alice requested changes");
  });

  it("orders reviews by submission time, not by key", async () => {
    const s = outside();
    s.reviews.z = { ...review("maintainer", "CHANGES_REQUESTED"), submitted_at: "2026-11-12T09:00:00Z" };
    s.reviews.a = { ...review("maintainer", "APPROVED"), submitted_at: "2026-11-12T11:00:00Z" };
    expect(await ready(s)).toBe(true);
  });

  it("reads GraphQL-shaped reviews and authors", async () => {
    const s = snapshot();
    s.pr = { ...s.pr!, user: undefined, author: { login: "outsider" }, authorAssociation: "NONE" };
    s.reviews.a = { author: { login: "maintainer" }, authorAssociation: "OWNER", state: "APPROVED", commit: { oid: head }, submittedAt: "2026-11-12T10:00:00Z" };
    expect(await ready(s)).toBe(true);
  });

  it("merges a trusted bot's PR without an approval, and holds a user of the same name", async () => {
    const trusted = resolveBabysitterMerge({ strategy: "direct", trustedAuthors: ["Renovate[bot]", "octocat"] });
    if (trusted.mode !== "direct" || !trusted.ready) throw new Error("expected a direct merge with a ready gate");
    const gate = (user: Record<string, string>) => {
      const s = outside("CONTRIBUTOR");
      s.pr = { ...s.pr!, user };
      return trusted.ready!({ repository: s.repository, number: s.number, head, snapshot: s, requiredChecks: "passed" });
    };
    expect(await gate({ login: "renovate[bot]", type: "Bot" })).toBe(true);
    expect(await gate({ login: "renovate", __typename: "Bot" })).toBe(true);
    expect(await gate({ login: "OctoCat", type: "User" })).toBe(true);
    expect(await gate({ login: "renovate", type: "User" })).toBe("a maintainer's approval of aaaaaaa");
    expect(await gate({ login: "octocat[bot]", type: "Bot" })).toBe("a maintainer's approval of aaaaaaa");
    expect(await gate({ login: "dependabot[bot]", type: "Bot" })).toBe("a maintainer's approval of aaaaaaa");
    expect(await ready(outside("NONE"))).toBe("a maintainer's approval of aaaaaaa");
  });

  it("rejects trustedAuthors that are not logins or that come with a ready callback", () => {
    expect(() => resolveBabysitterMerge({ strategy: "direct", trustedAuthors: [" "] })).toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_OPTION_INVALID" }));
    expect(() => resolveBabysitterMerge({ strategy: "direct", trustedAuthors: "renovate[bot]" })).toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_OPTION_INVALID" }));
    expect(() => resolveBabysitterMerge({ strategy: "direct", ready: () => true, trustedAuthors: ["renovate[bot]"] })).toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_OPTION_INVALID" }));
    expect(resolveBabysitterMerge({ strategy: "direct", trustedAuthors: [] })).toEqual({ mode: "direct", method: "squash", ready: approvedIfOutside, foldStacks: true });
  });

  it("keeps the callback form and rejects other ready values", () => {
    const callback = () => true as const;
    expect(resolveBabysitterMerge({ strategy: "direct", ready: callback })).toEqual({ mode: "direct", method: "squash", ready: callback, foldStacks: true });
    expect(() => resolveBabysitterMerge({ strategy: "direct", ready: "approved" })).toThrow('Babysitter merge.ready must be a function or "approved-if-outside".');
  });
});

describe("runsOnPush", () => {
  it.each([
    ["on: push", true],
    ["on: [pull_request, create]", true],
    ["on: workflow_call", true],
    ["on:\n  workflow_call:\n  push:\n    branches: [main]", true],
    ["on: pull_request", false],
    ["on:\n  schedule:\n    - cron: '0 0 * * *'", false],
    ["on:\n  push:\n", true],
    ["on:\n  push:\n    branches: [main]", false],
    ["on:\n  push:\n    branches: ['**']\n    tags: ['!**']", true],
    ["on:\n  push:\n    branches: ['preview/*']", true],
    ["on:\n  push:\n    branches: ['*']", false],
    ["on:\n  push:\n    branches: ['**', '!preview/**']", false],
    ["on:\n  push:\n    branches-ignore: [main]", true],
    ["on:\n  push:\n    branches-ignore: ['preview/**']", false],
    ["on:\n  push:\n    tags: ['v*']", false],
    ["on:\n  push:\n    branches: ['pre[v]iew/**']", true],
    ["on:\n  pull_request:\n  create:", true],
    ["on: [", true],
  ] as const)("%j starts on a push of preview/pr-12: %s", (workflow, expected) => {
    expect(runsOnPush(workflow, "preview/pr-12")).toBe(expected);
  });
});
