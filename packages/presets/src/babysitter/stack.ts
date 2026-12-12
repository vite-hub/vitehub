import { parse } from "yaml";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import type { GitHubPullRequestRecord } from "./inbox/types.ts";
import type { BabysitterMergeMethod } from "./merge.ts";

const field = (value: unknown, ...path: string[]): unknown => {
  let current = value;
  for (const key of path) current = isRuntimeRecord(current) ? current[key] : undefined;
  return current;
};

/** The base branch and owner of a PR that targets a branch other than the default branch. */
export function nonDefaultBase(pr: GitHubPullRequestRecord): { base: string; owner: string } | undefined {
  const base = pr.base?.ref;
  const owner = field(pr, "base", "repo", "owner", "login");
  if (!base || !hasRuntimeType(owner, "string") || base === field(pr, "base", "repo", "default_branch")) return undefined;
  return { base, owner };
}

/**
 * When a repository keeps merged branches, GitHub does not retarget a stacked PR after its
 * parent merges. Returns the default branch when the PR's base branch belongs to a parent that
 * merged into the default branch, the branch a parent merged into when that is another branch,
 * such as the branch of a pull request that the parent folded into, and undefined otherwise.
 */
export function stackRetargetBase(pr: GitHubPullRequestRecord, baseBranchPulls: readonly unknown[]): string | undefined {
  const defaultBranch = field(pr, "base", "repo", "default_branch");
  const base = pr.base?.ref;
  if (!hasRuntimeType(defaultBranch, "string") || !base || base === defaultBranch) return undefined;
  const owner = field(pr, "base", "repo", "owner", "login");
  const parents = baseBranchPulls.filter(parent => field(parent, "head", "ref") === base
    && (!hasRuntimeType(owner, "string") || field(parent, "head", "repo", "owner", "login") === owner));
  if (parents.some(parent => String(field(parent, "state")).toLowerCase() === "open")) return undefined;
  const merged = parents.filter(parent => Boolean(field(parent, "merged_at")));
  if (merged.some(parent => field(parent, "base", "ref") === defaultBranch)) return defaultBranch;
  const landed = merged.map(parent => field(parent, "base", "ref")).find(ref => hasRuntimeType(ref, "string") && ref !== base);
  return hasRuntimeType(landed, "string") ? landed : undefined;
}

export async function resolveStackRetargetBase(pr: GitHubPullRequestRecord, parents: readonly unknown[], readParents: (branch: string) => Promise<readonly unknown[]>): Promise<string | undefined> {
  let to = stackRetargetBase(pr, parents);
  for (let hop = 0; to && to !== pr.base?.repo?.default_branch; hop++) {
    if (hop === 10) return undefined;
    const owners = await readParents(to);
    if (owners.some(value => String(field(value, "state")).toLowerCase() === "open" && field(value, "head", "ref") === to)) break;
    to = stackRetargetBase({ ...pr, base: { ...pr.base, ref: to } }, owners);
  }
  return to;
}

export function openStackParent(base: string, parents: readonly unknown[]): { parent: number; ownsBase: boolean } | undefined {
  const open = parents.filter(value => String(field(value, "state")).toLowerCase() === "open"
    && field(value, "head", "ref") === base && Number.isSafeInteger(field(value, "number")));
  const parent = field(open[0], "number");
  return hasRuntimeType(parent, "number") ? { parent, ownsBase: open.length === 1 } : undefined;
}

/**
 * The open pull request whose head branch is this PR's base, when both head branches are in the base
 * repository. The host can fold this PR into that branch, so it lands with its parent. Returns undefined
 * for a fork's PR, for the default branch, and for a branch that no single open PR owns, such as a
 * long-lived integration branch.
 */
export function foldParent(pr: unknown, parents: readonly unknown[]): { number: number; branch: string } | undefined {
  const base = field(pr, "base", "ref");
  const repository = field(pr, "base", "repo", "full_name");
  const headRepository = field(pr, "head", "repo", "full_name");
  if (!hasRuntimeType(base, "string") || !hasRuntimeType(repository, "string") || !hasRuntimeType(headRepository, "string")) return undefined;
  if (headRepository.toLowerCase() !== repository.toLowerCase() || base === field(pr, "base", "repo", "default_branch")) return undefined;
  const open = parents.flatMap((parent) => {
    const number = field(parent, "number");
    return String(field(parent, "state")).toLowerCase() === "open" && field(parent, "head", "ref") === base
      && String(field(parent, "head", "repo", "full_name")).toLowerCase() === repository.toLowerCase()
      && hasRuntimeType(number, "number") && Number.isSafeInteger(number) && number !== field(pr, "number") ? [number] : [];
  });
  return open.length === 1 ? { number: open[0]!, branch: base } : undefined;
}

/**
 * Whether a REST pull request belongs to a GitHub stack (`gh stack`). GitHub refuses a base change on a
 * stacked PR. The inbox snapshot comes from GraphQL without this field, so pass a REST read.
 */
export function inGitHubStack(pr: unknown): boolean {
  return isRuntimeRecord(field(pr, "stack"));
}

function isGitHubStackSuccessor(parent: unknown, child: unknown): boolean {
  const number = field(parent, "stack", "number");
  const position = field(parent, "stack", "position");
  return hasRuntimeType(number, "number") && number === field(child, "stack", "number")
    && hasRuntimeType(position, "number") && position + 1 === field(child, "stack", "position");
}

export function nativeStackTrunkBlocker(pr: unknown, from: string, to: string): string | undefined {
  if (field(pr, "stack", "base", "ref") === from) {
    return `The external GitHub stack trunk ${from} was merged but this PR still targets it; rebase this stack onto ${to}.`;
  }
}

