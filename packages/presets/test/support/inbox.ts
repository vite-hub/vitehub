import { DatabaseSync } from "node:sqlite"
import { codexDriver, defineAgent } from "@vite-hub/agent"
import { createLibsqlAgentState } from "@vite-hub/agent/state"
import { onTestFinished } from "vitest"
import { babysitter } from "../../src/babysitter.ts"
import { PullRequestInbox, type PullRequestInboxOptions } from "../../src/babysitter/inbox/store.ts"
import { createBabysitterRuntime, type BabysitterRuntimeOptions } from "../../src/babysitter/server.ts"
import type { GitHubHost } from "../../src/github/index.ts"
import { githubForge, type GitHubTestRoute } from "../fixtures/github-forge.ts"

export function openInbox(options: PullRequestInboxOptions): PullRequestInbox {
  const inbox = new PullRequestInbox(options.storage || options.path ? options : { path: ":memory:", ...options })
  onTestFinished(() => inbox.close())
  return inbox
}

export function openSqlite(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  onTestFinished(() => db.close())
  return db
}

export function openLibsqlState(url: string): ReturnType<typeof createLibsqlAgentState> {
  const state = createLibsqlAgentState({ url })
  onTestFinished(() => state.disconnect())
  return state
}

export function samplePullRequest(number = 7, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number,
    state: "open",
    user: { login: "onmax" },
    head: { sha: `head-${number}`, ref: `fix-${number}` },
    base: { sha: "base", ref: "main" },
    updated_at: "2026-09-13T10:00:00Z",
    ...patch,
  }
}

export function sampleGraphqlPullRequest(repository: string, number: number, patch: Record<string, unknown> = {}) {
  return {
    number,
    title: `PR ${number}`,
    isDraft: false,
    headRefOid: "a".repeat(40),
    headRefName: `fix-${number}`,
    baseRefName: "main",
    baseRefOid: "b".repeat(40),
    mergeable: "MERGEABLE",
    updatedAt: "2026-10-01T00:00:00Z",
    url: `https://github.com/${repository}/pull/${number}`,
    authorAssociation: "MEMBER",
    totalCommentsCount: 0,
    author: { login: "dev" },
    headRepository: { nameWithOwner: repository },
    labels: { nodes: [] },
    commits: { nodes: [] },
    latestReviews: { nodes: [] },
    reviewThreads: { nodes: [] },
    ...patch,
  }
}

export function openPullRequestsReply(variables: Record<string, string | null>, open: (repository: string, after: string | null) => { nodes: unknown[]; next?: string } | undefined) {
  const data: Record<string, unknown> = {}
  const errors: Array<{ type: string; path: string[]; message: string }> = []
  for (let index = 0; variables[`o${index}`] !== undefined; index++) {
    const repository = `${variables[`o${index}`]}/${variables[`n${index}`]}`
    const page = open(repository, variables[`a${index}`] ?? null)
    data[`r${index}`] = page ? { pullRequests: { nodes: page.nodes, pageInfo: { hasNextPage: !!page.next, endCursor: page.next ?? null } } } : null
    if (!page) errors.push({ type: "NOT_FOUND", path: [`r${index}`], message: `Could not resolve to a Repository with the name '${repository}'.` })
  }
  return errors.length ? { data, errors } : { data }
}

export function issueCommentEvent(repository: string, number: number, comment: Record<string, unknown>, action = "created"): Record<string, unknown> {
  return {
    repository: { full_name: repository },
    action,
    issue: { number, pull_request: {} },
    comment,
  }
}

export function checkRunEvent(repository: string, checkRun: Record<string, unknown>, action = "completed"): Record<string, unknown> {
  return {
    repository: { full_name: repository },
    action,
    check_run: checkRun,
  }
}

export function memoryMetaStore() {
  const values = new Map<string, unknown>()
  return {
    values,
    meta: async (key: string) => values.get(key),
    metaNumber: async (key: string) => {
      const value = values.get(key)
      return typeof value === "number" ? value : undefined
    },
    setMeta: async (key: string, value: unknown) => {
      values.set(key, value)
    },
  }
}

export async function createTestBabysitterRuntime(options: {
  repository?: string
  route?: GitHubTestRoute
  identity?: string
  agentOptions?: Record<string, unknown>
  runtime?: Partial<BabysitterRuntimeOptions>
} = {}) {
  const repository = options.repository ?? "acme/app"
  const { provider, calls } = await githubForge(options.route ?? (() => []))
  const github = { identity: () => options.identity ?? "repair-bot", forge: async () => provider } as unknown as GitHubHost
  const agent = defineAgent({
    name: "babysitter",
    extends: babysitter,
    options: { filter: {}, merge: false, ...options.agentOptions },
    driver: codexDriver({}),
  })
  const runtime = createBabysitterRuntime({
    agent,
    github,
    inboxPath: ":memory:",
    repositories: [repository],
    concurrency: 1,
    activityAuthors: [],
    stallMs: 200,
    ...options.runtime,
  })
  onTestFinished(() => runtime.inbox.close())
  return { runtime, calls, provider, github }
}
