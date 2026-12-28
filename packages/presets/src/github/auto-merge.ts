import { parseMarkdown } from "comark"
import html from "comark/plugins/html"
import linkify from "comark/plugins/linkify"
import type { ComarkPlugin, MarkdownExitPlugin, Node as MarkdownNode } from "comark"
import * as v from "valibot"
import { invariantError } from "@vite-hub/internal/invariant"
import { presetsErrorDiagnostics } from "../error-diagnostics.ts"
import { isRuntimeRecord as isRecord } from "../internal/runtime-type.ts"
import { forgeBranchRules, githubBranchRuleDetails, repoRef, type CiRunRef, type GitHubProvider, type ThreadRef } from "@vite-hub/forge"
import { checkLogExcerpt, compactCiLog, parseCheckLogSelection, type CheckLogExcerpt, type CheckLogSelection } from "./ci-logs.ts"
import type { GitHubHost } from "./host.ts"
import type { GitHubRepairCommit } from "./repair.ts"
import type { GitHubDependencyStatus } from "./install.ts"

interface GitHubMentionToken {
  attrSet: (name: string, value: string) => void
  children?: GitHubMentionToken[] | null
  content: string
  info: string
  markup: string
  type: string
}

interface GitHubMentionState {
  tokens: GitHubMentionToken[]
}

const actor = v.nullable(v.object({ login: v.string(), __typename: v.string() }))
const reviewSchema = v.object({ author: actor, state: v.string() })
const pageSchema = v.object({ hasNextPage: v.boolean(), endCursor: v.nullable(v.string()) })
const threadOutcomeCommentsSchema = v.object({
  viewer: v.object({ login: v.string() }),
  node: v.object({ comments: v.object({
    nodes: v.array(v.object({ body: v.string(), author: v.nullable(v.object({ login: v.string(), __typename: v.optional(v.string()) })) })),
    pageInfo: pageSchema,
  }) }),
})
const snapshotSchema = v.object({
  id: v.string(),
  number: v.number(),
  state: v.string(),
  isDraft: v.boolean(),
  headRefOid: v.string(),
  headRefName: v.string(),
  baseRefName: v.string(),
  baseRefOid: v.optional(v.string()),
  title: v.string(),
  body: v.string(),
  author: actor,
  authorAssociation: v.string(),
  isCrossRepository: v.boolean(),
  headRepository: v.nullable(v.object({ nameWithOwner: v.string() })),
  labels: v.object({ nodes: v.array(v.object({ name: v.string() })), pageInfo: pageSchema }),
  reviewDecision: v.nullable(v.string()),
  autoMergeRequest: v.nullable(v.object({ enabledAt: v.string() })),
  latestOpinionatedReviews: v.object({ nodes: v.array(reviewSchema), pageInfo: pageSchema }),
})
const repositorySchema = v.object({
  autoMergeAllowed: v.boolean(),
  squashMergeAllowed: v.boolean(),
  mergeCommitAllowed: v.boolean(),
  rebaseMergeAllowed: v.boolean(),
  deleteBranchOnMerge: v.boolean(),
  pullRequest: snapshotSchema,
})

/** Fresh state supplied to host admission checks. It never comes from the worker. */
export interface GitHubPullRequestOperationSnapshot {
  repository: string
  id: string
  number: number
  state: string
  isDraft: boolean
  headRefOid: string
  headRefName: string
  baseRefName: string
  baseRefOid?: string
  title: string
  body: string
  author: { login: string, __typename: string } | null
  authorAssociation: string
  isCrossRepository: boolean
  headRepository: { nameWithOwner: string } | null
  labels: string[]
  reviewDecision: string | null
  autoMergeRequest: { enabledAt: string } | null
}

export interface GitHubPullRequestOperationsOptions {
  repository: string
  number: number
  expectedHeadOid: string
  /** Exact assigned PR base commit for scoped regression comparison. */
  expectedBaseOid?: string
  /** Disabled unless explicitly enabled by the host. Never infer this from model output. */
  autoMerge?: boolean
  /** Recheck the configured channel filter against current PR state before each operation. */
  eligible?: (pullRequest: GitHubPullRequestOperationSnapshot) => boolean | Promise<boolean>
  /** Exact GitHub logins allowed by the explicit mention capability. Defaults to none. */
  mentionAllowlist?: readonly string[]
  /** Reject live GitHub mentions in ordinary comments. Defaults to false for generic callers. */
  restrictCommentMentions?: boolean
  /** Host-owned prefix that correlates comment webhooks with this worker's activity. */
  commentPrefix?: string
  /** Wrap the validated metadata PATCH at the point it is sent. */
  sendMetadata?: (update: { title?: string; body?: string }, send: () => Promise<void>) => Promise<void>
  /** Host-owned checkout push, already bound to its source branch and expected-head lease. */
  push?: () => Promise<string>
  /** Host-owned report of dependency inputs that changed since the last install. */
  checkDependencies?: () => Promise<GitHubDependencyStatus>
  /** Host-owned frozen installation after resolving dependency conflicts. */
  refreshDependencies?: () => Promise<void>
  /** Host-owned staging and commit in the assigned repair checkout. */
  commitRepair?: (input: GitHubRepairCommit) => Promise<string>
  signal?: AbortSignal
}

