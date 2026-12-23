import * as v from "valibot";
import type { ReadGraphql } from "./inbox/snapshot-sync.ts";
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
  graphql(repository: string, signal: AbortSignal): ReadGraphql;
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

const baseHistoryQuery = `query BabysitterBaseChecks($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){object(expression:$ref){... on Commit{history(first:50){nodes{statusCheckRollup{contexts(first:100){nodes{__typename ... on CheckRun{name conclusion} ... on StatusContext{context state}}}}}}}}}}`;
const baseContext = v.union([
  v.object({ name: v.string(), conclusion: v.nullable(v.string()) }),
  v.pipe(v.object({ context: v.string(), state: v.string() }), v.transform(status => ({ name: status.context, conclusion: status.state }))),
]);
const baseHistorySchema = v.object({ data: v.object({ repository: v.object({ object: v.object({ history: v.object({ nodes: v.array(v.object({
  statusCheckRollup: v.nullable(v.object({ contexts: v.object({ nodes: v.array(baseContext) }) })),
})) }) }) }) }) });

/**
 * Commits the base gained after failed checks ran, when the base shows that it recovered from one of
 * them: the check failed on an earlier base commit, and its newest result, on a commit the PR has not
 * tested, passes. A check that is unfinished, cancelled or missing on the base proves nothing. While
 * it counted as a pass, PRs with their own failures were retested whenever the base moved. Undefined
 * without that evidence, or when any of the failed checks still fails on the base.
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
  const ahead = compare.ahead_by;
  const failing = new Set([
    ...Object.values(snapshot.checks).filter(check => !check.deleted && check.head_sha === head && !isBabysitterCheckRun(check) && failed.has(String(check.conclusion).toLowerCase())).map(check => String(check.name)),
    ...Object.values(snapshot.statuses).filter(status => !status.deleted && status.sha === head && failed.has(String(status.state).toLowerCase())).map(status => String(status.context)),
  ]);
  const [owner, name] = snapshot.repository.split("/");
  const response = await reader.graphql(snapshot.repository, signal)(baseHistoryQuery, { owner: owner!, name: name!, ref: `refs/heads/${baseRef}` });
  const commits = v.parse(baseHistorySchema, response).data.repository.object.history.nodes.map(commit => commit.statusCheckRollup?.contexts.nodes ?? []);
  let recovered = false;
  for (const check of failing) {
    /** Newest first. Undefined where the commit has no conclusive result for the check. */
    const passed = commits.map((contexts) => {
      const conclusions = contexts.filter(context => context.name === check).map(context => String(context.conclusion).toLowerCase());
      if (conclusions.some(conclusion => failed.has(conclusion))) return false;
      return conclusions.includes("success") || undefined;
    });
    const newest = passed.findIndex(result => result !== undefined);
    if (passed[newest] === false) return undefined;
    recovered ||= newest >= 0 && newest < ahead && passed.includes(false);
  }
  return recovered ? ahead : undefined;
}
