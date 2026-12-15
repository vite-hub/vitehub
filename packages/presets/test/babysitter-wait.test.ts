import { describe, expect, it, vi } from "vitest";
import { diagnosedWait, recheckDiagnosis } from "../src/babysitter/ci-diagnosis.ts";
import { PullRequestInbox, type Snapshot } from "../src/babysitter/inbox/store.ts";
import { checksStillRunning, conflictOnlyBlockers, createCheckWait, dailyPassExemption, failureKeys, hasPendingChecks, pushCause, reviewCheckRunning, reviewPushBudgetWork, shouldKeepWaiting, wakeReasons, type BabysitterWaitPolicy } from "../src/babysitter/wait.ts";
import { feedbackFingerprints, snapshotCheckEvidence } from "../src/babysitter/merge.ts";
import { stackRetargetBase } from "../src/babysitter/stack.ts";
import { evaluateGitHubRequiredChecks } from "../src/github/required-checks.ts";

const repository = "acme/app";
const head = "a".repeat(40);
const policy: BabysitterWaitPolicy = { workerAuthors: new Set(["repair-bot[bot]"]), pendingReviewChecks: new Set(["review-bot"]), wakeWhenReady: false, noFindingsReviews: ["> ✅ No new issues found."] };

async function parked(update: (snapshot: Snapshot) => void = () => {}): Promise<Snapshot> {
  const inbox = new PullRequestInbox({ path: ":memory:", repositories: [repository] });
  try {
    await inbox.seed(repository, { number: 7, state: "open", user: { login: "dev" }, head: { sha: head, ref: "fix" }, base: { ref: "main" }, updated_at: "2026-10-01T00:00:00Z" });
    const snapshot = structuredClone((await inbox.claim(1))[0]!.snapshot);
    snapshot.threadsHydrated = true;
    snapshot.checks = { "check_run:1": { id: 1, name: "lint", head_sha: head, status: "completed", conclusion: "failure", app: { id: 5 } } };
    snapshot.wait = { headSha: head, ...createCheckWait(snapshot, policy) };
    update(snapshot);
    return snapshot;
  } finally { await inbox.close(); }
}

