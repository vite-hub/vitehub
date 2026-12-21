import type { Snapshot } from "./inbox/store.ts";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import { isBabysitterCheckRun } from "./check-run.ts";
import { actionLocation } from "./inbox/ci-evidence.ts";

/** GitHub REST reads, as GitHub returns them. */
export interface BaseFreshnessReader {
  /** The items of every page of a list. `key` names the field that holds the list, such as `check_runs`. */
  rest(path: string, signal: AbortSignal, key?: string): Promise<unknown[]>;
  /** The first page only. */
  page(path: string, signal: AbortSignal): Promise<unknown>;
}

const pushMarginMs = 2 * 60_000;

const githubCompareFileLimit = 300;

/**
 * The base tip that the earliest Actions run behind the selected current-head checks tested: the last
 * push to the base before that run started. Commit dates cannot tell, because a pushed branch keeps
 * its older dates. Undefined when no run qualifies or the push is older than the activity page.
 */
export async function checksTestedBase(reader: BaseFreshnessReader, snapshot: Snapshot, head: string, baseRef: string, conclusions: ReadonlySet<string>, signal: AbortSignal): Promise<string | undefined> {
  const { repository } = snapshot;
  const source = snapshot.pr?.head;
  const sourceRepository = source?.repo?.full_name;
  const fork = sourceRepository != null && sourceRepository.toLowerCase() !== repository.toLowerCase();
  const readRun = (id: number) => reader.page(`repos/${repository}/actions/runs/${id}`, signal);
  const candidates = Object.values(snapshot.checks).filter(check => !check.deleted && check.head_sha === head && !isBabysitterCheckRun(check) && conclusions.has(String(check.conclusion).toLowerCase()));
  const checkTime = (check: (typeof candidates)[number]) => String(check.started_at ?? check.completed_at ?? "");
  const ordered = candidates.sort((left, right) => checkTime(right).localeCompare(checkTime(left)));
  const newest = new Map<string, (typeof candidates)[number]>();
  const reads = new Map<number, ReturnType<typeof readRun>>();
  for (const check of ordered) {
    const name = String(check.name);
    if (newest.has(name)) continue;
    if (fork) {
      const id = actionLocation(repository, check)?.runId;
      if (!id) continue;
      const pending = reads.get(id) ?? readRun(id);
      reads.set(id, pending);
      const run = await pending;
      if (!isRuntimeRecord(run) || run.event !== "pull_request" || run.head_sha !== head || !source?.ref || run.head_branch !== source.ref
        || !isRuntimeRecord(run.head_repository) || String(run.head_repository.full_name).toLowerCase() !== sourceRepository.toLowerCase()) continue;
    }
    newest.set(name, check);
  }
  const runIds = [...new Set([...newest.values()].flatMap((check) => {
    const id = actionLocation(repository, check)?.runId;
    return id ? [id] : [];
  }))];
  const runs = (await Promise.all(runIds.map(async (id) => {
    const run = await (reads.get(id) ?? readRun(id));
    if (!isRuntimeRecord(run)) return { created: Number.NaN, base: undefined, hasPullRequestMetadata: false };
    const bases = Array.isArray(run.pull_requests)
      ? run.pull_requests.flatMap(pr => isRuntimeRecord(pr) && isRuntimeRecord(pr.base)
        && (!fork || (pr.number === snapshot.number && pr.base.ref === baseRef)) && hasRuntimeType(pr.base.sha, "string") ? [pr.base.sha] : [])
      : [];
    if (fork && Array.isArray(run.pull_requests) && !run.pull_requests.length) {
      return { created: Date.parse(String(run.created_at)), base: undefined, hasPullRequestMetadata: false };
    }
    return { created: Date.parse(String(run.created_at)), base: bases.length === 1 ? bases[0] : undefined, hasPullRequestMetadata: Array.isArray(run.pull_requests) };
  })));
  const exactBases = runs.filter(run => run.hasPullRequestMetadata).map(run => run.base);
  if (exactBases.length && exactBases.some(base => !base)) return undefined;
  const exact = runs.slice().sort((a, b) => a.created - b.created).find(run => run.hasPullRequestMetadata && run.base)?.base;
  if (exact && (!fork || runs.every(run => run.hasPullRequestMetadata))) return exact;
  const started = runs.map(run => run.created);
  const ranAt = Math.min(...started.filter(Number.isFinite));
  if (!Number.isFinite(ranAt)) return undefined;
  const activity = await reader.page(`repos/${repository}/activity?ref=${encodeURIComponent(`refs/heads/${baseRef}`)}&per_page=100`, signal);
  const cutoff = Math.floor((ranAt - pushMarginMs) / 1000) * 1000;
  const push = Array.isArray(activity) ? activity.find(item => isRuntimeRecord(item) && Date.parse(String(item.timestamp)) <= cutoff) : undefined;
  return isRuntimeRecord(push) && hasRuntimeType(push.after, "string") ? push.after : undefined;
}

