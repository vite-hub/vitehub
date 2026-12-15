/**
 * Keep an exhausted manual wait until its evidence changes. No wait counts as a review.
 * Bind the wait to one failed Actions job and unchanged dependency inputs on the base.
 * Only GitHub evidence selects the package. A registry response never clears a check.
 */
import { createHash } from "node:crypto";
import { parse } from "yaml";
import type { BabysitterPassResult } from "../babysitter.ts";
import { isRuntimeRecord, isRuntimeString } from "../internal/runtime-type.ts";
import { progressCooldownMs } from "./inbox/budgets.ts";
import { actionLocation } from "./inbox/ci-evidence.ts";
import type { Snapshot } from "./inbox/store.ts";
import { mergeReviewEvidenceKey } from "./merge.ts";
import { isWorkerBlocker } from "./status-recovery.ts";
import { createCheckWait, failedConclusions, latestCheckSignals, type BabysitterWaitPolicy } from "./wait.ts";

type Read = (path: string, signal: AbortSignal) => Promise<unknown>;
const dependencyFile = /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|\.pnpmfile\.[cm]js|yarn\.lock|\.yarnrc\.yml|patches\/.+)$/;
const missing = /\bnpm error 404 Not Found - GET https:\/\/registry\.npmjs\.org\/([a-z0-9][a-z0-9._-]{0,213})\/-\/\1-(\d+\.\d+\.\d+)\.tgz - Not found/i;

function failedTarball(snapshot: Snapshot) {
  const failures = latestCheckSignals(snapshot).filter(check => failedConclusions.has(String(check.conclusion)));
  const [check] = failures;
  if (!check || failures.length !== 1 || check.app?.slug !== "github-actions" || check.conclusion !== "failure") return;
  const job = actionLocation(snapshot.repository, check);
  if (!job?.jobId) return;
  const log = snapshot.ciEvidence?.find(item => item.checkId === check.id && item.headSha === check.head_sha
    && item.status === "available" && item.runId === job.runId && item.jobId === job.jobId);
  if (!log || !isRuntimeString(log.excerpt)) return;
  const match = missing.exec(log.excerpt);
  if (!match) return;
  const key = createHash("sha256").update(JSON.stringify([check.id, check.name, check.run_attempt, check.completed_at,
    check.output, job, log.runAttempt, log.excerpt])).digest("hex");
  return { name: match[1]!, version: match[2]!, key };
}

async function publicRepo(repository: string, read: Read, signal: AbortSignal) {
  const repo = await read(`repos/${repository}`, signal);
  return isRuntimeRecord(repo) && repo.private === false && isRuntimeString(repo.full_name) && repo.full_name.toLowerCase() === repository.toLowerCase();
}

export async function diagnosedWait(snapshot: Snapshot, result: BabysitterPassResult, policy: BabysitterWaitPolicy, read: Read, signal: AbortSignal) {
  const { repository, pr } = snapshot;
  const headSha = pr?.head?.sha, base = pr?.base?.sha;
  if (!headSha || !base || !pr || pr.mergeable === false || pr.mergeable_state === "dirty") return;
  if (result.wait?.kind === "checks" && result.wait.headSha !== headSha) return;
  const wait = { ...createCheckWait(snapshot, policy), headSha };
  if (result.wait?.kind === "external" && (result.wait.wake || isWorkerBlocker({ wait: { ...wait, ...result.wait }, lastResult: result.text }))) return;
  const failure = failedTarball(snapshot);
  if (!failure) return;
  try {
    if (!await publicRepo(repository, read, signal)) return;
    const comparison = await read(`repos/${repository}/compare/${base}...${headSha}`, signal);
    if (!isRuntimeRecord(comparison) || !Array.isArray(comparison.files) || comparison.files.length >= 300
      || comparison.files.some(file => !isRuntimeRecord(file) || !isRuntimeString(file.filename) || dependencyFile.test(file.filename)
        || isRuntimeString(file.previous_filename) && dependencyFile.test(file.previous_filename))) return;
    const manifest = await read(`repos/${repository}/contents/pnpm-workspace.yaml?ref=${base}`, signal);
    if (!isRuntimeRecord(manifest) || manifest.encoding !== "base64" || !isRuntimeString(manifest.content)) return;
    if (manifest.content.length > 128_000) return;
    const workspace: unknown = parse(Buffer.from(manifest.content, "base64").toString("utf8"), { maxAliasCount: 0 });
    if (!isRuntimeRecord(workspace) || !isRuntimeRecord(workspace.catalog)) return;
    const spec = workspace.catalog[failure.name];
    if (!isRuntimeString(spec)) return;
    const patch = /^[~^](\d+\.\d+)\.(\d+)$/.exec(spec);
    if (spec !== failure.version && (!patch || !failure.version.startsWith(`${patch[1]}.`) || patch[1] === "0.0" || Number(failure.version.split(".")[2]) < Number(patch[2]))) return;
    return { ...wait, diagnosis: failure.key, retryAt: Date.now() + progressCooldownMs };
  } catch {
    signal.throwIfAborted();
    return;
  }
}

export async function recheckDiagnosis(snapshot: Snapshot, policy: BabysitterWaitPolicy, read: Read, signal: AbortSignal) {
  const wait = snapshot.wait;
  if (!wait?.diagnosis) return;
  if (snapshot.refresh || snapshot.pr?.mergeable === false || snapshot.pr?.mergeable_state === "dirty") return "changed";
  const due = (wait.retryAt ?? Infinity) <= Date.now();
  const retryAt = Date.now() + progressCooldownMs;
  if (wait.kind === "external") {
    if (mergeReviewEvidenceKey(snapshot, policy) !== wait.diagnosis) return "changed";
    return due && snapshot.progressBudget?.exhausted && snapshot.progressBudget.head === wait.headSha ? { retryAt } : undefined;
  }
  const failure = failedTarball(snapshot);
  if (failure?.key !== wait.diagnosis) return "changed";
  if (!due) return;
  if (wait.reasonCode !== "action") {
    const probe = AbortSignal.any([signal, AbortSignal.timeout(3_000)]);
    try {
      if (await publicRepo(snapshot.repository, read, probe)) {
        const { name, version } = failure;
        const response = await fetch(`https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, { method: "HEAD", credentials: "omit", redirect: "error", signal: probe });
        if (response.status === 200) return { retryAt, action: "The public npm tarball is available again. A maintainer can rerun the failed job. CI still needs to pass." };
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return { retryAt };
}