describe("Babysitter check waits", () => {
  it("keeps waiting for known failures and pending checks", async () => {
    expect(shouldKeepWaiting(await parked(), "failed", policy)).toBe(true);
    expect(shouldKeepWaiting(await parked(), "pending", policy)).toBe(true);
    expect(shouldKeepWaiting(await parked(), "unknown", policy)).toBe(true);
  });

  it("wakes for new feedback, a new failure, a conflict, or an unresolved thread", async () => {
    const comment = { id: 9, body: "Please fix", user: { login: "reviewer" } };
    expect(shouldKeepWaiting(await parked(s => { s.comments["9"] = comment }), "pending", policy)).toBe(false);
    expect(shouldKeepWaiting(await parked(s => { s.checks["check_run:2"] = { id: 2, name: "test", head_sha: head, status: "completed", conclusion: "failure", app: { id: 5 } } }), "failed", policy)).toBe(false);
    expect(shouldKeepWaiting(await parked(s => { s.pr!.mergeable_state = "dirty" }), "pending", policy)).toBe(false);
    expect(shouldKeepWaiting(await parked(s => { s.threads = [{ id: "T1", isResolved: false, comments: [] }] }), "pending", policy)).toBe(false);
  });

  it("names every reason a parked PR wakes", async () => {
    expect(wakeReasons(await parked(), "pending", policy)).toEqual([]);
    const snapshot = await parked(s => {
      s.comments["9"] = { id: 9, body: "Please fix", user: { login: "reviewer" } };
      s.threads = [{ id: "T1", isResolved: false, comments: [] }];
      s.pr!.mergeable_state = "dirty";
      s.checks["check_run:2"] = { id: 2, name: "test", head_sha: head, status: "completed", conclusion: "failure", app: { id: 5 } };
    });
    expect(wakeReasons(snapshot, "failed", policy)).toEqual(["feedback-changed", "merge-conflict", "unresolved-thread", "new-failure"]);
    expect(wakeReasons(await parked(), "passed", { ...policy, wakeWhenReady: true })).toEqual(["ready-to-merge"]);
    expect(wakeReasons(await parked(s => { delete s.wait }), "pending", policy)).toEqual(["no-wait"]);
  });

  it("ignores feedback from the worker's own identity", async () => {
    const own = { id: 10, body: "Repair pushed", user: { login: "repair-bot[bot]" } };
    expect(shouldKeepWaiting(await parked(s => { s.comments["10"] = own }), "pending", policy)).toBe(true);
  });

  it("keeps waiting through an empty review and its no-findings verdict", async () => {
    const review = { id: 11, state: "COMMENTED", body: "", user: { login: "review-bot[bot]" } };
    expect(shouldKeepWaiting(await parked(s => { s.reviews["11"] = review }), "pending", policy)).toBe(true);
    const verdict = { ...review, body: "> ✅ No new issues found.\n\n**Reviewed changes**\n\nOne commit." };
    expect(shouldKeepWaiting(await parked(s => { s.reviews["11"] = verdict }), "pending", policy)).toBe(true);
    expect(shouldKeepWaiting(await parked(s => { s.reviews["11"] = verdict }), "pending", { ...policy, noFindingsReviews: [] })).toBe(false);
  });

  it("wakes for reviews that report findings or request changes", async () => {
    for (const review of [
      { id: 12, state: "COMMENTED", body: "> [!IMPORTANT]\n> This PR leaves two lifecycle gaps.", user: { login: "review-bot[bot]" } },
      { id: 13, state: "CHANGES_REQUESTED", body: "", user: { login: "dev" } },
      { id: 14, state: "COMMENTED", body: "Please split this module. > ✅ No new issues found.", user: { login: "reviewer" } },
    ]) {
      expect(shouldKeepWaiting(await parked(s => { s.reviews[String(review.id)] = review }), "pending", policy)).toBe(false);
    }
  });

  it("wakes a ready PR only when the host can merge it", async () => {
    expect(shouldKeepWaiting(await parked(), "passed", policy)).toBe(true);
    expect(shouldKeepWaiting(await parked(), "passed", { ...policy, wakeWhenReady: true })).toBe(false);
  });

  it("waits while a configured review check runs", async () => {
    const reviewing = (status: string) => parked(s => { s.checks["check_run:3"] = { id: 3, name: "review-bot", head_sha: head, status, app: { id: 6 } } });
    expect(shouldKeepWaiting(await reviewing("in_progress"), "passed", { ...policy, wakeWhenReady: true })).toBe(true);
    expect(shouldKeepWaiting(await reviewing("completed"), "passed", { ...policy, wakeWhenReady: true })).toBe(false);
  });

  it("keeps a pushed-head wait until that head's synchronize event arrives", async () => {
    expect(shouldKeepWaiting(await parked(s => { s.wait = { ...s.wait!, headSha: "b".repeat(40) } }), "unknown", policy)).toBe(true);
  });

  it("infers waits from check evidence rather than result prose", async () => {
    expect(hasPendingChecks(await parked(), policy)).toBe(false);
    expect(hasPendingChecks(await parked(s => { s.checks["queued"] = { id: 8, name: "test", status: "queued", head_sha: head, app: { id: 5 } } }), policy)).toBe(true);
  });
  it.each(["failure", "in_progress"])("ignores superseded %s runs when recording and waking waits", async state => {
    const snapshot = await parked(s => {
      s.checks = {};
      s.wait = { headSha: head, ...createCheckWait(s, policy) };
      s.checks.old = { id: 1, name: "lint", head_sha: head, status: state === "failure" ? "completed" : state, conclusion: state === "failure" ? state : null, app: { id: 5 } };
      s.checks.new = { id: 2, name: "lint", head_sha: head, status: "completed", conclusion: "success", app: { id: 5 } };
    });
    expect(createCheckWait(snapshot, policy).knownFailures).toEqual([]);
    expect(hasPendingChecks(snapshot, policy)).toBe(false);
    expect(wakeReasons(snapshot, "pending", policy)).toEqual([]);
    snapshot.wait!.defer = "checks";
    expect(wakeReasons(snapshot, "pending", policy)).toEqual(["gates-settled"]);
    expect(wakeReasons(snapshot, "passed", policy)).toEqual(["gates-settled"]);
  });

  it("holds reproduced manual blockers through green checks and existing threads", async () => {
    const snapshot = await parked(s => { s.threads = [{ id: "T1", isResolved: false, comments: [] }]; });
    const checkWait = createCheckWait(snapshot, policy);
    snapshot.wait = { headSha: head, ...checkWait, kind: "external", reason: "Credential denied; maintainer must restore service access" };
    expect(wakeReasons(snapshot, "passed", { ...policy, wakeWhenReady: true })).toEqual([]);
    snapshot.checks["new"] = { id: 55, name: "optional", status: "completed", conclusion: "failure", head_sha: head, app: { id: 5 } };
    expect(wakeReasons(snapshot, "failed", policy)).toEqual([]);
    snapshot.comments["manual"] = { id: 56, body: "Service access restored, please retry", user: { login: "dev" } };
    expect(wakeReasons(snapshot, "passed", policy)).toEqual(["feedback-changed"]);
  });
  it("holds a deferred pass while checks run, then wakes once they settle", async () => {
    const deferred = (update: (snapshot: Snapshot) => void = () => {}) => parked(s => {
      s.checks = { "check_run:1": { id: 1, name: "lint", head_sha: head, status: "in_progress", app: { id: 5 } } };
      s.wait = { headSha: head, ...createCheckWait(s, policy), defer: "checks" };
      update(s);
    });
    const feedback = (s: Snapshot) => { s.comments["9"] = { id: 9, body: "Please fix", user: { login: "reviewer" } } };
    const settled = (s: Snapshot) => { s.checks["check_run:1"] = { id: 1, name: "lint", head_sha: head, status: "completed", conclusion: "success", app: { id: 5 } } };
    const failed = (s: Snapshot) => { s.checks["check_run:2"] = { id: 2, name: "test", head_sha: head, status: "completed", conclusion: "failure", app: { id: 5 } } };
    expect(wakeReasons(await deferred(feedback), "pending", policy)).toEqual([]);
    expect(wakeReasons(await deferred(s => { settled(s); s.checks["check_run:3"] = { id: 3, name: "review-bot", head_sha: head, status: "in_progress", app: { id: 6 } } }), "passed", policy)).toEqual([]);
    expect(wakeReasons(await deferred(s => { s.pr!.mergeable_state = "dirty" }), "pending", policy)).toEqual(["merge-conflict"]);
    expect(wakeReasons(await deferred(failed), "pending", policy)).toEqual([]);
    expect(wakeReasons(await deferred(s => { failed(s); settled(s) }), "failed", policy)).toEqual(["new-failure"]);
    expect(wakeReasons(await deferred(s => { feedback(s); settled(s) }), "passed", policy)).toEqual(["gates-settled"]);
    expect(wakeReasons(await deferred(settled), "unknown", policy)).toEqual(["gates-settled"]);
  });

  it("treats a GitHub Actions check run that runs for eight hours as stuck, and others after half an hour", async () => {
    const now = Date.parse("2026-10-18T12:00:00Z");
    const running = (startedAt: string, app = { id: 15368, slug: "github-actions" }) => parked(s => {
      s.checks = { "check_run:1": { id: 1, name: "ci", head_sha: head, status: "in_progress", started_at: startedAt, app } };
    });
    expect(checksStillRunning(await running("2026-10-18T11:29:00Z"), now)).toBe(true);
    expect(checksStillRunning(await running("2026-10-18T03:59:00Z"), now)).toBe(false);
    expect(checksStillRunning(await running("2026-10-18T11:45:00Z", { id: 5, slug: "cloudflare-workers-and-pages" }), now)).toBe(true);
    expect(checksStillRunning(await running("2026-10-18T11:29:00Z", { id: 5, slug: "cloudflare-workers-and-pages" }), now)).toBe(false);
    expect(checksStillRunning(await parked(s => { s.checks = { "check_run:1": { id: 1, name: "ci", head_sha: head, status: "queued", app: { id: 5 } } } }), now)).toBe(true);
    expect(checksStillRunning(await parked(), now)).toBe(false);
  });

  it("keeps waiting for a check run that waits up to a day for a runner", async () => {
    const now = Date.parse("2026-11-07T10:00:00Z");
    const queued = (status: string, startedAt: string) => parked(s => {
      s.checks = { "check_run:1": { id: 1, name: "package tests (agent 1/3)", head_sha: head, status, started_at: startedAt, app: { id: 15368, slug: "github-actions" } } };
    });
    expect(checksStillRunning(await queued("queued", "2026-11-07T08:41:29Z"), now)).toBe(true);
    expect(checksStillRunning(await queued("waiting", "2026-11-07T07:00:00Z"), now)).toBe(true);
    expect(checksStillRunning(await queued("queued", "2026-11-06T09:59:00Z"), now)).toBe(false);
    expect(checksStillRunning(await parked(s => { s.checks = {}; s.statuses = { preview: { id: 1, sha: head, context: "preview", state: "pending", created_at: "2026-11-07T09:29:00Z" } } }), now)).toBe(false);
  });

  it("ignores an abandoned earlier run of a review check", async () => {
    const review = (id: number, status: string) => ({ id, name: "review-bot", head_sha: head, status, app: { id: 6 } });
    const snapshot = await parked(s => { s.checks["check_run:3"] = review(3, "in_progress"); s.checks["check_run:4"] = review(4, "completed") });
    expect(reviewCheckRunning(snapshot, policy)).toBe(false);
    expect(wakeReasons(snapshot, "passed", { ...policy, wakeWhenReady: true })).toEqual(["ready-to-merge"]);
    snapshot.checks["check_run:5"] = review(5, "queued");
    expect(reviewCheckRunning(snapshot, policy)).toBe(true);
  });

  it("does not wake for configured feedback authors", async () => {
    const preview = { id: 15, body: "Preview deployed", user: { login: "preview[bot]" } };
    const ignoring = { ...policy, ignoreFeedbackAuthors: new Set(["preview[bot]"]) };
    expect(wakeReasons(await parked(s => { s.comments["15"] = preview }), "pending", policy)).toEqual(["feedback-changed"]);
    const snapshot = await parked();
    snapshot.wait = { headSha: head, ...createCheckWait(snapshot, ignoring) };
    snapshot.comments["15"] = preview;
    expect(wakeReasons(snapshot, "pending", ignoring)).toEqual([]);
    snapshot.reviews["16"] = { ...preview, id: 16, state: "CHANGES_REQUESTED" };
    expect(wakeReasons(snapshot, "pending", ignoring)).toEqual(["feedback-changed"]);
  });

  it("matches configured feedback authors in either bot spelling", async () => {
    const ignoring = { ...policy, ignoreFeedbackAuthors: new Set(["preview[bot]"]) };
    const snapshot = await parked();
    snapshot.wait = { headSha: head, ...createCheckWait(snapshot, ignoring) };
    snapshot.comments["15"] = { id: 15, body: "Preview deployed", author: { login: "Preview", __typename: "Bot" } };
    expect(wakeReasons(snapshot, "pending", ignoring)).toEqual([]);
  });

  it("holds an external dependency through an unrelated green PR check", async () => {
    expect(wakeReasons(await parked(s => { s.wait!.wake = { kind: "checks", repository, headSha: "b".repeat(40) }; s.wait!.reason = "base CI"; }), "passed", { ...policy, wakeWhenReady: true })).toEqual([]);
  });
});

