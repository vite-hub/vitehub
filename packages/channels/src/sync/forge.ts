import type { ForgeProvider, RepoRef, Webhook, WebhookInput } from "forges"
import { forgeErrorStatus } from "@vite-hub/internal/forge"
import { isRecord } from "@vite-hub/internal/object"

import { channelErrors } from "../error-diagnostics.ts"
import { rejectForgeChannelImport } from "../runtime/forge-module.ts"
import type { ChannelSyncPlan, ChannelSyncProvider } from "./definition.ts"

const loadForge = () => import("@vite-hub/forge").catch(rejectForgeChannelImport)
const forgeSyncConcurrency = 8

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let failure: { error: unknown } | undefined
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure && next < items.length) {
      const index = next++
      try {
        results[index] = await worker(items[index]!, index)
      } catch (error) {
        failure ??= { error }
      }
    }
  }))
  if (failure) throw failure.error
  return results
}

type ForgeSyncEvent = "comment" | "review" | "review_comment"

interface ForgeSyncPullRequestOptions {
  reconcile?: boolean | {
    events?: readonly string[]
    mentions?: readonly string[]
    comments?: boolean | { events?: readonly ForgeSyncEvent[] }
    triggers?: readonly { events: readonly ForgeSyncEvent[] }[]
  }
}

export interface ForgeChannelSyncOptions {
  forge: "gitlab" | "forgejo"
  baseUrl?: string
  token?: string
  webhookSecret?: string
  repositories?: readonly string[]
  pullRequest?: boolean | ForgeSyncPullRequestOptions
  activity?: boolean
}

const nativeEvents = {
  gitlab: {
    comment: ["note_events", "confidential_note_events"],
    review: ["merge_requests_events"],
    review_comment: ["note_events"],
    state_change: ["issues_events", "confidential_issues_events", "merge_requests_events"],
  },
  forgejo: {
    comment: ["issue_comment", "pull_request_comment"],
    review: ["pull_request_review"],
    review_comment: ["pull_request_review"],
    state_change: ["issues", "pull_request", "pull_request_sync"],
  },
} as const

type ChannelEvent = keyof typeof nativeEvents.gitlab

function channelEvents(options: ForgeChannelSyncOptions): ChannelEvent[] {
  const events = new Set<ChannelEvent>()
  if (options.activity) events.add("state_change")
  if (options.pullRequest) {
    events.add("comment")
    const reconcile = options.pullRequest === true ? undefined : options.pullRequest.reconcile
    if (reconcile) {
      if (reconcile === true || reconcile.events === undefined || reconcile.events.length) events.add("state_change")
      if (reconcile !== true) {
        const triggers = reconcile.triggers ?? [
          ...(reconcile.comments ? [{ events: reconcile.comments === true ? undefined : reconcile.comments.events }] : []),
          ...(reconcile.mentions?.length ? [{ events: undefined }] : []),
        ]
        for (const trigger of triggers) {
          for (const event of trigger.events ?? ["comment", "review", "review_comment"]) events.add(event)
        }
      }
    }
  }
  return [...events].sort()
}

function canonicalForgejoEvents(values: readonly string[]): string[] {
  const groups = new Map([
    ["issues", ["issues", "issue_assign", "issue_label", "issue_milestone", "issue_comment"]],
    ["pull_request", ["pull_request", "pull_request_assign", "pull_request_label", "pull_request_milestone", "pull_request_sync", "pull_request_comment", "pull_request_review_approved", "pull_request_review_rejected", "pull_request_review_comment", "pull_request_review_request"]],
    ["pull_request_review", ["pull_request_review_approved", "pull_request_review_rejected", "pull_request_review_comment"]],
  ])
  return sorted(values.flatMap(value => groups.get(value) ?? [value]))
}

function sorted(values: readonly string[]): string[] { return [...new Set(values)].sort() }
function same(values: readonly string[], expected: readonly string[]): boolean {
  return JSON.stringify(sorted(values)) === JSON.stringify(sorted(expected))
}

function repositoryNames(options: ForgeChannelSyncOptions): string[] | undefined {
  if (options.repositories === undefined) return
  if (!Array.isArray(options.repositories) || options.repositories.length === 0) {
    throw channelErrors.CHANNEL_FORGE_SYNC_REPOSITORIES_INVALID({ detail: "must be a non-empty repository list." })
  }
  for (const repository of options.repositories) {
    if (typeof repository !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/.test(repository)
      || repository.split("/").some(part => part === "." || part === ".." || part.endsWith(".git"))
      || (options.forge === "forgejo" && repository.split("/").length !== 2)) {
      throw channelErrors.CHANNEL_FORGE_SYNC_REPOSITORIES_INVALID({ detail: "requires owner/name paths. GitLab paths can include nested groups." })
    }
  }
  return sorted(options.repositories)
}