export type GitHubAutoMergeResult =
  | { status: "enabled" | "already-enabled" | "merged" }
  | { status: "blocked", reason: "disabled" | "draft" | "repository-disabled" | "required-checks-missing" | "changes-requested" | "stacked-branch-cleanup" | "merge-method-unavailable" }

export interface GitHubBaseCheckEvidence {
  repository: string
  headSha: string
  checkRuns: Record<string, unknown>[]
  statuses: Record<string, unknown>[]
  workflowRuns: Record<string, unknown>[]
  truncated: { checkRuns: boolean, statuses: boolean, workflowRuns: boolean }
}

/** How a review thread was answered. "fixed" may omit the reason; every other outcome states it. */
export const reviewThreadOutcomes = {
  fixed: "Fixed",
  disproved: "Disproved",
  declined: "Declined",
  "pre-existing": "Pre-existing",
  duplicate: "Duplicate",
} as const

export type ReviewThreadOutcome = keyof typeof reviewThreadOutcomes

export function isReviewThreadOutcome(value: string): value is ReviewThreadOutcome {
  return Object.hasOwn(reviewThreadOutcomes, value)
}

export interface ReviewThreadAnswer {
  outcome: ReviewThreadOutcome
  reason?: string
}

/**
 * Whether a reviewer labeled a finding P0 or P1 at the start of its body, as Codex's `![P1 Badge]`
 * image and Pullfrog's bold `**P1 · ...**` prefix do.
 */
export function reviewerLabeledSevere(body: unknown): boolean {
  return typeof body === "string" && /^[\s*_]*(?:<sub>\s*)*(?:!\[)?P[01]\b/i.test(body)
}

const severeDeclineReason = /^[\s*_]*P[01]\b/i

/**
 * `held` is true when the outcome was posted but the thread stays open for a person: the worker
 * declined a finding its reviewer labeled P0 or P1, and no person replied in the thread yet.
 */
export interface ReviewThreadResolution {
  held: boolean
}

export interface GitHubPullRequestOperations {
  requestAutoMerge(): Promise<GitHubAutoMergeResult>
  comment(body: string): Promise<void>
  mention(login: string, body: string): Promise<void>
  readCheckLogs(runId: number, selection?: CheckLogSelection): Promise<CheckLogExcerpt>
  readBaseCheckEvidence(): Promise<GitHubBaseCheckEvidence>
  readBaseCheckLogs(runId: number): Promise<CheckLogExcerpt & { repository: string, headSha: string }>
  /**
   * Posts the outcome and its reason as a thread reply, then resolves the thread. A declined P0 or P1 is
   * refused. Declining a finding its reviewer labeled P0 or P1 posts the reply and leaves the thread
   * open for a person, until a person replies in it.
   */
  resolveThread(id: string, answer?: ReviewThreadAnswer): Promise<ReviewThreadResolution>
  updateMetadata(input: { title?: string, body?: string }): Promise<void>
  push(): Promise<string>
  checkDependencies(): Promise<GitHubDependencyStatus>
  refreshDependencies(): Promise<void>
  commitRepair(input: GitHubRepairCommit): Promise<string>
}

const snapshotQuery = `query PullRequestOperationSnapshot($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    autoMergeAllowed squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed deleteBranchOnMerge
    pullRequest(number:$number){
      id number state isDraft headRefOid headRefName baseRefName baseRefOid title body
      author{login __typename} authorAssociation isCrossRepository headRepository{nameWithOwner}
      labels(first:100){nodes{name} pageInfo{hasNextPage endCursor}}
      reviewDecision autoMergeRequest{enabledAt}
      latestOpinionatedReviews(first:100){nodes{author{login __typename} state} pageInfo{hasNextPage endCursor}}
    }
  }
}`

function nonempty(value: string, name: string): string {
  if (!value.trim()) throw presetsErrorDiagnostics.PRESETS_PULL_REQUEST_INPUT_EMPTY({ name })
  return value
}

const githubLoginPattern = /^(?=.{1,39}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]{3,8})?$/
const githubMentionPattern = /(^|[^A-Za-z0-9@])@([A-Za-z0-9][A-Za-z0-9_-]{0,38}\/ent:[A-Za-z0-9][A-Za-z0-9_-]*|\/ent:[A-Za-z0-9][A-Za-z0-9_-]*|[A-Za-z0-9][A-Za-z0-9_-]{0,38}(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)?)(?=$|[^A-Za-z0-9_-])/g