describe("Babysitter review push budget", () => {
  const budget: BabysitterWaitPolicy = { ...policy, reviewPushBudget: 2 };
  const bot = { login: "pullfrog[bot]", type: "Bot" };
  const spent = (update: (snapshot: Snapshot) => void = () => {}, count = 2) => parked(s => {
    s.reviewPushBudget = { count, heads: [head] };
    s.wait = { headSha: head, ...createCheckWait(s, budget) };
    update(s);
  });

  it("stops waking for automated review feedback and review-check failures", async () => {
    expect(wakeReasons(await spent(s => { s.comments["20"] = { id: 20, body: "Consider renaming this.", user: bot } }), "pending", budget)).toEqual([]);
    expect(wakeReasons(await spent(s => { s.reviews["21"] = { id: 21, state: "CHANGES_REQUESTED", body: "Rename it.", user: bot } }), "pending", budget)).toEqual([]);
    expect(wakeReasons(await spent(s => { s.checks["check_run:3"] = { id: 3, name: "review-bot", head_sha: head, status: "completed", conclusion: "failure", app: { id: 6 } } }), "pending", budget)).toEqual([]);
    expect(wakeReasons(await spent(s => { s.threads = [{ id: "T2", isResolved: false, comments: [{ id: 22, body: "Nit", author: { login: "pullfrog", __typename: "Bot" } }] }] }), "pending", budget)).toEqual([]);
  });

  it("keeps waking for a person, a conflict, a required failure and work before the budget is spent", async () => {
    expect(wakeReasons(await spent(s => { s.comments["20"] = { id: 20, body: "Consider renaming this.", user: bot } }, 1), "pending", budget)).toEqual(["feedback-changed"]);
    expect(wakeReasons(await spent(s => { s.comments["23"] = { id: 23, body: "Please rename it.", user: { login: "maintainer", type: "User" } } }), "pending", budget)).toEqual(["feedback-changed"]);
    expect(wakeReasons(await spent(s => { s.pr!.mergeable_state = "dirty" }), "pending", budget)).toEqual(["merge-conflict"]);
    expect(wakeReasons(await spent(s => { s.checks["check_run:2"] = { id: 2, name: "test", head_sha: head, status: "completed", conclusion: "failure", app: { id: 5 } } }), "failed", budget)).toEqual(["new-failure"]);
    expect(wakeReasons(await spent(s => { s.threads = [{ id: "T3", isResolved: false, comments: [{ id: 24, body: "Why?", author: { login: "maintainer", __typename: "User" } }] }] }), "pending", budget)).toEqual(["feedback-changed", "unresolved-thread"]);
    expect(wakeReasons(await spent(), "passed", { ...budget, wakeWhenReady: true })).toEqual(["ready-to-merge"]);
  });

  it("keeps waking for a bot finding its reviewer labeled P0 or P1 until twice the budget", async () => {
    const codex = "**<sub><sub>![P1 Badge](https://img.shields.io/badge/P1-orange?style=flat)</sub></sub>  Keep the MAIL_KEY**";
    const pullfrog = "**P0 · Class: admin role before ownership is verified.**";
    expect(wakeReasons(await spent(s => { s.comments["20"] = { id: 20, body: codex, user: bot } }), "pending", budget)).toEqual(["feedback-changed"]);
    expect(wakeReasons(await spent(s => { s.reviewComments["21"] = { id: 21, body: pullfrog, user: bot } }), "pending", budget)).toEqual(["feedback-changed"]);
    expect(wakeReasons(await spent(s => { s.comments["20"] = { id: 20, body: "**P2 · Class: alias call sites.**", user: bot } }), "pending", budget)).toEqual([]);
    expect(wakeReasons(await spent(s => { s.comments["20"] = { id: 20, body: codex, user: bot } }, 4), "pending", budget)).toEqual([]);
  });

  it("ends a check deferral without a review-check failure counting as new", async () => {
    const deferred = await spent(s => {
      s.wait = { ...s.wait!, defer: "checks" };
      s.checks["check_run:3"] = { id: 3, name: "review-bot", head_sha: head, status: "completed", conclusion: "failure", app: { id: 6 } };
    });
    expect(wakeReasons(deferred, "pending", budget)).toEqual(["gates-settled"]);
  });

  it("stops holding a pass or a deferral for a running review once the budget is spent", async () => {
    const now = Date.now();
    const review = { id: 3, name: "review-bot", head_sha: head, status: "queued", started_at: new Date(now - 5 * 60_000).toISOString(), app: { id: 6 } };
    const running = (count: number) => spent(s => { s.checks = { "check_run:3": review }; s.wait = { ...s.wait!, defer: "checks", knownFailures: [] } }, count);
    expect(reviewCheckRunning(await running(1), budget)).toBe(true);
    expect(reviewCheckRunning(await running(2), budget)).toBe(false);
    expect(checksStillRunning(await running(1), now, budget)).toBe(true);
    expect(checksStillRunning(await running(2), now, budget)).toBe(false);
    expect(checksStillRunning(await running(2), now)).toBe(true);
    expect(wakeReasons(await running(1), "passed", budget)).toEqual([]);
    expect(wakeReasons(await running(2), "passed", budget)).toEqual(["gates-settled"]);
    const ci = await spent(s => { s.checks = { "check_run:3": review, "check_run:4": { ...review, id: 4, name: "ci" } }; s.wait = { ...s.wait!, defer: "checks", knownFailures: [] } });
    expect(checksStillRunning(ci, now, budget)).toBe(true);
  });

  it("stops waking for an assessed bot-only thread with ignoreAssessedBotThreads", async () => {
    const thread = { id: "T2", isResolved: false, comments: [{ id: 22, body: "Nit", author: { login: "pullfrog", __typename: "Bot" } }] };
    const open = await parked(s => { s.checks = {}; s.threads = [thread]; s.wait = { headSha: head, ...createCheckWait(s, policy) } });
    expect(wakeReasons(open, "pending", policy)).toEqual(["unresolved-thread"]);
    expect(wakeReasons(open, "pending", { ...policy, ignoreAssessedBotThreads: true })).toEqual([]);
    expect(wakeReasons(open, "pending", { ...policy, heldThreads: new Set(["T2"]) })).toEqual([]);
    const person = await parked(s => { s.checks = {}; s.threads = [{ ...thread, comments: [...thread.comments, { id: 23, body: "Why?", author: { login: "maintainer", __typename: "User" } }] }]; s.wait = { headSha: head, ...createCheckWait(s, policy) } });
    expect(wakeReasons(person, "pending", { ...policy, ignoreAssessedBotThreads: true })).toEqual(["unresolved-thread"]);
  });

  it("counts a push as review-driven only without a conflict or a failure outside the review checks", async () => {
    const reviewed = await parked(s => { s.checks = { "check_run:3": { id: 3, name: "review-bot", head_sha: head, status: "completed", conclusion: "failure", app: { id: 6 } } } });
    expect(pushCause(reviewed, policy)).toBe("review");
    expect(pushCause(await parked(), policy)).toBe("repair");
    expect(pushCause(await parked(s => { s.checks = {}; s.pr!.mergeable_state = "dirty" }), policy)).toBe("repair");
  });

  it("names the work that still needs a model pass after the budget is spent", async () => {
    const clean = (update: (snapshot: Snapshot) => void = () => {}) => spent(s => { s.checks = {}; update(s) });
    expect(reviewPushBudgetWork(await clean(s => { s.comments["20"] = { id: 20, body: "Nit", user: bot } }), budget, new Set())).toEqual([]);
    expect(reviewPushBudgetWork(await clean(s => { s.pr!.mergeable_state = "dirty" }), budget, new Set())).toEqual(["merge-conflict"]);
    expect(reviewPushBudgetWork(await spent(), budget, new Set())).toEqual(["failed-check"]);
    const human = await clean(s => { s.comments["23"] = { id: 23, body: "Please rename it.", user: { login: "maintainer", type: "User" } } });
    expect(reviewPushBudgetWork(human, budget, new Set())).toEqual(["feedback"]);
    expect(reviewPushBudgetWork(await clean(s => { s.threads = [{ id: "T3", isResolved: false, comments: [{ id: 24, body: "Why?", author: { login: "maintainer", __typename: "User" } }] }] }), budget, new Set())).toEqual(["unresolved-thread"]);
    expect(reviewPushBudgetWork(await clean(s => { s.comments["20"] = { id: 20, body: "**P1 · Class: lost MAIL_KEY.**", user: bot } }), budget, new Set())).toEqual(["feedback"]);
    expect(reviewPushBudgetWork(await clean(s => { s.comments["20"] = { id: 20, body: "**P1 · Class: lost MAIL_KEY.**", user: bot }; s.reviewPushBudget = { count: 4, heads: [head] } }), budget, new Set())).toEqual([]);
    expect(reviewPushBudgetWork(await clean(s => { s.reviewPushBudget = { count: 2, heads: ["b".repeat(40)] } }), budget, new Set())).toEqual(["new-head"]);
  });
});

