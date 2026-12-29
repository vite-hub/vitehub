/*
 * In-pass code review for the Babysitter. Owns the reviewer instructions, the `codeReview` option
 * check, the worker prompt block that asks a pass to review the commit it leaves with a read-only
 * reviewer subagent, and the `codeReview` field a pass reports. It records the last reviewed head per
 * PR in inbox meta so a later pass on that head skips the review, and tells a direct merge whether the
 * PR's current change had one. A host reviewer receives only the checkout and range the pass owns.
 * Nothing here posts to GitHub.
 */
import { forgeErrorStatus } from "@vite-hub/forge";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import type { BaseFreshnessReader } from "./base-freshness.ts";
import type { Snapshot } from "./inbox/store.ts";

/** In-pass code review: the worker starts a read-only reviewer subagent instead of waiting for a review bot. */
export interface BabysitterCodeReview {
  /** Reviewer rounds one pass may start. Defaults to 3. */
  maxRounds?: number;
  /** Limit review to these owner/repo names. An empty list turns review off. */
  repositories?: readonly string[];
  /** Run the reviewer on the host with its own permissions. The worker calls reviewCommit with no arguments. */
  review?: (request: { cwd: string; base: string; head: string; instructions: string; signal: AbortSignal }) => Promise<string>;
  /** Replaces the built-in reviewer instructions. */
  instructions?: string;
}

export type CodeReviewVerdict = "clean" | "minor" | "blocking";

/** What a pass reports about the reviews it ran. */
export interface BabysitterCodeReviewReport {
  /** Commit the last round reviewed. */
  head: string;
  rounds: number;
  verdict: CodeReviewVerdict;
  /** Findings the last round left open, by severity. */
  findings: { P0: number; P1: number; P2: number };
}

export const defaultCodeReviewRounds = 3;

const sha = /^[a-f0-9]{40,64}$/;
const verdicts: readonly CodeReviewVerdict[] = ["clean", "minor", "blocking"];
const verdictOf = (value: unknown) => verdicts.find(verdict => verdict === value);

/**
 * Reviewer instructions. The review checklist and the P0/P1/P2 severity rules are adapted from the
 * Review and IncrementalReview modes of Pullfrog (https://github.com/pullfrog/pullfrog, MIT License),
 * without its GitHub posting steps.
 */
export const codeReviewInstructions = `You review one pull request for the Babysitter. You only read: do not edit files, commit, push, or post anything to GitHub.

The parent gives you the range to review. In a full review it is \`git diff <base>...<head>\`. In an incremental review it also gives you \`since\` and the findings of the earlier round: read \`git diff <since>..<head>\` first and in full, and read the full range only where the new changes need context.

1. Read the complete diff end to end before anything else; its file list is your coverage checklist.
2. Triage: work out what kind of change this is, which domain it touches, which seams it crosses, which external contracts it depends on and which user-facing surfaces it changes. Read related files, search for callers of changed symbols and read the tests that exercise the touched paths, as much as a confident review needs. When the diff has no behavioral surface at all (doc typos, formatting, lockfile or generated-code regeneration, a mechanical rename), stop and return a clean verdict. Line count is not the signal: a one-line change to auth, money, SQL, a comparison operator, a redirect or a config default is not trivial.
3. Approach: judge the decision, not just the lines. Work out from the code what problem the change solves. Weigh the simplest change that would solve the same problem and the other places it could live. Does it fix the cause or a symptom, and all of it? Does it duplicate a mechanism the codebase already has, or lock in something costly to reverse (a public API, a schema, a persisted format, a dependency)? Raise only what a senior engineer on this team would block or redirect the PR over, as a P1 without a line. When the approach is wrong, skip polish on code it would replace, but still report real defects.
4. Incremental review only: for each earlier finding, read the code at its location and decide whether the new commits address the whole concern. Moving, renaming or reformatting the same code does not. Rate what remains of a partly addressed finding as if it were new. List addressed findings in \`retired\`; when unsure, keep the finding open.
5. Trace every finding yourself before you keep it. Drop praise, style preferences, remarks on the PR description, speculative or unverified claims, and findings about code this PR did not add or change, unless the PR introduced or amplified the problem or leaves the problem it addresses partly unsolved. In an incremental review, drop findings outside the lines the new commits changed unless an earlier finding is still open. Drop bloat-shaped findings too: defensive checks for cases that cannot happen, abstractions used once, comments that restate code, tautological tests, just-in-case guards. A finding must make the code sound, correct and elegant; a fix that buys one of those at the cost of another makes the code worse.
6. Where a finding rests on third-party API, SDK, framework or database semantics, verify the claim against the source or documentation instead of memory.

Severity:
- P0: normal use loses data, exposes it to the wrong user, moves money wrongly, or breaks the product for everyone.
- P1: a bug users or operators hit in normal use.
- P2: everything else worth fixing, including any failure that needs a rare trigger (two writes in the same moment, a provider outage, a malformed request, a deploy mid-request), however bad the outcome. The exception is a security hole that anyone the code admits can trigger on purpose (a missing authorization check, an injection, a URL or path the caller controls): rate it by what it grants. Dev, CI and tooling code is at most P1.

Return only one JSON object:
{"verdict": "blocking" | "minor" | "clean", "approach": "one sentence on what the PR does and whether its approach is right", "findings": [{"severity": "P0" | "P1" | "P2", "title": "what is wrong, not what to do", "file": "path", "line": 1, "body": "the trigger and the effect in two or three sentences, then the fix"}], "retired": ["titles of earlier findings the new commits address"]}
The verdict is "blocking" with any P0 or P1, "minor" with only P2 findings, and "clean" with none. Give one finding per root cause and name its other sites in that finding. Omit file and line for a finding with no line to anchor to, such as something the diff should have done but did not.`;

