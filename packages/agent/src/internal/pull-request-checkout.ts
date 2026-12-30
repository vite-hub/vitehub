import { isRecord } from "@vite-hub/internal/object"
import { shellQuote } from "@vite-hub/internal/shell-quote"
import type { WorkspaceSession } from "@vite-hub/workspace"

import { agentDiagnostics } from "../runtime-diagnostics.ts"

export interface PullRequestCheckoutPlan {
  baseRef?: string
  /** Local branch that tracks the pull request head branch. */
  headBranch?: string
  /** Head repository when it differs from the base repository. */
  headRepository?: string
  headSha: string
  mount: string
  repository: string
}

type ContextStore = { get(key: string): unknown } | undefined

const githubRepositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const gitRefPattern = /^[A-Za-z0-9._/-]+$/
const gitEnv = {
  GIT_PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
  PAGER: "cat",
}

function safeRepository(repo: unknown): string | undefined {
  return typeof repo === "string" && githubRepositoryPattern.test(repo) ? repo : undefined
}

function safeGitRef(ref: unknown): string | undefined {
  if (typeof ref !== "string" || !ref || ref.length > 250) return
  if (!gitRefPattern.test(ref) || ref.includes("..") || ref.includes("//") || ref.includes("@{") || ref.endsWith(".lock") || ref.endsWith("/") || ref.startsWith("/") || ref.startsWith("-")) return
  return ref
}

function safeGitSha(sha: unknown): string | undefined {
  if (typeof sha !== "string") return
  const normalized = sha.toLowerCase()
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(normalized) ? normalized : undefined
}

function safeWorkspaceMount(path: unknown, allowRoot = false): string | undefined {
  if (typeof path !== "string") return
  const stripped = path.replace(/\\/g, "/").replace(/^\/workspace(?:\/|$)/, "")
  const parts = stripped.split("/").filter(Boolean)
  if (parts.some(part => part === "." || part === "..")) return
  const mount = parts.join("/")
  if (!mount && !allowRoot) return
  return mount
}

function remoteRef(ref: string): string {
  return ref.startsWith("refs/") ? ref : `refs/heads/${ref}`
}