export function normalizeGitHubMentionAllowlist(logins: readonly string[] = []): string[] {
  const normalized = new Set<string>()
  for (const login of logins) {
    const value = login.trim().toLowerCase()
    if (githubLoginPattern.test(value)) normalized.add(value)
  }
  return [...normalized]
}

const htmlAtEntityPattern = /&(?:#(?:0*64|x0*40)|commat);/i
const githubMentionPlugins: ComarkPlugin[] = [linkify({ fuzzyLink: true, urlAuth: true }), html(), {
  name: "github-mention-comments",
  markdownItPlugins: [((md) => {
    md.core.ruler.after("linkify", "github-mention-comments", (state: GitHubMentionState) => {
      for (const token of state.tokens) {
        if (!token.children) continue
        token.children = token.children.filter(child => child.type !== "html_inline" || !child.content.startsWith("<!--"))
        for (let index = 0; index < token.children.length; index++) {
          const child = token.children[index]!
          if (child.type === "link_open" && child.info === "auto") child.attrSet("data-github-autolink", "true")
          const label = token.children[index - 1]
          const suffix = token.children[index + 1]
          if (child.type === "link_close" && child.markup === "linkify" && label?.type === "text" && /^(?:https?:\/\/|www\.)/i.test(label.content) && suffix?.type === "text") {
            suffix.content = suffix.content.replace(/^["'][^\s<>]*/, "")
          }
        }
      }
    })
  }) satisfies MarkdownExitPlugin],
}]
const githubMentionParseOptions = {
  registerDefaultPlugins: false,
  plugins: githubMentionPlugins,
  autoClose: false,
  autoUnwrap: false,
}

async function githubMentionTokens(body: string): Promise<string[]> {
  if (!body.includes("@") && !(body.includes("&") && htmlAtEntityPattern.test(body))) return []
  const document = await parseMarkdown(body, githubMentionParseOptions)
  const mentions: string[] = []
  function collectMentions(node: MarkdownNode): void {
    if (typeof node === "string") {
      if (!node.includes("@")) return
      // Consume plain words too, so a failed email match never retries every suffix.
      const text = node.replace(/[A-Za-z0-9._+-]+(@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)?/g,
        (word, domain) => domain && /[A-Za-z0-9]$/.test(domain) ? " " : word)
      for (const match of text.matchAll(githubMentionPattern)) mentions.push(match[2]!.toLowerCase())
      return
    }
    const [tag, attributes, ...children] = node
    if (tag === "code" || tag === "pre" || tag === null) return
    if (tag === "a" && children.length === 1) {
      const label = String(children[0])
      if (attributes["data-github-autolink"] === "true" && /^(?:[A-Za-z][A-Za-z0-9+.-]*:|www\.)/i.test(label)) return
      if (label === attributes.href && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(label)) return
    }
    children.forEach(collectMentions)
  }
  document.nodes.forEach(collectMentions)
  return mentions
}

async function hasGitHubMention(body: string): Promise<boolean> {
  return (await githubMentionTokens(body)).length > 0
}

/**
 * Host-only PR operations. Keep the GitHub host and its credentials out of the
 * worker environment. Expose selected methods as capabilities, never `forge()` or access.
 * Native auto-merge remains subject to GitHub's branch rules after it is enabled.
 * This module does not approve reviews, merge directly, or delete branches.
 */
export function createGitHubPullRequestOperations(
  github: Pick<GitHubHost, "forge">,
  options: GitHubPullRequestOperationsOptions,
): GitHubPullRequestOperations {
  const [owner, name, extra] = options.repository.split("/")
  if (!owner || !name || extra !== undefined || !/^[\w.-]+\/[\w.-]+$/.test(options.repository)) throw invariantError("the Babysitter passes the owner/name repository of a pull request that it read from GitHub")
  if (!Number.isSafeInteger(options.number) || options.number <= 0) throw invariantError("the Babysitter passes the positive number of a pull request that it read from GitHub")
  if (!/^[a-f\d]{40}$/i.test(options.expectedHeadOid)) throw invariantError("the Babysitter passes the full head commit SHA of a pull request that it read from GitHub")
  if (options.expectedBaseOid !== undefined && !/^[a-f\d]{40}$/i.test(options.expectedBaseOid)) throw invariantError("the Babysitter passes the full base commit SHA of a pull request that it read from GitHub")
  const repository = options.repository
  const mentionAllowlist = new Set(normalizeGitHubMentionAllowlist(options.mentionAllowlist))
  let expectedHeadOid = options.expectedHeadOid
  const signal = options.signal
  const logLimit = 200_000

  /** One provider for each request group, so the host can check its lease and refresh credentials. */
  async function forge() {
    signal?.throwIfAborted()
    const provider = await github.forge({ repository, signal })
    const repo = repoRef(provider, repository)
    const pullRequest: ThreadRef = { forge: provider.forge, instance: provider.instance, repo, kind: "pull_request", number: String(options.number) }
    return { provider, repo, pullRequest }
  }

  async function graphQL(query: string, variables: Record<string, string | number | null> = {}): Promise<unknown> {
    const { provider } = await forge()
    const operationName = /\b(?:query|mutation)\s+([A-Za-z0-9_]+)/.exec(query)?.[1]
    const response = (await provider.request<unknown>("POST", "/graphql", { body: { query, variables, ...(operationName ? { operationName } : {}) }, signal })).data
    if (isRecord(response) && Array.isArray(response.errors) && response.errors.length) {
      const messages = response.errors.map(error => isRecord(error) && typeof error.message === "string" ? error.message : String(error)).join("; ")
      throw presetsErrorDiagnostics.PRESETS_GITHUB_GRAPHQL_FAILED({ errors: messages })
    }
    return isRecord(response) && "data" in response ? response.data : response
  }

  /** Every comment of a review thread and the credential's login. forges only reads the first 100 comments in a thread. */
  async function threadComments(id: string) {
    const comments: v.InferOutput<typeof threadOutcomeCommentsSchema>["node"]["comments"]["nodes"] = []
    let viewer = ""
    let after: string | null = null
    const cursors = new Set<string>()
    do {
      const data: v.InferOutput<typeof threadOutcomeCommentsSchema> = v.parse(threadOutcomeCommentsSchema, await graphQL(`query ReviewThreadOutcomeComments($id:ID!,$after:String){viewer{login} node(id:$id){... on PullRequestReviewThread{comments(first:100,after:$after){nodes{body author{login __typename}} pageInfo{hasNextPage endCursor}}}}}`, { id, after }))
      viewer = data.viewer.login
      comments.push(...data.node.comments.nodes)
      if (!data.node.comments.pageInfo.hasNextPage) break
      after = data.node.comments.pageInfo.endCursor
      if (!after || cursors.has(after)) throw presetsErrorDiagnostics.PRESETS_REVIEW_CURSOR_INVALID()
      cursors.add(after)
    } while (after)
    return { viewer, comments }
  }

  async function snapshot() {
    const data = v.parse(v.object({ repository: repositorySchema }), await graphQL(snapshotQuery, { owner: owner!, name: name!, number: options.number }))
    const pullRequest = data.repository.pullRequest
    if (pullRequest.headRefOid !== expectedHeadOid) throw presetsErrorDiagnostics.PRESETS_OPERATION_HEAD_CHANGED()
    if (pullRequest.state !== "OPEN") throw presetsErrorDiagnostics.PRESETS_OPERATION_PULL_REQUEST_CLOSED()
    const labels = pullRequest.labels.nodes.map(label => label.name)
    let page = pullRequest.labels.pageInfo
    const cursors = new Set<string>()
    while (page.hasNextPage) {
      const cursor = page.endCursor
      if (!cursor || cursors.has(cursor)) throw presetsErrorDiagnostics.PRESETS_GITHUB_PAGINATION_INVALID({ detail: "returned an invalid label cursor" })
      cursors.add(cursor)
      const result = v.parse(v.object({ node: v.object({ labels: v.object({ nodes: v.array(v.object({ name: v.string() })), pageInfo: pageSchema }) }) }), await graphQL(`query PullRequestOperationLabels($id:ID!,$cursor:String!){node(id:$id){... on PullRequest{labels(first:100,after:$cursor){nodes{name} pageInfo{hasNextPage endCursor}}}}}`, { id: pullRequest.id, cursor }))
      labels.push(...result.node.labels.nodes.map(label => label.name))
      page = result.node.labels.pageInfo
    }
    const reviews = [...pullRequest.latestOpinionatedReviews.nodes]
    page = pullRequest.latestOpinionatedReviews.pageInfo
    const reviewCursors = new Set<string>()
    while (page.hasNextPage) {
      const cursor = page.endCursor
      if (!cursor || reviewCursors.has(cursor)) throw presetsErrorDiagnostics.PRESETS_GITHUB_PAGINATION_INVALID({ detail: "returned an invalid review cursor" })
      reviewCursors.add(cursor)
      const result = v.parse(v.object({ node: v.object({ latestOpinionatedReviews: v.object({ nodes: v.array(reviewSchema), pageInfo: pageSchema }) }) }), await graphQL(`query PullRequestOperationReviews($id:ID!,$cursor:String!){node(id:$id){... on PullRequest{latestOpinionatedReviews(first:100,after:$cursor){nodes{author{login __typename} state} pageInfo{hasNextPage endCursor}}}}}`, { id: pullRequest.id, cursor }))
      reviews.push(...result.node.latestOpinionatedReviews.nodes)
      page = result.node.latestOpinionatedReviews.pageInfo
    }
    const { latestOpinionatedReviews: _reviews, labels: _labels, ...fields } = pullRequest
    if (options.eligible && !await options.eligible({ ...fields, repository, labels })) throw presetsErrorDiagnostics.PRESETS_OPERATION_FILTER_MISMATCH()
    return { ...data.repository, pullRequest: { ...fields, latestOpinionatedReviews: { nodes: reviews, pageInfo: { hasNextPage: false, endCursor: null } }, labels: pullRequest.labels } }
  }

  async function requestAutoMerge(): Promise<GitHubAutoMergeResult> {
    if (options.autoMerge !== true) return { status: "blocked", reason: "disabled" }
    const current = await snapshot()
    const pullRequest = current.pullRequest
    if (pullRequest.isDraft) return { status: "blocked", reason: "draft" }
    if (!current.autoMergeAllowed) return { status: "blocked", reason: "repository-disabled" }
    const { provider, repo } = await forge()
    const rules = await forgeBranchRules(provider, repo, pullRequest.baseRefName, { signal })
    const details = githubBranchRuleDetails(rules)
    if (!rules.requiredChecks.length && !details.requiredWorkflows) return { status: "blocked", reason: "required-checks-missing" }
    const reviews = pullRequest.latestOpinionatedReviews.nodes
    if (pullRequest.reviewDecision === "CHANGES_REQUESTED" || reviews.some(review => review.state === "CHANGES_REQUESTED" && review.author?.__typename !== "Bot")) return { status: "blocked", reason: "changes-requested" }
    async function preservesChildren(state: typeof current): Promise<boolean> {
      if (!state.deleteBranchOnMerge || state.pullRequest.headRepository?.nameWithOwner.toLowerCase() !== repository.toLowerCase()) return true
      const children = v.parse(v.object({ repository: v.object({ pullRequests: v.object({ totalCount: v.number() }) }) }), await graphQL(`query PullRequestOperationChildren($owner:String!,$name:String!,$base:String!){repository(owner:$owner,name:$name){pullRequests(first:1,states:OPEN,baseRefName:$base){totalCount}}}`, { owner: owner!, name: name!, base: state.pullRequest.headRefName }))
      return children.repository.pullRequests.totalCount === 0
    }
    if (!await preservesChildren(current)) return { status: "blocked", reason: "stacked-branch-cleanup" }
    if (pullRequest.autoMergeRequest) return { status: "already-enabled" }
    const method = ([
      ["SQUASH", "squash", current.squashMergeAllowed],
      ["MERGE", "merge", current.mergeCommitAllowed],
      ["REBASE", "rebase", current.rebaseMergeAllowed],
    ] as const).find(([, ruleMethod, enabled]) => enabled && (!details.mergeMethods || details.mergeMethods.includes(ruleMethod)))?.[0]
    if (!method) return { status: "blocked", reason: "merge-method-unavailable" }
    const finalState = await snapshot()
    if (finalState.pullRequest.headRefOid !== pullRequest.headRefOid
      || finalState.pullRequest.baseRefName !== pullRequest.baseRefName) {
      throw presetsErrorDiagnostics.PRESETS_AUTO_MERGE_REF_CHANGED()
    }
    if (finalState.pullRequest.isDraft) return { status: "blocked", reason: "draft" }
    if (finalState.pullRequest.reviewDecision === "CHANGES_REQUESTED"
      || finalState.pullRequest.latestOpinionatedReviews.nodes.some(review => review.state === "CHANGES_REQUESTED" && review.author?.__typename !== "Bot")) return { status: "blocked", reason: "changes-requested" }
    if (!await preservesChildren(finalState)) return { status: "blocked", reason: "stacked-branch-cleanup" }
    const result = v.parse(v.object({ enablePullRequestAutoMerge: v.object({ pullRequest: v.object({ id: v.string(), state: v.string(), headRefOid: v.string(), autoMergeRequest: v.nullable(v.object({ enabledAt: v.string() })) }) }) }), await graphQL(`mutation EnablePullRequestAutoMerge($id:ID!,$method:PullRequestMergeMethod!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$method,expectedHeadOid:$head}){pullRequest{id state headRefOid autoMergeRequest{enabledAt}}}}`, { id: pullRequest.id, method, head: pullRequest.headRefOid }))
    const confirmed = result.enablePullRequestAutoMerge.pullRequest
    if (confirmed.id !== pullRequest.id || confirmed.headRefOid !== pullRequest.headRefOid) throw presetsErrorDiagnostics.PRESETS_AUTO_MERGE_HEAD_UNCONFIRMED()
    if (confirmed.state === "MERGED") return { status: "merged" }
    if (confirmed.state !== "OPEN" || !confirmed.autoMergeRequest) throw presetsErrorDiagnostics.PRESETS_AUTO_MERGE_UNCONFIRMED()
    return { status: "enabled" }
  }

  async function exactBaseSnapshot(): Promise<string> {
    if (!options.expectedBaseOid) throw presetsErrorDiagnostics.PRESETS_OPERATION_BASE_MISSING()
    const { pullRequest } = await snapshot()
    if (pullRequest.baseRefOid === options.expectedBaseOid) return options.expectedBaseOid
    const { provider } = await forge()
    const comparison = (await provider.request<unknown>("GET", `/repos/${repository}/compare/${options.expectedBaseOid}...${pullRequest.baseRefName}`, { query: { per_page: 1 }, signal })).data
    if (isRecord(comparison) && (comparison.status === "ahead" || comparison.status === "identical") && comparison.behind_by === 0) return options.expectedBaseOid
    throw presetsErrorDiagnostics.PRESETS_OPERATION_BASE_CHANGED()
  }

  /** The workflow run, read as GitHub reports it, for its head and pull requests. */
  async function readRun(runId: number) {
    if (!Number.isSafeInteger(runId) || runId <= 0) throw presetsErrorDiagnostics.PRESETS_WORKFLOW_RUN_ID_INVALID()
    const { provider, repo } = await forge()
    const ref: CiRunRef = { forge: provider.forge, instance: provider.instance, repo, id: String(runId) }
    const run = await provider.ci.getRun(ref, { signal })
    return { provider, run: { ref, raw: run.raw } }
  }

  const jobLogCache = new Map<string, { log: Promise<string>, size: number }>()
  let jobLogCacheBytes = 0

  /** The compacted log of one failed job, fetched once while it stays in the bounded cache. */
  function jobLog(provider: GitHubProvider, job: { ref: CiRunRef, name: string }): Promise<string> {
    const key = String(job.ref.id)
    const cached = jobLogCache.get(key)
    if (cached) return cached.log
    const entry: { log: Promise<string>, size: number } = { size: 0, log: Promise.resolve("") }
    entry.log = (async () => {
      const text = `## ${job.name}\n${compactCiLog(await new Response(await provider.ci.log(job.ref, { signal })).text())}`
      if (jobLogCache.get(key) !== entry) return text
      entry.size = text.length * 2
      jobLogCacheBytes += entry.size
      while (jobLogCache.size > 1 && (jobLogCache.size > 16 || jobLogCacheBytes > 8_000_000)) {
        const [oldest, evicted] = jobLogCache.entries().next().value!
        jobLogCache.delete(oldest)
        jobLogCacheBytes -= evicted.size
      }
      return text
    })()
    entry.log.catch(() => {
      if (jobLogCache.get(key) !== entry) return
      jobLogCache.delete(key)
      jobLogCacheBytes -= entry.size
    })
    jobLogCache.set(key, entry)
    return entry.log
  }

  /** The compacted logs of the failed jobs of one run, each under a `## <job>` heading. */
  async function failedJobLogs(provider: GitHubProvider, run: { ref: CiRunRef }): Promise<string> {
    const failed: { ref: CiRunRef, name: string }[] = []
    for await (const job of provider.ci.jobs(run.ref, { signal })) {
      if (job.state === "failure") failed.push(job)
    }
    const logs = Array.from<string>({ length: failed.length })
    let next = 0
    await Promise.all(Array.from({ length: Math.min(3, failed.length) }, async () => {
      while (next < failed.length) {
        const index = next++
        logs[index] = await jobLog(provider, failed[index]!)
      }
    }))
    return logs.join("\n")
  }

  return {
    requestAutoMerge,
    async readBaseCheckEvidence() {
      const base = await exactBaseSnapshot()
      const { provider, repo } = await forge()
      const [checks, runsResponse] = await Promise.all([
        provider.checks.list(repo, base, { signal }),
        provider.request<unknown>("GET", `/repos/${repository}/actions/runs`, { query: { head_sha: base, per_page: 100 }, signal }),
      ])
      if (checks.warnings?.length) throw presetsErrorDiagnostics.PRESETS_CHECKS_READ_INCOMPLETE({ warnings: checks.warnings.map(warning => warning.message).join("; ") })
      const checkRuns = checks.items.filter(check => check.ref.type === "check_run").map(check => v.parse(v.object({ id: v.number(), head_sha: v.string(), name: v.string(), status: v.string(), conclusion: v.nullish(v.string()), details_url: v.nullish(v.string()), html_url: v.optional(v.string()) }), check.raw))
      const statuses = checks.items.filter(check => check.ref.type === "status").map(check => v.parse(v.object({ id: v.number(), sha: v.optional(v.string()), context: v.string(), state: v.string(), description: v.nullish(v.string()), target_url: v.nullish(v.string()) }), check.raw))
      const runs = v.parse(v.object({ total_count: v.number(), workflow_runs: v.array(v.object({ id: v.number(), head_sha: v.string(), repository: v.object({ full_name: v.string() }), status: v.string(), conclusion: v.nullish(v.string()), name: v.optional(v.string()), html_url: v.optional(v.string()) })) }), runsResponse.data)
      await exactBaseSnapshot()
      const currentRuns = checkRuns.filter(check => check.head_sha === base)
      return { repository, headSha: base,
        checkRuns: currentRuns.slice(0, 100),
        statuses: statuses.filter(status => status.sha === undefined || status.sha === base).slice(0, 100).map(status => ({ ...status, sha: base })),
        workflowRuns: runs.workflow_runs.filter(run => run.head_sha === base && run.repository.full_name.toLowerCase() === repository.toLowerCase()).slice(0, 100),
        truncated: { checkRuns: currentRuns.length > 100, statuses: statuses.length > 100, workflowRuns: runs.total_count > 100 } }
    },
    async readBaseCheckLogs(runId) {
      if (!Number.isSafeInteger(runId) || runId <= 0) throw presetsErrorDiagnostics.PRESETS_WORKFLOW_RUN_ID_INVALID()
      const base = await exactBaseSnapshot()
      const { provider, run } = await readRun(runId)
      const raw = v.parse(v.object({ head_sha: v.string(), repository: v.object({ full_name: v.string() }) }), run.raw)
      if (raw.head_sha !== base || raw.repository.full_name.toLowerCase() !== repository.toLowerCase()) {
        throw presetsErrorDiagnostics.PRESETS_WORKFLOW_RUN_BASE_MISMATCH()
      }
      const logs = await failedJobLogs(provider, run)
      await exactBaseSnapshot()
      return { repository, headSha: base, ...checkLogExcerpt(logs, logLimit) }
    },
    async readCheckLogs(runId, selection = {}) {
      if (!Number.isSafeInteger(runId) || runId <= 0) throw presetsErrorDiagnostics.PRESETS_WORKFLOW_RUN_ID_INVALID()
      const lines = parseCheckLogSelection(selection)
      await snapshot()
      const { provider, run } = await readRun(runId)
      const raw = v.parse(v.object({
        head_sha: v.string(),
        repository: v.object({ full_name: v.string() }),
        pull_requests: v.array(v.object({ number: v.number(), head: v.object({ sha: v.string() }) })),
      }), run.raw)
      if (raw.repository.full_name.toLowerCase() !== repository.toLowerCase()
        || !(raw.head_sha === expectedHeadOid || raw.pull_requests.some(pr => pr.number === options.number && pr.head.sha === expectedHeadOid))) {
        throw presetsErrorDiagnostics.PRESETS_WORKFLOW_RUN_HEAD_MISMATCH()
      }
      return checkLogExcerpt(await failedJobLogs(provider, run), logLimit, lines)
    },
    async comment(body) {
      nonempty(body, "Comment")
      if (options.restrictCommentMentions && await hasGitHubMention(body)) throw presetsErrorDiagnostics.PRESETS_COMMENT_MENTION_FORBIDDEN()
      await snapshot()
      const { provider, pullRequest } = await forge()
      await provider.threads.createComment(pullRequest, `${options.commentPrefix ?? ""}${body}`, { signal })
    },
    async mention(login, body) {
      const targetLogin = nonempty(login, "GitHub login")
      if (!githubLoginPattern.test(targetLogin) || !mentionAllowlist.has(targetLogin.toLowerCase())) {
        throw presetsErrorDiagnostics.PRESETS_MENTION_LOGIN_NOT_ALLOWED()
      }
      const message = nonempty(body, "Mention body")
      if (await hasGitHubMention(message)) throw presetsErrorDiagnostics.PRESETS_MENTION_BODY_MENTION()
      await snapshot()
      const { provider, pullRequest } = await forge()
      await provider.threads.createComment(pullRequest, `${options.commentPrefix ?? ""}@${targetLogin}\n\n${message}`, { signal })
    },
    async resolveThread(id, answer) {
      nonempty(id, "Review thread ID")
      const outcome = answer?.outcome
      if (outcome !== undefined && !isReviewThreadOutcome(outcome)) throw presetsErrorDiagnostics.PRESETS_REVIEW_OUTCOME_INVALID()
      const reason = answer?.reason?.trim()
      if (outcome !== undefined && outcome !== "fixed" && !reason) throw presetsErrorDiagnostics.PRESETS_REVIEW_REASON_REQUIRED({ outcome })
      if (outcome === "declined" && severeDeclineReason.test(reason ?? "")) throw presetsErrorDiagnostics.PRESETS_REVIEW_SEVERE_DECLINED()
      const body = outcome === undefined ? undefined : `${options.commentPrefix ?? ""}<!-- vitehub-babysitter-outcome:${outcome} -->\n**${reviewThreadOutcomes[outcome]}.**${reason ? ` ${reason}` : ""}`
      if (body !== undefined && options.restrictCommentMentions && await hasGitHubMention(body)) throw presetsErrorDiagnostics.PRESETS_REVIEW_MENTION_FORBIDDEN()
      await snapshot()
      const reader = await forge()
      const found = await (async () => {
        for await (const thread of reader.provider.threads.reviewThreads(reader.pullRequest, { signal })) {
          if (thread.id === id) return thread
        }
      })()
      if (!found) throw presetsErrorDiagnostics.PRESETS_REVIEW_THREAD_NOT_FOUND()
      if (found.resolved && body === undefined) return { held: false }
      const thread = body === undefined ? undefined : await threadComments(id)
      const answered = body === undefined || thread!.comments.some(comment => comment.author?.login === thread!.viewer && comment.body === body)
      const [opening, ...replies] = thread?.comments ?? []
      const held = outcome === "declined" && reviewerLabeledSevere(opening?.body)
        && !replies.some(comment => comment.author && comment.author.login !== thread!.viewer && comment.author.__typename !== "Bot")
      const first = found.comments[0]
      if (!answered && !first) throw presetsErrorDiagnostics.PRESETS_REVIEW_COMMENT_MISSING()
      if (found.resolved && answered) return { held: false }
      await snapshot()
      const { provider: writer, pullRequest } = await forge()
      if (!answered && first && body !== undefined) {
        await writer.threads.replyToReviewComment(pullRequest, first, body, { signal })
      }
      if (held) return { held: true }
      if (!found.resolved) await writer.threads.resolveReviewThread(pullRequest, id, { signal })
      return { held: false }
    },
    async updateMetadata(input) {
      if (input.title === undefined && input.body === undefined) throw presetsErrorDiagnostics.PRESETS_PULL_REQUEST_UPDATE_EMPTY()
      const update: { title?: string, body?: string } = {}
      if (input.title !== undefined) update.title = nonempty(input.title, "Title")
      const current = await snapshot()
      if (input.body !== undefined) {
        if (options.restrictCommentMentions) {
          const existing = new Set(await githubMentionTokens(current.pullRequest.body))
          const added = (await githubMentionTokens(input.body)).find((mention) => !existing.has(mention))
          if (added) throw presetsErrorDiagnostics.PRESETS_PULL_REQUEST_BODY_MENTION()
        }
        update.body = input.body
        const rechecked = await snapshot()
        if (rechecked.pullRequest.body !== current.pullRequest.body) throw presetsErrorDiagnostics.PRESETS_PULL_REQUEST_BODY_CHANGED()
      }
      const { provider, pullRequest } = await forge()
      const send = async () => { await provider.threads.update(pullRequest, update, { signal }) }
      if (options.sendMetadata) await options.sendMetadata(update, send)
      else await send()
    },
    async checkDependencies() {
      return await options.checkDependencies?.() ?? { current: true, changedInputs: [], reason: "This worker has no host dependency install." }
    },
    async refreshDependencies() {
      if (!options.refreshDependencies) throw presetsErrorDiagnostics.PRESETS_OPERATION_UNAVAILABLE({ operation: "dependency refresh" })
      await snapshot()
      await options.refreshDependencies()
    },
    async commitRepair(input) {
      if (!options.commitRepair) throw presetsErrorDiagnostics.PRESETS_OPERATION_UNAVAILABLE({ operation: "host-owned commit" })
      await snapshot()
      signal?.throwIfAborted()
      return await options.commitRepair(input)
    },
    async push() {
      if (!options.push) throw presetsErrorDiagnostics.PRESETS_OPERATION_UNAVAILABLE({ operation: "host-owned push" })
      await snapshot()
      signal?.throwIfAborted()
      const pushedHead = await options.push()
      if (!/^[a-f\d]{40}$/i.test(pushedHead)) throw invariantError("the GitHub host push returns a checked full commit SHA")
      expectedHeadOid = pushedHead
      return pushedHead
    },
  }
}
