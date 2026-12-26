import type { GitHubConflictGit } from "./conflicts.ts";

type RevertGit = GitHubConflictGit & { batch?: (specs: string[]) => Promise<Buffer | undefined> };
interface Comparison {
  path: string;
  specs: string[];
}

/** A file where a staged merge undoes part of what the base changed since the PR branched. */
export interface GitHubBaseRevert {
  path: string;
  /** Lines the base added that the merge result lacks. */
  dropped: string[];
  /** Lines the base removed that the merge result has again. */
  restored: string[];
}

const lockfile = /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?)$/;

/**
 * Find base changes that a staged merge of `base` into the PR `head` undoes.
 *
 * A resolution that keeps the PR's stale copy of a file silently reverts work that already landed, and
 * reviewers skip base merges. Each file that both the base changed and the staged result changes against
 * the base is compared as a multiset of trimmed lines across the merge base, base, PR head and index:
 * the result must keep every line the base added unless the PR removed it, and must not bring back a
 * line the base removed unless the PR added it.
 */
export async function findGitHubBaseReverts(git: RevertGit, options: { head: string; base: string }): Promise<GitHubBaseRevert[]> {
  const origin = (await git("merge-base", options.head, options.base)).trim();
  const changedByBase = new Set(names(await git("diff", "--name-only", "--no-renames", "-z", origin, options.base)));
  const candidates = names(await git("diff", "--cached", "--name-only", "--no-renames", "-z", options.base))
    .filter(path => changedByBase.has(path) && !lockfile.test(path));
  const files: Comparison[] = [];
  for (const path of candidates) {
    files.push({ path, specs: [`${origin}:${path}`, `${options.base}:${path}`, `${options.head}:${path}`, `:${path}`] });
  }
  return compareFiles(git, files, "base");
}

/** A file where a staged merge undoes part of what the PR changed. */
export interface GitHubHeadRevert {
  path: string;
  /** Lines the PR added that the merge result lacks. */
  dropped: string[];
  /** Lines the PR removed that the merge result has again. */
  restored: string[];
}

/**
 * Find changes of the PR `head` that a staged merge of `base` undoes.
 *
 * A resolution that takes the base's copy of a conflicted hunk silently drops the PR's own work. This is
 * `findGitHubBaseReverts` with the sides swapped: the result must keep every line the PR added unless
 * the base removed it, and must not bring back a line the PR removed unless the base added it.
 * Follow renames on both sides. `skip` names unchanged host resolutions in the staged result.
 */
export async function findGitHubHeadReverts(git: RevertGit, options: { head: string; base: string; skip?: readonly string[] }): Promise<GitHubHeadRevert[]> {
  const origin = (await git("merge-base", options.head, options.base)).trim();
  const skipped = new Set(options.skip);
  const [headChanges, baseChanges, stagedChanges] = await Promise.all([
    changedPaths(git, origin, options.head),
    changedPaths(git, origin, options.base),
    changedPaths(git, "--cached", options.head),
  ]);
  const differs = new Set([...stagedChanges.keys(), ...stagedChanges.values()]);
  const files: Comparison[] = [];
  for (const [original, path] of headChanges) {
    const base = baseChanges.get(original) ?? original;
    const staged = stagedChanges.get(path) ?? path;
    if (!differs.has(path) && !differs.has(base)) continue;
    const merged = staged === path && base !== path && !await isBlob(git, `:${path}`) ? base : staged;
    if (skipped.has(merged) || [original, path, base, merged].some(name => lockfile.test(name))) continue;
    files.push({ path, specs: [`${origin}:${original}`, `${options.base}:${base}`, `${options.head}:${path}`, `:${merged}`] });
  }
  return compareFiles(git, files, "head");
}

async function compareFiles(git: RevertGit, files: Comparison[], side: "base" | "head") {
  const reverts: GitHubBaseRevert[] = [];
  const batchSize = 16;
  for (let offset = 0; offset < files.length; offset += batchSize) {
    const group = files.slice(offset, offset + batchSize);
    const specs = group.flatMap(file => file.specs);
    const output = specs.some(spec => /[\r\n]/.test(spec)) ? undefined : await git.batch?.(specs);
    const blobs = output && parseBatch(output, specs);
    for (const [index, file] of group.entries()) {
      const [o, b, p, r] = blobs?.slice(index * 4, index * 4 + 4) ?? await Promise.all(file.specs.map(spec => blob(git, spec)));
      if ([o, b, p, r].some(text => text.includes("\0"))) continue;
      const revert = side === "base" ? revertedLines(o, b, p, r) : revertedLines(o, p, b, r);
      if (revert.dropped.length || revert.restored.length) reverts.push({ path: file.path, ...revert });
    }
  }
  return reverts;
}