function branchName(ref: string): string {
  return ref.replace(/^refs\/heads\//, "")
}

/** Read the GitHub pull request checkout that the github() Channel requested for this invocation. */
export function pullRequestCheckoutPlan(context: ContextStore): PullRequestCheckoutPlan | undefined {
  const raw = context?.get("pullRequest")
  const pullRequest = isRecord(raw) && isRecord(raw.pullRequest) ? raw.pullRequest : isRecord(raw) ? raw : undefined
  if (!pullRequest) return

  const provider = isRecord(raw) ? raw.provider : undefined
  if (typeof provider === "string" && provider !== "github") return

  const source = isRecord(pullRequest.source) ? pullRequest.source : undefined
  if (source?.checkout === false) return
  const base = isRecord(pullRequest.base) ? pullRequest.base : undefined
  const head = isRecord(pullRequest.head) ? pullRequest.head : undefined
  const repositoryRecord = isRecord(raw) && isRecord(raw.repository) ? raw.repository : undefined
  const repository = safeRepository(source?.repo)
    || safeRepository(isRecord(raw) ? raw.repository : undefined)
    || safeRepository(repositoryRecord?.fullName)
  const mount = source && "mount" in source
    ? safeWorkspaceMount(source.mount, true)
    : safeWorkspaceMount(repositoryRecord?.name)
  const headRef = safeGitRef(source?.ref) || safeGitRef(head?.ref) || safeGitRef(pullRequest.headRef)
  const baseRef = safeGitRef(base?.ref) || safeGitRef(pullRequest.baseRef)
  if (!repository || mount === undefined || !headRef) return
  const headSha = safeGitSha(head?.sha) || safeGitSha(pullRequest.headSha)
  if (!headSha) throw agentDiagnostics.AGENT_R0069({ message: "[vitehub] GitHub pull request checkout requires an exact head SHA." })
  const headBranchRef = safeGitRef(head?.ref)
  const headBranch = headBranchRef && !headBranchRef.startsWith("refs/") ? headBranchRef : undefined
  const headRepository = safeRepository(head?.repo)
  if (headBranch && !headRepository) {
    throw agentDiagnostics.AGENT_R0069({ message: "[vitehub] GitHub pull request checkout requires an explicit head repository to track the head branch." })
  }

  const plan: PullRequestCheckoutPlan = { headSha, mount, repository }
  if (baseRef) plan.baseRef = remoteRef(baseRef)
  if (headBranch) plan.headBranch = headBranch
  if (headRepository && headRepository.toLowerCase() !== repository.toLowerCase()) plan.headRepository = headRepository
  return plan
}

/**
 * Repositories a GitHub pull request run acts on, even when it opts out of the
 * managed checkout. A process host can supply flat repository fields for its prepared
 * checkout. Credentials stay scoped so multi-installation GitHub Apps can resolve access.
 */
export function pullRequestRepositories(context: ContextStore): { headRepository?: string, repository: string } | undefined {
  const raw = context?.get("pullRequest")
  const pullRequest = isRecord(raw) && isRecord(raw.pullRequest) ? raw.pullRequest : isRecord(raw) ? raw : undefined
  const provider = isRecord(raw) ? raw.provider : undefined
  if (typeof provider === "string" && provider !== "github") return
  const source = isRecord(pullRequest?.source) ? pullRequest.source : undefined
  const head = isRecord(pullRequest?.head) ? pullRequest.head : undefined
  const repositoryRecord = isRecord(raw) && isRecord(raw.repository) ? raw.repository : undefined
  const repository = safeRepository(source?.repo)
    || safeRepository(isRecord(raw) ? raw.repository : undefined)
    || safeRepository(repositoryRecord?.fullName)
    || safeRepository(context?.get("pullRequestRepository"))
  if (!repository) return
  const headRepository = safeRepository(head?.repo)
    || safeRepository(context?.get("pullRequestSourceRepository"))
  return headRepository && headRepository.toLowerCase() !== repository.toLowerCase() ? { headRepository, repository } : { repository }
}

function buildCheckoutInspectScript(plan: PullRequestCheckoutPlan, marker: string): string {
  const quotedMarker = shellQuote(marker)
  const lines = [
    "set +e",
    "if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then exit 0; fi",
    `run() { k=$1; shift; out=$("$@" 2>/dev/null); rc=$?; printf '%s:%s:%s\\n%s\\n' ${quotedMarker} "$k" "$rc" "$out"; }`,
    `printf '%s:inside:0\\n\\n' ${quotedMarker}`,
    "run head git rev-parse HEAD",
    "run origin git remote get-url origin",
  ]
  if (plan.headBranch) {
    lines.push(
      "run branch git branch --show-current",
      `run remote git config --get ${shellQuote(`branch.${plan.headBranch}.remote`)}`,
      `run merge git config --get ${shellQuote(`branch.${plan.headBranch}.merge`)}`,
      `run branchPushRemote git config --get ${shellQuote(`branch.${plan.headBranch}.pushRemote`)}`,
      "run defaultPushRemote git config --get remote.pushDefault",
      "run pushDefault git config --get push.default",
      "run headRemote git remote get-url head",
      "run originPushUrls git remote get-url --push --all origin",
      "run headPushUrls git remote get-url --push --all head",
      "run originPush git config --get-all remote.origin.push",
      "run headPush git config --get-all remote.head.push",
      "run originMirror git config --bool --get remote.origin.mirror",
      "run headMirror git config --bool --get remote.head.mirror",
    )
  }
  return lines.join("\n")
}

function parseCheckoutInspectOutput(stdout: string, marker: string): Map<string, { exitCode: number, stdout: string }> {
  const results = new Map<string, { exitCode: number, stdout: string }>()
  const prefix = `${marker}:`
  const lines = stdout.replace(/\r?\n$/, "").split(/\r?\n/)
  let currentKey: string | undefined
  let currentCode = 1
  let currentLines: string[] = []
  const flush = () => {
    if (currentKey !== undefined) {
      results.set(currentKey, { exitCode: currentCode, stdout: currentLines.join("\n") })
    }
  }
  for (const line of lines) {
    if (line.startsWith(prefix)) {
      flush()
      const rest = line.slice(prefix.length)
      const separator = rest.lastIndexOf(":")
      currentKey = separator >= 0 ? rest.slice(0, separator) : rest
      currentCode = separator >= 0 ? Number(rest.slice(separator + 1)) : 1
      currentLines = []
      continue
    }
    if (currentKey !== undefined) currentLines.push(line)
  }
  flush()
  return results
}

/**
 * Turn the pull request mount into a real Git checkout of the exact head SHA.
 * The checkout has `origin`, the fetched base branch, and a local branch that tracks the head branch.
 * Credentials come only from `env`; nothing is written to the repository configuration.
 * Returns false when the mount already holds a checkout of the expected head.
 */
export async function preparePullRequestCheckout(
  session: Pick<WorkspaceSession, "exec">,
  plan: PullRequestCheckoutPlan,
  options: { abortSignal?: AbortSignal, env?: Record<string, string>, timeout?: number } = {},
): Promise<boolean> {
  const cwd = plan.mount ? `/workspace/${plan.mount}` : "/workspace"
  const execOptions = { abortSignal: options.abortSignal, cwd, env: gitEnv, timeout: options.timeout }
  const marker = `__VH_PR_INSPECT_${crypto.randomUUID().replaceAll("-", "")}__`
  const inspectResult = await session.exec("sh", ["-c", buildCheckoutInspectScript(plan, marker)], execOptions)
  const inspected = inspectResult.exitCode === 0 ? parseCheckoutInspectOutput(inspectResult.stdout, marker) : undefined
  if (inspected?.get("inside")?.exitCode === 0) {
    const read = (key: string) => inspected.get(key) ?? { exitCode: 1, stdout: "" }
    const config = (key: string) => {
      const entry = read(key)
      return entry.exitCode === 0 ? entry.stdout.trim() : undefined
    }
    const head = read("head")
    if (head.exitCode !== 0 || head.stdout.trim().toLowerCase() !== plan.headSha) {
      throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout does not match the expected SHA." })
    }
    const origin = read("origin")
    const expectedOrigin = `https://github.com/${plan.repository}.git`
    if (origin.exitCode !== 0 || normalizeGitRemote(origin.stdout) !== normalizeGitRemote(expectedOrigin)) {
      throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong origin remote." })
    }
    if (plan.headBranch) {
      const branch = read("branch")
      const remote = config("remote")
      const merge = config("merge")
      const branchPushRemote = config("branchPushRemote")
      const defaultPushRemote = config("defaultPushRemote")
      const expectedRemote = plan.headRepository ? "head" : "origin"
      const expectedBranch = `refs/heads/${plan.headBranch}`
      if (branch.exitCode !== 0 || branch.stdout.trim() !== plan.headBranch
        || (remote !== undefined && (remote !== expectedRemote || merge !== expectedBranch))
        || (remote === undefined && merge !== undefined)) {
        throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong branch tracking metadata." })
      }
      const pushRemote = branchPushRemote || defaultPushRemote || remote || "origin"
      if (pushRemote !== "origin" && pushRemote !== "head") {
        throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong push remote." })
      }
      if (remote === "head" || pushRemote === "head") {
        const headRemote = read("headRemote")
        if (headRemote.exitCode !== 0 || normalizeGitRemote(headRemote.stdout) !== normalizeGitRemote(`https://github.com/${plan.headRepository}.git`)) {
          throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong head remote." })
        }
      }
      const pushUrls = read(pushRemote === "head" ? "headPushUrls" : "originPushUrls")
      const expectedPushUrl = normalizeGitRemote(`https://github.com/${plan.headRepository || plan.repository}.git`)
      const destinations = pushUrls.stdout.trim().split(/\r?\n/)
      const pushDisabled = !plan.headRepository && pushRemote === "origin" && destinations.length === 1
        && destinations[0] === "disabled://pull-request-head-repository-unavailable"
      if (pushUrls.exitCode !== 0 || !pushUrls.stdout.trim()
        || (!pushDisabled && destinations.some(url => normalizeGitRemote(url) !== expectedPushUrl))) {
        throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong push destination." })
      }
      if (pushDisabled) return false
      const push = read(pushRemote === "head" ? "headPush" : "originPush")
      const mirror = read(pushRemote === "head" ? "headMirror" : "originMirror")
      if (mirror.exitCode === 0 && mirror.stdout.trim() === "true") {
        throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong push refspec." })
      }
      if (push.exitCode === 0) {
        const refspecs = push.stdout.trim().split(/\r?\n/)
        const normalizedRefspec = refspecs.length === 1 ? normalizePushRefspec(refspecs[0]!, plan.headBranch) : undefined
        if (!normalizedRefspec || normalizedRefspec !== expectedBranch) {
          throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong push refspec." })
        }
      }
      else {
        const mode = config("pushDefault")
        if (remote === undefined || (mode !== undefined && !["simple", "upstream", "current"].includes(mode))) {
          throw agentDiagnostics.AGENT_R0070({ message: "[vitehub] existing pull request checkout has the wrong default push configuration." })
        }
      }
    }
    return false
  }

  const baseTrackingRef = plan.baseRef ? `refs/remotes/origin/${branchName(plan.baseRef)}` : undefined
  const fetchRefspecs = [
    `${plan.headSha}:refs/vitehub/head`,
    ...(plan.baseRef && baseTrackingRef ? [`${plan.baseRef}:${baseTrackingRef}`] : []),
  ].map(shellQuote).join(" ")
  const headRemote = plan.headRepository ? "head" : "origin"
  const script = [
    "set -eu",
    ...(plan.mount
      ? [
          `rm -rf -- ${shellQuote(plan.mount)}`,
          `mkdir -p -- ${shellQuote(plan.mount)}`,
          `cd -- ${shellQuote(plan.mount)}`,
        ]
      : ["cd -- ."]),
    "git init -q",
    `git remote add origin ${shellQuote(`https://github.com/${plan.repository}.git`)}`,
    ...(plan.headRepository ? [`git remote add head ${shellQuote(`https://github.com/${plan.headRepository}.git`)}`] : []),
    `git fetch -q --no-tags --depth=100 origin ${fetchRefspecs}`,
    plan.mount ? "git checkout -q --detach refs/vitehub/head" : "git reset -q --hard refs/vitehub/head",
    ...(baseTrackingRef ? [`git branch -f vitehub-base ${shellQuote(baseTrackingRef)} >/dev/null`] : []),
    "git branch -f vitehub-head HEAD >/dev/null",
    ...(plan.headBranch
      ? [
          `git checkout -q -B ${shellQuote(plan.headBranch)}`,
          `git config ${shellQuote(`branch.${plan.headBranch}.remote`)} ${headRemote}`,
          `git config ${shellQuote(`branch.${plan.headBranch}.merge`)} ${shellQuote(`refs/heads/${plan.headBranch}`)}`,
        ]
      : []),
  ].join("\n")
  const result = await session.exec("sh", ["-c", script], {
    signal: options.abortSignal,
    cwd: "/workspace",
    env: { ...gitEnv, ...options.env },
    timeout: options.timeout,
  })
  if (result.exitCode !== 0) {
    throw agentDiagnostics.AGENT_R0071({ message: result.stderr || result.stdout || "[vitehub] git could not prepare pull request checkout." })
  }
  return true
}

function normalizeGitRemote(value: string): string {
  return value.trim().replace(/\.git$/, "").replace(/^git@github\.com:/, "https://github.com/").replace(/^https?:\/\/github\.com\//, "https://github.com/").toLowerCase()
}

function normalizePushRefspec(value: string, branch: string): string | undefined {
  const refspec = value.trim()
  if (refspec.startsWith("+")) return
  const [source, destination, ...extra] = refspec.split(":")
  if (!source || extra.length) return
  const expected = `refs/heads/${branch}`
  const sourceRef = source === "HEAD" ? expected : remoteRef(source)
  const destinationRef = destination === undefined ? sourceRef : remoteRef(destination)
  if (sourceRef === expected && destinationRef === expected) return expected
  return
}