/**
 * Files the PR changes that its base branch also changed after the PR's checks ran. PR checks test
 * the base of that moment, so two PRs that edit the same file can each pass and still break the base
 * together. Empty means nothing overlaps. Any doubt (no Actions run, a truncated comparison) returns
 * every changed file, so the PR is updated and tested against the current base. A head that
 * contains the base tip never overlaps.
 */
export async function staleBaseOverlap(reader: BaseFreshnessReader, snapshot: Snapshot, live: { head: { sha: string }; base: { ref: string } }, signal: AbortSignal, testedConclusions: ReadonlySet<string> = new Set(["success"])): Promise<string[]> {
  const { repository, number } = snapshot;
  const fromBase = await reader.page(`repos/${repository}/compare/${encodeURIComponent(live.base.ref)}...${live.head.sha}?per_page=1&page=2`, signal);
  if (isRuntimeRecord(fromBase) && fromBase.behind_by === 0) return [];
  const [files, testedBase] = await Promise.all([
    reader.rest(`repos/${repository}/pulls/${number}/files?per_page=100`, signal),
    checksTestedBase(reader, snapshot, live.head.sha, live.base.ref, testedConclusions, signal),
  ]);
  const changed = new Set(files.flatMap(file => isRuntimeRecord(file) ? [file.filename, file.previous_filename] : []).filter(file => hasRuntimeType(file, "string")));
  if (!testedBase) return [...changed];
  const compare = await reader.page(`repos/${repository}/compare/${testedBase}...${encodeURIComponent(live.base.ref)}?per_page=1`, signal);
  if (!isRuntimeRecord(compare) || typeof compare.ahead_by !== "number" || Number(compare.behind_by) > 0) return [...changed];
  if (compare.ahead_by === 0) return [];
  if (!Array.isArray(compare.files) || compare.files.length >= githubCompareFileLimit) return [...changed];
  const baseFiles = compare.files.flatMap(file => isRuntimeRecord(file) ? [file.filename, file.previous_filename] : []);
  return [...new Set(baseFiles.filter((file): file is string => hasRuntimeType(file, "string") && changed.has(file)))];
}

/**
 * Commits the base gained after failed checks ran, when every one of those checks passed on the base tip.
 * A broken base fails every PR that tests against it; after the base is fixed, an update makes most
 * of them pass without a model pass. Checks compare by name: a base whose release proposal and docs
 * deploy fail on most pushes blocked every retest while it had to be fully green. A check without a
 * result on the base tip proves nothing: it may run only on pull requests, or its run was cancelled.
 * Undefined when the failures ran on the current base.
 */
export async function baseFixedSinceFailure(reader: BaseFreshnessReader, snapshot: Snapshot, failed: ReadonlySet<string>, signal: AbortSignal): Promise<number | undefined> {
  const pr = snapshot.pr;
  const head = pr?.head?.sha;
  const baseRef = pr?.base?.ref;
  if (!head || !baseRef) return undefined;
  const testedBase = await checksTestedBase(reader, snapshot, head, baseRef, failed, signal);
  if (!testedBase) return undefined;
  const compare = await reader.page(`repos/${snapshot.repository}/compare/${testedBase}...${encodeURIComponent(baseRef)}?per_page=1&page=2`, signal);
  if (!isRuntimeRecord(compare) || !hasRuntimeType(compare.ahead_by, "number") || !compare.ahead_by) return undefined;
  const failedSet = new Set([...failed].map(value => value.toLowerCase()));
  const failing = new Set([
    ...Object.values(snapshot.checks).filter(check => !check.deleted && !isBabysitterCheckRun(check) && check.head_sha === head && failedSet.has(String(check.conclusion).toLowerCase())).map(check => String(check.name)),
    ...Object.values(snapshot.statuses).filter(status => !status.deleted && status.sha === head && failedSet.has(String(status.state).toLowerCase())).map(status => String(status.context)),
  ]);
  const [baseChecks, baseStatuses] = await Promise.all([
    reader.rest(`repos/${snapshot.repository}/commits/${encodeURIComponent(baseRef)}/check-runs?per_page=100`, signal, "check_runs"),
    reader.rest(`repos/${snapshot.repository}/commits/${encodeURIComponent(baseRef)}/statuses?per_page=100`, signal),
  ]);
  const latestStatuses = new Map<string, string>();
  for (const value of baseStatuses) {
    if (isRuntimeRecord(value) && hasRuntimeType(value.context, "string") && hasRuntimeType(value.state, "string") && !latestStatuses.has(value.context)) latestStatuses.set(value.context, value.state);
  }
  const baseResults = [
    ...baseChecks.flatMap(check => isRuntimeRecord(check) && !isBabysitterCheckRun(check) ? [[String(check.name), String(check.conclusion).toLowerCase()] as const] : []),
    ...[...latestStatuses].map(([context, state]) => [context, state.toLowerCase()] as const),
  ];
  const passed = new Set(baseResults.filter(([, result]) => result === "success").map(([name]) => name));
  const stillFails = baseResults.some(([name, result]) => failing.has(name) && failedSet.has(result));
  return failing.size && !stillFails && [...failing].every(name => passed.has(name)) ? compare.ahead_by : undefined;
}