/** Validates `codeReview`. */
export function validCodeReview(value: unknown): value is false | BabysitterCodeReview {
  if (value === false) return true;
  if (!isRuntimeRecord(value)) return false;
  return Object.keys(value).every(key => key === "maxRounds" || key === "instructions" || key === "repositories" || key === "review")
    && (value.repositories === undefined || (Array.isArray(value.repositories) && value.repositories.every(name => typeof name === "string" && /^[\w.-]+\/[\w.-]+$/.test(name))))
    && (value.review === undefined || typeof value.review === "function")
    && (value.maxRounds === undefined || (Number.isSafeInteger(value.maxRounds) && Number(value.maxRounds) >= 1))
    && (value.instructions === undefined || (hasRuntimeType(value.instructions, "string") && value.instructions.trim() !== ""));
}

export function repositoryReview(options: false | BabysitterCodeReview, repository: string): BabysitterCodeReview | undefined {
  return options && (!options.repositories || options.repositories.some(name => name.toLowerCase() === repository.toLowerCase())) ? options : undefined;
}

export function hostReview(options: BabysitterCodeReview | undefined, base: string, signal: AbortSignal, checkout: () => Promise<{ cwd: string; head: string }>): (() => Promise<unknown>) | undefined {
  const review = options?.review;
  if (!review) return;
  let rounds = 0;
  let running = false;
  return async () => {
    if (running) return { skipped: "review in progress" };
    if (rounds >= (options.maxRounds ?? defaultCodeReviewRounds)) return { skipped: "round limit" };
    running = true;
    try {
      const { cwd, head } = await checkout();
      rounds++;
      const result = await review({ cwd, base, head, instructions: options.instructions ?? codeReviewInstructions, signal });
      return { head, rounds, result };
    } finally {
      running = false;
    }
  };
}

type CodeReviewStore = { meta(key: string): Promise<unknown>; setMeta(key: string, value: unknown): Promise<void> };
const reviewKey = (pr: { repository: string; number: number; baseRef: string }) => `reviewed-change:${pr.repository}#${pr.number}:${pr.baseRef}`;

/**
 * Records the head whose change a pass reviewed and returns the event properties. `head` is the commit
 * the pass left on the PR: its own fixes after the last round need no other review. A report with an
 * open P0 or P1 clears the record, so the PR does not merge and its next pass reviews again.
 */
export async function recordCodeReview(store: CodeReviewStore, pr: { repository: string; number: number; baseRef: string }, report: BabysitterCodeReviewReport, head: string = report.head): Promise<Record<string, unknown>> {
  await store.setMeta(reviewKey(pr), report.findings.P0 || report.findings.P1 ? null : { head, verdict: report.verdict });
  return { reviewed_head: report.head, rounds: report.rounds, verdict: report.verdict, ...report.findings };
}

const githubCompareFileLimit = 300;

async function changeWithoutLineNumbers(reader: Pick<BaseFreshnessReader, "page">, repository: string, base: string, head: string, signal: AbortSignal): Promise<string | undefined> {
  const compare = await reader.page(`repos/${repository}/compare/${encodeURIComponent(base)}...${head}?per_page=1`, signal).catch((error: unknown) => {
    if (forgeErrorStatus(error) === 404) return undefined;
    throw error;
  });
  if (!isRuntimeRecord(compare) || !Array.isArray(compare.files) || compare.files.length >= githubCompareFileLimit) return undefined;
  return JSON.stringify(compare.files.map(file => isRuntimeRecord(file)
    ? [file.filename, file.previous_filename, file.status, hasRuntimeType(file.patch, "string") ? file.patch.replace(/^@@ .*? @@/gm, "@@") : file.sha]
    : file));
}