describe("Babysitter daily pass budget", () => {
  it("exempts a person's feedback, the first required failure on a head, and a conflict on an otherwise ready PR", async () => {
    const clean = (update: (snapshot: Snapshot) => void = () => {}) => parked(s => { s.checks = {}; update(s) });
    expect(dailyPassExemption(await clean(), "pending", undefined)).toBeUndefined();
    expect(dailyPassExemption(await clean(s => { s.humanFeedbackGeneration = 3 }), "passed", { passes: [], human: 2, exemptions: [] })).toBe("human-feedback");
    expect(dailyPassExemption(await clean(s => { s.humanFeedbackGeneration = 3 }), "pending", { passes: [], human: 3, exemptions: [] })).toBeUndefined();
    expect(dailyPassExemption(await clean(), "failed", undefined)).toBe(`required-failure:${head}`);
    expect(dailyPassExemption(await clean(), "failed", { passes: [], exemptions: [`required-failure:${head}`] })).toBeUndefined();
    const conflict = await clean(s => { s.pr!.mergeable_state = "dirty"; s.pr!.base!.sha = "c".repeat(40) });
    expect(dailyPassExemption(conflict, "passed", undefined)).toBe(`conflict:${head}:${"c".repeat(40)}`);
    expect(dailyPassExemption(conflict, "passed", { passes: [], exemptions: [`conflict:${head}:${"c".repeat(40)}`] })).toBeUndefined();
  });

  it("exempts any conflict and one assessment of a green head once per head", async () => {
    const conflicted = await parked(s => { s.pr!.mergeable_state = "dirty"; s.threads = [{ id: "T1", isResolved: false, comments: [] }] });
    expect(dailyPassExemption(conflicted, "pending", undefined)).toBe(`conflict:${head}`);
    expect(dailyPassExemption(conflicted, "pending", { passes: [], exemptions: [`conflict:${head}`] })).toBeUndefined();
    const green = await parked();
    expect(dailyPassExemption(green, "passed", undefined)).toBe(`assessment:${head}`);
    expect(dailyPassExemption(green, "passed", { passes: [], exemptions: [`assessment:${head}`] })).toBeUndefined();
  });

  it("exempts one pass per open push window on a failing head", async () => {
    const failedOnce = { passes: [], exemptions: [`required-failure:${head}`] };
    expect(dailyPassExemption(await parked(), "failed", failedOnce)).toBeUndefined();
    expect(dailyPassExemption(await parked(), "failed", failedOnce, 123)).toBe(`ci-repair:${head}:123`);
    expect(dailyPassExemption(await parked(), "failed", { ...failedOnce, exemptions: [...failedOnce.exemptions, `ci-repair:${head}:123`] }, 123)).toBeUndefined();
  });
});