function redact(value: string, options: ForgeChannelSyncOptions): string {
  let result = value
  for (const secret of [options.token, options.webhookSecret]) {
    if (secret) result = result.split(secret).join("[redacted]")
  }
  return result
}

function state(hook: Webhook, options: ForgeChannelSyncOptions) {
  return {
    id: redact(hook.ref.id, options), url: redact(hook.url, options),
    events: sorted(hook.events).map(value => redact(value, options)),
    nativeEvents: sorted(hook.nativeEvents).map(value => redact(value, options)),
    active: hook.active, contentType: hook.contentType,
  }
}

function repoRef(provider: ForgeProvider, repository: string): RepoRef {
  const parts = repository.split("/")
  return { forge: provider.forge, instance: provider.instance, name: parts.pop()!, owner: parts.join("/") }
}

async function matchingHook(provider: ForgeProvider, repository: string, url: string, options: ForgeChannelSyncOptions): Promise<Webhook | undefined> {
  const hooks: Webhook[] = []
  for await (const hook of provider.webhooks.list(repoRef(provider, repository))) {
    if (hook.url === url) hooks.push(hook)
  }
  if (hooks.length > 1) {
    throw channelErrors.CHANNEL_FORGE_SYNC_DUPLICATE_HOOKS({ repository: redact(repository, options) })
  }
  return hooks[0]
}

interface RepositoryChange {
  repository: string
  hook?: Webhook
  reasons: string[]
}

interface SyncOperation {
  url: string
  changes: RepositoryChange[]
}

function gitlabHookFetch(fetchImpl: typeof fetch, enabled: readonly string[]): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    if (request.method !== "POST" && request.method !== "PUT") return await fetchImpl(input, init)
    const body: unknown = await request.json()
    if (!isRecord(body)) throw (await loadForge()).forgeResponseError("Invalid Forge webhook request body.")
    const flags = Object.fromEntries(["push_events", ...enabled].map(event => [event, false]))
    return await fetchImpl(new Request(request, { method: request.method, body: JSON.stringify({ ...flags, ...body }) }))
  }
}