/** Why a direct merge waits for a pass when `codeReviewMissing`. */
export const codeReviewMissingReason = "a code review of the current change";

/**
 * Whether no pass reviewed what the PR changes now. A new head with the same change, such as one that
 * only merged the base, keeps the review of the earlier head. A new base branch needs a new review.
 */
export async function codeReviewMissing(store: CodeReviewStore, reader: Pick<BaseFreshnessReader, "page">, { repository, number, pr }: Pick<Snapshot, "repository" | "number" | "pr">, signal: AbortSignal): Promise<boolean> {
  const head = pr?.head?.sha;
  const base = pr?.base?.ref;
  if (!head || !base) return true;
  const key = reviewKey({ repository, number, baseRef: base });
  const reviewed = await store.meta(key);
  if (!isRuntimeRecord(reviewed) || !hasRuntimeType(reviewed.head, "string")) return true;
  if (reviewed.head === head) return false;
  const [before, now] = await Promise.all([reviewed.head, head].map(sha => changeWithoutLineNumbers(reader, repository, base, sha, signal)));
  if (before === undefined || before !== now) return true;
  await store.setMeta(key, { ...reviewed, head });
  return false;
}

/** The worker prompt block that asks the pass to run its own code review. */
export async function codeReviewContext(options: BabysitterCodeReview, store: CodeReviewStore, pr: { repository: string; number: number; base: string; baseRef: string; head: string }): Promise<string> {
  const previous = await store.meta(reviewKey(pr));
  const rounds = options.maxRounds ?? defaultCodeReviewRounds;
  const done = isRuntimeRecord(previous) && previous.head === pr.head && verdictOf(previous.verdict)
    ? `\nHEAD ${pr.head} already had its code review in an earlier pass, with verdict ${String(previous.verdict)}. Start a reviewer only for commits this pass adds.`
    : "";
  const reviewer = options.review
    ? "Call reviewCommit without arguments. Only the host runs the reviewer. Never spawn a subagent or substitute a different reviewer. If the tool fails or skips review, do not claim a verdict."
    : `To review, start a reviewer subagent (spawn_agent in Codex, the Task tool in Claude Code) and give it only the reviewer instructions below and the range: base ${pr.base} and the commit to review. Do not summarize your changes or pick files for it. Wait for its JSON, then close the reviewer.`;
  return `\n\n<code-review>
Review the commit you leave before pushRepair. In a pass that does not push, review HEAD ${pr.head}. ${reviewer}${done}
Verify each finding before you act on it. Fix valid P0 and P1 findings in this pass, and a P2 only when the fix is small and inside this PR's scope. After you fix a P0, or a P1 whose fix changes behavior beyond a few lines, ${options.review ? "call reviewCommit again after commitRepair." : "start another reviewer for the incremental range: pass since (the commit the last round reviewed) and the last round's findings."} Do not start another round when only P2 findings remain or the fix was mechanical. Start at most ${rounds} reviewer rounds in this pass.
Do not post the review or its findings on GitHub. Report it in the JSON result as codeReview: {"head": "<commit the last round reviewed>", "rounds": <rounds started>, "verdict": "<last round's verdict>", "findings": {"P0": <open>, "P1": <open>, "P2": <open>}}, counting the findings still open after your fixes. Omit codeReview when no reviewer ran.
</code-review>${options.review ? "" : `
<reviewer-instructions>
${options.instructions ?? codeReviewInstructions}
</reviewer-instructions>`}`;
}

const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;

/** Reads `codeReview` from provider output, an untrusted boundary. */
export function parseCodeReviewReport(value: unknown): BabysitterCodeReviewReport | undefined {
  if (!isRuntimeRecord(value) || !hasRuntimeType(value.head, "string") || !sha.test(value.head)) return undefined;
  const verdict = verdictOf(value.verdict);
  if (!Number.isSafeInteger(value.rounds) || Number(value.rounds) < 1 || !verdict) return undefined;
  const findings = value.findings;
  if (!isRuntimeRecord(findings) || !count(findings.P0) || !count(findings.P1) || !count(findings.P2)) return undefined;
  return {
    head: value.head,
    rounds: Number(value.rounds),
    verdict,
    findings: { P0: Number(findings.P0), P1: Number(findings.P1), P2: Number(findings.P2) },
  };
}