describe("Babysitter conflict-only repairs", () => {
  const conflicting = (update: (snapshot: Snapshot) => void = () => {}) => parked(s => {
    s.checks = {};
    s.pr!.mergeable_state = "dirty";
    update(s);
  });

  it("needs no model pass when the conflict is the only work", async () => {
    expect(conflictOnlyBlockers(await conflicting(), { state: "passed", inheritedCheckIds: [] }, policy, new Set())).toEqual([]);
    const comment = { id: 9, body: "Please fix", user: { login: "reviewer" } };
    const assessed = await conflicting(s => { s.comments["9"] = comment });
    expect(conflictOnlyBlockers(assessed, { state: "pending", inheritedCheckIds: [] }, policy, new Set(feedbackFingerprints(assessed, policy)))).toEqual([]);
  });

  it("names the work that still needs a model pass", async () => {
    const human = { id: "C1", body: "Rename this", author: { login: "reviewer", __typename: "User" } };
    expect(conflictOnlyBlockers(await conflicting(), { state: "failed", inheritedCheckIds: [] }, policy, new Set())).toEqual(["failed-check"]);
    expect(conflictOnlyBlockers(await conflicting(s => { s.comments["9"] = { id: 9, body: "Please fix", user: { login: "reviewer" } } }), { state: "passed", inheritedCheckIds: [] }, policy, new Set())).toEqual(["feedback"]);
    expect(conflictOnlyBlockers(await conflicting(s => { s.threads = [{ id: "T1", isResolved: false, comments: [human] }] }), { state: "passed", inheritedCheckIds: [] }, policy, new Set())).toEqual(["unresolved-thread"]);
    expect(conflictOnlyBlockers(await conflicting(s => { s.threads = [{ id: "T1", isResolved: false, comments: [human] }] }), { state: "passed", inheritedCheckIds: [] }, { ...policy, heldThreads: new Set(["T1"]) }, new Set())).toEqual([]);
    expect(conflictOnlyBlockers(await conflicting(s => { s.humanFeedbackGeneration = s.generation }), { state: "passed", inheritedCheckIds: [] }, policy, new Set())).toEqual(["human-feedback"]);
    const build = await conflicting(s => {
      s.checks = {
        "check_run:1": { id: 1, name: "lint", head_sha: head, status: "completed", conclusion: "success", app: { id: 5 } },
        "check_run:2": { id: 2, name: "build", head_sha: head, status: "completed", conclusion: "failure", app: { id: 5 } },
      };
    });
    expect(failureKeys(build)).toEqual(["2:failure"]);
    expect(conflictOnlyBlockers(build, { state: "passed", inheritedCheckIds: [] }, policy, new Set())).toEqual(["failed-check"]);
    expect(conflictOnlyBlockers(build, { state: "passed", inheritedCheckIds: [2] }, policy, new Set())).toEqual([]);
    expect(conflictOnlyBlockers(await conflicting(s => { s.attempts = 1 }), { state: "passed", inheritedCheckIds: [] }, policy, new Set())).toEqual(["unfinished-pass"]);
  });
});