export function createForgeChannelSyncProvider(options: ForgeChannelSyncOptions): ChannelSyncProvider {
  const repositories = repositoryNames(options)
  if (repositories && !options.token) {
    throw channelErrors.CHANNEL_FORGE_SYNC_CREDENTIAL_MISSING({ option: "token", variable: `VITEHUB_${options.forge.toUpperCase()}_TOKEN` })
  }
  if (repositories && !options.webhookSecret) {
    throw channelErrors.CHANNEL_FORGE_SYNC_CREDENTIAL_MISSING({ option: "webhookSecret", variable: `VITEHUB_${options.forge.toUpperCase()}_WEBHOOK_SECRET` })
  }
  let instance: string | undefined
  if (repositories) {
    const invalid = () => channelErrors.CHANNEL_FORGE_BASE_URL_INVALID()
    let url: URL
    try {
      url = new URL(options.baseUrl || (options.forge === "gitlab" ? "https://gitlab.com" : "https://codeberg.org"))
    }
    catch {
      throw invalid()
    }
    if (url.username || url.password || url.search || url.hash) throw invalid()
    instance = url.href.replace(/\/+$/, "")
  }
  const events = channelEvents(options)
  const forgeEvents = options.forge === "gitlab" ? nativeEvents.gitlab : nativeEvents.forgejo
  const subscriptions = sorted(events.flatMap(event => [...forgeEvents[event]]))
  const expectedSubscriptions = options.forge === "forgejo" ? canonicalForgejoEvents(subscriptions) : subscriptions
  const operations = new WeakMap<ChannelSyncPlan, SyncOperation>()
  async function provider(fetchImpl: typeof fetch) {
    const value = await (await loadForge()).forgeProvider({ forge: options.forge, baseUrl: options.baseUrl, token: options.token, fetch: fetchImpl })
    for (const verb of ["webhooks.list", "webhooks.create", "webhooks.update"] as const) {
      if (!value.can(verb)) throw channelErrors.CHANNEL_FORGE_SYNC_PERMISSION_MISSING({ verb })
    }
    return value
  }
  async function request<T>(run: () => Promise<T>): Promise<T> {
    try { return await run() }
    catch (error) {
      if (channelErrors.CHANNEL_FORGE_SYNC_DUPLICATE_HOOKS.is(error) || channelErrors.CHANNEL_FORGE_SYNC_PERMISSION_MISSING.is(error)) throw error
      const status = forgeErrorStatus(error)
      const message = redact(error instanceof Error ? error.message : "Unknown request error.", options).replace(/\bforges?\b/gi, "Forge")
      throw channelErrors.CHANNEL_FORGE_SYNC_FAILED({ message, status })
    }
  }
  const syncProvider: ChannelSyncProvider = {
    mode: "webhook",
    currentWebhookUrl: plan => operations.get(plan)?.url,
    async plan({ desiredUrl, fetch, force }) {
      if (!repositories) return {
        action: "none", current: { repositories: [] }, desired: { repositories: [] },
        unverifiable: ["Set sync.repositories to manage Forge webhooks.", "webhookSecret"],
      }
      if (!desiredUrl) throw channelErrors.CHANNEL_FORGE_SYNC_PLAN_INVALID({ detail: "a desired URL" })
      return await request(async () => {
        const client = await provider(fetch)
        const changes = await mapConcurrent(repositories, forgeSyncConcurrency, async (repository) => {
          const hook = await matchingHook(client, repository, desiredUrl, options)
          if (hook && !hook.active && options.forge === "gitlab") {
            throw (await loadForge()).forgeResponseError("GitLab webhook is auto-disabled. Re-enable it with a successful test request in GitLab, then run sync again.")
          }
          const reasons = !hook ? ["create webhook"] : [
            ...(!same(hook.nativeEvents, expectedSubscriptions) ? ["update events"] : []),
            ...(!hook.active ? ["activate webhook"] : []),
            ...(options.forge === "forgejo" && hook.contentType !== "json" ? ["use JSON content type"] : []),
            ...(force ? ["resend webhookSecret"] : []),
          ]
          return { repository, hook, reasons } satisfies RepositoryChange
        })
        const modified = changes.filter(change => change.reasons.length)
        const plan: ChannelSyncPlan = {
          action: modified.some(change => change.hook) ? "update" : modified.length ? "create" : "none",
          current: {
            url: changes.some(change => change.hook) ? redact(desiredUrl, options) : "",
            repositories: changes.map(change => ({ repository: redact(change.repository, options), hook: change.hook ? state(change.hook, options) : null })),
          },
          desired: {
            url: redact(desiredUrl, options), token: "configured", webhookSecret: "configured",
            repositories: changes.map(change => ({ repository: redact(change.repository, options), hook: {
              id: change.hook ? redact(change.hook.ref.id, options) : null, url: redact(desiredUrl, options),
              events, nativeEvents: expectedSubscriptions, active: true, contentType: "json",
            } })),
          },
          changes: modified.flatMap(change => change.reasons.map(reason => `${redact(change.repository, options)}: ${reason}.`)),
          unverifiable: ["webhookSecret"],
        }
        operations.set(plan, { url: desiredUrl, changes })
        return plan
      })
    },
    async apply(plan, fetchImpl) {
      if (plan.action === "none") return plan.current
      const operation = operations.get(plan)
      if (!operation) throw channelErrors.CHANNEL_FORGE_SYNC_PLAN_INVALID({ detail: "a plan from this Channel" })
      return await request(async () => {
        const client = await provider(fetchImpl)
        const input: WebhookInput = { url: operation.url, nativeEvents: subscriptions, active: true, contentType: "json", secret: options.webhookSecret }
        const gitlabWriters = new Map<string, Promise<ForgeProvider>>()
        const writerFor = async (change: RepositoryChange) => {
          if (options.forge !== "gitlab") return client
          const enabled = sorted(change.hook?.nativeEvents ?? [])
          const key = JSON.stringify(enabled)
          let writer = gitlabWriters.get(key)
          if (!writer) {
            writer = provider(gitlabHookFetch(fetchImpl, enabled))
            gitlabWriters.set(key, writer)
          }
          return await writer
        }
        const modified = operation.changes.filter(change => change.reasons.length)
        await mapConcurrent(modified, forgeSyncConcurrency, async (change) => {
          const writer = await writerFor(change)
          if (change.hook) await writer.webhooks.update(change.hook.ref, input)
          else await writer.webhooks.create(repoRef(writer, change.repository), input)
        })
        const results = await mapConcurrent(operation.changes, forgeSyncConcurrency, async (change) => {
          if (!change.reasons.length && change.hook) {
            return { repository: redact(change.repository, options), hook: state(change.hook, options) }
          }
          const hook = await matchingHook(client, change.repository, operation.url, options)
          if (!hook || !hook.active || (options.forge === "forgejo" && hook.contentType !== "json") || !same(hook.nativeEvents, expectedSubscriptions)) {
            throw (await loadForge()).forgeResponseError("Forge did not return the desired webhook events, content type, and active state.")
          }
          return { repository: redact(change.repository, options), hook: state(hook, options) }
        })
        return { url: redact(operation.url, options), repositories: results, webhookSecret: "configured" }
      })
    },
  }
  if (repositories) syncProvider.resourceKeys = desiredUrl => repositories.map(repository => JSON.stringify([options.forge, instance, repository, desiredUrl]))
  return syncProvider
}