function parseBatch(output: Buffer, specs: string[]) {
  const blobs: string[] = [];
  let offset = 0;
  for (const spec of specs) {
    const end = output.indexOf(10, offset);
    if (end < 0) return;
    const header = output.toString("utf8", offset, end);
    offset = end + 1;
    if (header === `${spec} missing`) {
      blobs.push("");
      continue;
    }
    const match = /^[a-f0-9]+ (\w+) (\d+)$/.exec(header);
    if (!match) return;
    const next = offset + Number(match[2]);
    if (output[next] !== 10) return;
    blobs.push(match[1] === "blob" ? output.toString("utf8", offset, next) : "");
    offset = next + 1;
  }
  return offset === output.length ? blobs : undefined;
}

async function changedPaths(git: GitHubConflictGit, ...refs: string[]) {
  const entries = names(await git("diff", "--name-status", "--find-renames", "-z", ...refs));
  const paths = new Map<string, string>();
  for (let index = 0; index < entries.length;) {
    const status = entries[index++]!;
    const path = entries[index++]!;
    paths.set(path, status.startsWith("R") ? entries[index++]! : path);
  }
  return paths;
}

/**
 * Compare one file's merge base, base, PR head and merge result. Pass the PR head as `base` and the
 * base as `head` to find what the result undoes of the PR.
 *
 * A similar rewrite must share at least 60% of the original line's distinct words. If it can miss
 * at most k words, it must contain one of the k + 1 rarest. Check those candidates with the exact
 * similarity test, scanning all rewrites instead when their word lists would cost more.
 */
export function revertedLines(origin: string, base: string, head: string, result: string): Omit<GitHubBaseRevert, "path"> {
  const [o, b, p, r] = [origin, base, head, result].map(lineCounts);
  let matchesRewrite: ((line: string) => boolean) | undefined;
  const dropped: string[] = [];
  const restored: string[] = [];
  for (const line of new Set([...o.keys(), ...b.keys()])) {
    const before = o.get(line) ?? 0;
    const byBase = (b.get(line) ?? 0) - before;
    const byHead = (p.get(line) ?? 0) - before;
    const kept = r.get(line) ?? 0;
    if (byBase > 0 && kept < before + byBase + Math.min(0, byHead)) {
      matchesRewrite ??= rewriteMatcher(r.keys(), line => !o.has(line) && !b.has(line) && !p.has(line));
      if (!matchesRewrite(line)) dropped.push(line);
    }
    if (byBase < 0 && kept > before + byBase + Math.max(0, byHead)) restored.push(line);
  }
  return { dropped, restored };
}

const words = (line: string) => new Set(line.match(/[\p{L}\p{N}_]+/gu));
const minimumSimilarity = 0.6;
function rewriteMatcher(lines: Iterable<string>, isNew: (line: string) => boolean) {
  const rewrites: Set<string>[] = [];
  const byWord = new Map<string, Set<string>[]>();
  for (const line of lines) {
    if (!isNew(line)) continue;
    const rewrite = words(line);
    rewrites.push(rewrite);
    for (const word of rewrite) {
      const bucket = byWord.get(word);
      if (bucket) bucket.push(rewrite);
      else byWord.set(word, [rewrite]);
    }
  }
  if (!rewrites.length) return () => false;
  return (line: string) => {
    const tokens = words(line);
    const required = Math.ceil(tokens.size * minimumSimilarity);
    const buckets = [...tokens].map(word => byWord.get(word) ?? []).sort((a, b) => a.length - b.length);
    const rarest = buckets.slice(0, tokens.size - required + 1);
    const matches = (rewrite: Set<string>) => similar(tokens, rewrite);
    if (rarest.reduce((total, bucket) => total + bucket.length, 0) >= rewrites.length) return rewrites.some(matches);
    return rarest.some(bucket => bucket.some(matches));
  };
}

function similar(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared) >= minimumSimilarity;
}

function lineCounts(text: string) {
  const counts = new Map<string, number>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.length >= 4 && /[\p{L}\p{N}]/u.test(line)) counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

const isBlob = (git: GitHubConflictGit, spec: string) => git("cat-file", "-t", spec).then(type => type.trim() === "blob", () => false);

async function blob(git: GitHubConflictGit, spec: string) {
  return await isBlob(git, spec) ? await git("cat-file", "blob", spec) : "";
}

const names = (output: string) => output.split("\0").filter(Boolean);