describe("Babysitter required checks", () => {
  it("matches a required check bound to an app ID", async () => {
    const snapshot = await parked(s => { s.checks = { "check_run:1": { id: 1, name: "test", head_sha: head, status: "completed", conclusion: "success", app: { id: 5 } } } });
    const policyFor = (appId: number) => ({ repository, branch: "main", status: "known" as const, source: "github-rest-rules-and-protection" as const,
      fetchedAt: "2026-10-01T00:00:00Z", required: [{ context: "test", appId }] });
    expect(evaluateGitHubRequiredChecks(policyFor(5), snapshotCheckEvidence(snapshot)).state).toBe("passed");
    expect(evaluateGitHubRequiredChecks(policyFor(6), snapshotCheckEvidence(snapshot)).state).toBe("pending");
  });
});

describe("Babysitter stacked PRs", () => {
  const pr = { number: 7, base: { ref: "feat/parent", repo: { full_name: repository, default_branch: "main", owner: { login: "acme" } } } };
  const parent = (state: string, merged: boolean, base: string) => ({ state, merged_at: merged ? "2026-10-01T00:00:00Z" : null, head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: base } });
  it("retargets only after the parent merged", () => {
    expect(stackRetargetBase(pr, [parent("closed", true, "main")])).toBe("main");
    expect(stackRetargetBase(pr, [parent("open", false, "main")])).toBeUndefined();
    expect(stackRetargetBase(pr, [parent("closed", false, "main")])).toBeUndefined();
    expect(stackRetargetBase(pr, [parent("closed", true, "feat/grandparent")])).toBe("feat/grandparent");
    expect(stackRetargetBase({ ...pr, base: { ...pr.base, ref: "main" } }, [parent("closed", true, "main")])).toBeUndefined();
  });
});