export function nativeStackCleanupBlocker(pr: unknown, children: readonly unknown[], target: string): string | undefined {
  const branch = field(pr, "head", "ref");
  const child = children.find(child => String(field(child, "state")).toLowerCase() === "open" && field(child, "base", "ref") === branch
    && inGitHubStack(child) && !isGitHubStackSuccessor(pr, child));
  if (!child) return undefined;
  const number = field(child, "number");
  const subject = hasRuntimeType(number, "number") && Number.isSafeInteger(number) ? ` for PR #${number}` : "";
  return `Branch cleanup would delete the trunk of a separate GitHub stack; rebase the stack${subject} onto ${target} before merging this PR.`;
}

export const stackChildBaseDeletion = "repository cleanup would delete an open child pull request's base branch";

/**
 * GitHub's repository setting may delete a parent branch as part of merging it. GitHub only moves
 * and rebases a child automatically when the merge is within the child's stack.
 */
export function directMergeBranchSafety(repository: unknown, pr: unknown, openChildren: readonly unknown[]): true | string {
  if (!isRuntimeRecord(repository) || !hasRuntimeType(repository.delete_branch_on_merge, "boolean")) {
    return "repository branch cleanup policy unavailable";
  }
  if (!repository.delete_branch_on_merge) return true;
  const headRepository = field(pr, "head", "repo", "full_name");
  const baseRepository = field(pr, "base", "repo", "full_name");
  if (!hasRuntimeType(headRepository, "string") || !hasRuntimeType(baseRepository, "string")) {
    return "pull request source repository unavailable";
  }
  if (headRepository.toLowerCase() !== baseRepository.toLowerCase()) return true;
  const branch = field(pr, "head", "ref");
  if (!hasRuntimeType(branch, "string")) return "pull request source branch unavailable";
  return openChildren.some(child => String(field(child, "state")).toLowerCase() === "open"
    && field(child, "base", "ref") === branch && !isGitHubStackSuccessor(pr, child)) ? stackChildBaseDeletion : true;
}

/**
 * Whether a PR's head branch lives in its base repository. GitHub reports both under the repository's
 * current name, so this compares them with each other, by id when both carry one. `repository` is the
 * configured name, which goes stale when the repository is renamed; it only stands in for a missing base.
 */
export function headInBaseRepository(pr: unknown, repository: string): boolean | undefined {
  const headId = field(pr, "head", "repo", "id");
  const baseId = field(pr, "base", "repo", "id");
  if (hasRuntimeType(headId, "number") && hasRuntimeType(baseId, "number")) return headId === baseId;
  const headRepository = field(pr, "head", "repo", "full_name");
  if (!hasRuntimeType(headRepository, "string")) return undefined;
  const baseRepository = field(pr, "base", "repo", "full_name");
  return headRepository.toLowerCase() === (hasRuntimeType(baseRepository, "string") ? baseRepository : repository).toLowerCase();
}

/** Whether a PR's head branch lives in another repository than its base, such as a fork. */
export function isForkHead(pr: unknown, repository: string): boolean {
  return headInBaseRepository(pr, repository) === false;
}

/** The head and base branch of a PR whose head branch lives in its base repository, which the host can push to. */
export function sameRepositoryBranches(pr: unknown, repository: string): { head: string; base: string } | undefined {
  const head = field(pr, "head", "ref");
  const base = field(pr, "base", "ref");
  if (!hasRuntimeType(head, "string") || !hasRuntimeType(base, "string")) return undefined;
  return headInBaseRepository(pr, repository) === true ? { head, base } : undefined;
}

/**
 * The merge method for a fold. Squash and rebase copy the child's commits, so a grandchild that moves onto
 * the parent's branch would show them again and can conflict on them. A merge commit keeps the child's
 * commits on the parent's branch. The parent's own merge into the default branch uses the configured method.
 */
export function foldMethod(method: BabysitterMergeMethod, repository: unknown): BabysitterMergeMethod {
  return isRuntimeRecord(repository) && repository.allow_merge_commit === false ? method : "merge";
}

/**
 * Whether a workflow can run on a push or creation of `branch`, including as a local reusable
 * workflow called by another workflow. Anything we cannot read counts as yes.
 */
export function runsOnPush(workflow: string, branch: string): boolean {
  let document: unknown;
  try { document = parse(workflow); } catch { return true; }
  if (!isRuntimeRecord(document)) return true;
  const on = document.on ?? document.true;
  if (typeof on === "string" || Array.isArray(on)) return [on].flat().some(event => event === "push" || event === "create" || event === "workflow_call");
  if (!isRuntimeRecord(on)) return true;
  if ("create" in on || "workflow_call" in on) return true;
  if (!("push" in on)) return false;
  const push = on.push;
  if (push == null) return true;
  if (!isRuntimeRecord(push)) return true;
  const list = (value: unknown) => value === undefined ? undefined : [value].flat().map(String);
  const branches = list(push.branches);
  const ignored = list(push["branches-ignore"]);
  if ([...branches ?? [], ...ignored ?? []].some(pattern => /[[\\?+]/.test(pattern))) return true;
  if (!branches && !ignored) return push.tags === undefined && push["tags-ignore"] === undefined;
  if (ignored) return !ignored.some(pattern => branchFilter(pattern).test(branch));
  let match = false;
  for (const pattern of branches!) {
    if (pattern.startsWith("!")) { if (branchFilter(pattern.slice(1)).test(branch)) match = false; }
    else if (branchFilter(pattern).test(branch)) match = true;
  }
  return match;
}

function branchFilter(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "*" && pattern[index + 1] === "*") { source += ".*"; index++; }
    else if (char === "*") source += "[^/]*";
    else source += char.replace(/[.^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}