describe("Public npm tarball waits", () => {
  const url = "https://registry.npmjs.org/example/-/example-0.1.3.tgz";
  const line = `npm error 404 Not Found - GET ${url} - Not found`;
  const result = { disposition: "park", text: line, reviewedHead: head } as const;
  const signal = new AbortController().signal;
  async function evidence(excerpt = line) {
    return await parked(s => {
      s.pr!.base!.sha = "c".repeat(40);
      s.checks["check_run:1"]!.app = { slug: "github-actions" };
      s.checks["check_run:1"]!.html_url = "https://github.com/acme/app/actions/runs/10/job/22";
      s.ciEvidence = [{ status: "available", checkId: 1, jobId: 22, runId: 10, headSha: head, excerpt }];
      s.refresh = false;
    });
  }
  function reads(spec = "^0.1.2", files: unknown[] = []) {
    return vi.fn().mockResolvedValueOnce({ full_name: repository, private: false })
      .mockResolvedValueOnce({ files })
      .mockResolvedValueOnce({ encoding: "base64", content: Buffer.from(`catalog:\n  example: ${spec}`).toString("base64") });
  }
  it.each(["404 Not Found", line.replace("npmjs.org", "npmjs.org.example"), line.replace("https://", "https://user@"),
    line.replace("tgz", "tgz?token=x"), line.replace("/example/", "/@private/example/"), line.replace("/-/example", "/-/different")])
  ("ignores a noncanonical failure in a log even when the pass quotes a registry URL (%s)", async excerpt => {
    const read = reads();
    expect(await diagnosedWait(await evidence(excerpt), result, policy, read, signal)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it("declines private or incomplete evidence, changed inputs and versions outside the base catalog", async () => {
    const snapshot = await evidence();
    for (const read of [vi.fn().mockResolvedValue({ full_name: repository, private: true }), reads("^0.2.0"), reads("^0.1.4"),
      reads(undefined, [{ filename: "src/other", previous_filename: "pkg/package.json" }]), reads(undefined, Array(300).fill({ filename: "src/index.ts" }))]) {
      expect(await diagnosedWait(snapshot, result, policy, read, signal)).toBeUndefined();
    }
    const wait = await diagnosedWait(snapshot, result, policy, reads(), signal);
    expect(wait?.diagnosis).toBeTruthy();
    snapshot.wait = { ...wait!, retryAt: 0 };
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network unavailable"));
    try {
      expect(await recheckDiagnosis(snapshot, policy, vi.fn().mockResolvedValue({ full_name: repository, private: true }), signal)).toEqual({ retryAt: expect.any(Number) });
      expect(fetch).not.toHaveBeenCalled();
      expect(await recheckDiagnosis(snapshot, policy, reads(), signal)).toEqual({ retryAt: expect.any(Number) });
      expect(fetch).toHaveBeenCalledTimes(1);
      snapshot.ciEvidence![0]!.excerpt = "Unexpected assertion failure";
      expect(await recheckDiagnosis(snapshot, policy, reads(), signal)).toBe("changed");
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { fetch.mockRestore(); }
  });
});
