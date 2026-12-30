/*
 * Delivery effects and capabilities of the GitHub Channel.
 * Owns: the reply effect that posts on the pull request, image and file artifacts that go to an artifact branch, the
 * finish effects of a comment command, and the pull request workspace and merge conflict skill capabilities.
 * Invariants: image artifacts go to an artifact branch of the pull request repository, and the reply links to them.
 * The workspace capability mounts the head commit of the pull request with the metadata token of its installation.
 * Does not: decide when a run starts.
 */
import type { ForgeProvider } from "@vite-hub/forge"
import type { WorkspaceSourceInput } from "@vite-hub/workspace"
import { forgeErrorStatus } from "@vite-hub/internal/forge"
import { createHash } from "node:crypto"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import {
  defineCapability,
  trustGitHubPullRequestWorkspaceCapability,
  workspaceMaterializationPathsSymbol,
  workspacePersistencePathsSymbol,
} from "../capability-runtime.ts"
import {
  deliveryArtifactMarkdownReferencePaths,
  normalizeDeliveryArtifactPath,
  publishWorkspaceArtifacts,
  rewriteDeliveryArtifactMarkdown,
  type AgentDeliveryArtifactPublishInput,
  type AgentDeliveryArtifactPublishResult,
} from "../delivery-artifacts.ts"
import {
  forgeChannelFetch,
  forgeChannelRequest,
  forgeChannelWrite,
  forgeDeliveryEffects,
  forgePullRequest,
  forgeThreadRef,
} from "../internal/forge-channel.ts"
import { loadForge } from "../internal/forge-module.ts"
import { mergeConflictSkillContent, mergeConflictSkillPath } from "../internal/merge-conflict-skill.ts"
import type {
  AgentCapabilityDefinition,
  AgentChannelDeliveryEffectContext,
  AgentChannelDeliveryEffectIntent,
  AgentChannelDeliveryEffects,
  AgentChannelDeliveryFinishEffect,
  AgentChannelDeliveryFinishEffectContext,
  AgentRuntimeConfig,
  MaybeResolvable,
  PublishedAgentDeliveryArtifact,
} from "../types.ts"
import { githubPullRequestMetadataToken } from "./github-app.ts"
import { githubCommandFromEffect, githubForgeTarget, type GitHubPullRequestWorkspacePolicy } from "./github-input.ts"
import {
  pullRequest,
  type GitHubAppOptions,
  type GitHubPullRequestCommand,
  type GitHubPullRequestCommentEventOptions,
  type GitHubPullRequestContext,
  type GitHubPullRequestReadInvocation,
} from "./github-options.ts"
import { deliveryArtifacts, normalizedDeliveryArtifactPath } from "./message-delivery.ts"
import { resolveEffectOption } from "./values.ts"

interface GitHubPullRequestEffectsOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  apiBaseUrl?: string
  artifacts?: GitHubAppOptions<TRuntimeConfig>["artifacts"]
  fetch?: typeof fetch
  statusContext?: string
  token: MaybeResolvable<string, AgentChannelDeliveryEffectContext<TRuntimeConfig>>
  userAgent?: string
}

function githubMarkdownText(value: string): string {
  return value.replace(/[\r\n\[\]]+/g, " ").trim() || "Artifact"
}

function githubMarkdownUrl(value: string): string {
  return value.replace(/[\r\n<>]+/g, "")
}

const imageArtifactExtensions = new Set(["gif", "jpeg", "jpg", "png", "svg", "webp"])
let githubArtifactPublishCounter = 0

function isImageArtifactPath(value: string): boolean {
  return imageArtifactExtensions.has(value.split(".").pop()?.toLowerCase() || "")
}

function githubBodyImagePath(value: string): string | undefined {
  if (!isImageArtifactPath(value)) return
  try {
    return normalizeDeliveryArtifactPath(value, "GitHub delivery image path")
  }
  catch {
    return
  }
}

async function githubBodyImageArtifacts<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
  body: string | undefined,
  options: GitHubPullRequestEffectsOptions<TRuntimeConfig>,
  command: GitHubPullRequestCommand,
  provider: ForgeProvider,
): Promise<PublishedAgentDeliveryArtifact[]> {
  if (!body || !context.workspace || options.artifacts === false) return []
  const candidates = new Set<string>()
  const collect = (value: string) => {
    const normalized = githubBodyImagePath(value)
    if (normalized) candidates.add(normalized)
  }
  for (const match of body.matchAll(/!\[[^\]\r\n]*\]\(\s*<?(\.?\/?(?:[\w.-]+\/)*[\w.-]+\.(?:gif|jpe?g|png|svg|webp))>?\s*\)/gi)) {
    collect(match[1]!)
  }
  for (const match of body.matchAll(/(?<!!)\[[^\]\r\n]*\]\(\s*<?(\.?\/?(?:[\w.-]+\/)*[\w.-]+\.(?:gif|jpe?g|png|svg|webp))>?\s*\)/gi)) {
    collect(match[1]!)
  }
  for (const match of body.matchAll(/(^|\s)((?:\.\/)?(?:[\w.-]+\/)*[\w.-]+\.(?:gif|jpe?g|png|svg|webp))(?![\w.-])/gi)) {
    collect(match[2]!)
  }
  if (!candidates.size) return []
  const paths = (await Promise.all([...candidates].map(async (normalized) => {
    const stat = await context.workspace!.fs.stat(normalized).catch(() => undefined)
    return stat?.type === "file" ? normalized : undefined
  }))).filter((path): path is string => path !== undefined)
  if (!paths.length) return []
  const branch = options.artifacts && options.artifacts.branch || "vitehub-agent-assets"
  const pathPrefix = options.artifacts && options.artifacts.pathPrefix || "vitehub-agent-assets"
  await ensureGitHubArtifactBranch(provider, command, branch)
  return await publishWorkspaceArtifacts(context, paths.map(path => ({ path, placement: "inline" })), {
    concurrency: 1,
    prefix: `${pathPrefix}/pr-${command.issueNumber}/${context.run?.runId || command.commentId}`,
    publish: async input => await publishGitHubArtifact(provider, command, branch, input),
  })
}

async function ensureGitHubArtifactBranch(
  provider: ForgeProvider,
  command: GitHubPullRequestCommand,
  branch: string,
): Promise<void> {
  try {
    await provider.request("GET", `/repos/${command.repository}/git/ref/heads/${encodeURIComponent(branch)}`)
    return
  }
  catch (error) {
    const status = forgeErrorStatus(error)
    if (status !== 404) {
      if (status !== undefined) throw agentDiagnostics.AGENT_R0361({ message: `[vitehub] GitHub delivery effect failed with ${status}.`, cause: error })
      throw error
    }
  }
  const sha = (await forgeChannelWrite(provider, async () => await forgePullRequest(provider, githubForgeTarget(command)))).baseSha
  if (!sha) throw agentDiagnostics.AGENT_R0362({ message: "[vitehub] GitHub delivery artifact publishing requires a pull request base SHA." })
  try {
    await provider.request("POST", `/repos/${command.repository}/git/refs`, { body: { ref: `refs/heads/${branch}`, sha } })
  }
  catch (error) {
    const status = forgeErrorStatus(error)
    if (status === 422) return
    if (status !== undefined) throw agentDiagnostics.AGENT_R0363({ message: `[vitehub] GitHub delivery effect failed with ${status}.`, cause: error })
    throw error
  }
}

async function publishGitHubArtifact(
  provider: ForgeProvider,
  command: GitHubPullRequestCommand,
  branch: string,
  input: AgentDeliveryArtifactPublishInput,
): Promise<AgentDeliveryArtifactPublishResult> {
  const hash = createHash("sha256").update(input.content).digest("hex").slice(0, 12)
  const parts = input.pathname.split("/")
  const filename = parts.pop() || input.artifact.path.split("/").pop() || "artifact"
  const pathname = [...parts, `${Date.now()}-${++githubArtifactPublishCounter}-${hash}`, filename].join("/")
  await forgeChannelRequest(provider, "PUT", `/repos/${command.repository}/contents/${pathname.split("/").map(encodeURIComponent).join("/")}`, {
    branch,
    content: Buffer.from(input.content).toString("base64"),
    message: `chore: publish agent delivery artifact ${input.artifact.path} [skip ci]`,
  })
  const repoUrl = new URL(provider.urlFor({ repo: forgeThreadRef(provider, githubForgeTarget(command)).repo })!)
  if (!new URL(provider.baseUrl).pathname.startsWith("/api/v3") && repoUrl.hostname.startsWith("api.")) repoUrl.hostname = repoUrl.hostname.slice(4)
  return { url: `${repoUrl.toString().replace(/\/$/, "")}/raw/${encodeURIComponent(branch)}/${pathname.split("/").map(encodeURIComponent).join("/")}` }
}

function githubArtifactMarkdown(artifact: PublishedAgentDeliveryArtifact): string | undefined {
  if (!artifact.url) return
  const label = githubMarkdownText(artifact.alt || artifact.path.split("/").pop() || artifact.path)
  const url = githubMarkdownUrl(artifact.url)
  if (!url || artifact.placement === "attachment") return
  if ((artifact.placement || (artifact.mediaType?.startsWith("image/") ? "inline" : "link")) === "inline") {
    return `![${label}](<${url}>)`
  }
  return `[${label}](<${url}>)`
}

async function githubBodyWithArtifacts<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
  body: string | undefined,
  options: GitHubPullRequestEffectsOptions<TRuntimeConfig>,
  command: GitHubPullRequestCommand,
  provider: ForgeProvider,
): Promise<string | undefined> {
  const structuredArtifacts = deliveryArtifacts(context)
  const referencedStructuredPaths = new Set(deliveryArtifactMarkdownReferencePaths(body, structuredArtifacts))
  const structuredBody = rewriteDeliveryArtifactMarkdown(body || "", structuredArtifacts) || ""
  const bodyArtifacts = await githubBodyImageArtifacts(context, structuredBody, options, command, provider)
  const rewrittenBody = bodyArtifacts.reduce((text, artifact) => {
    const markdown = githubArtifactMarkdown(artifact)
    if (!markdown || !artifact.url) return text
    const path = artifact.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const url = githubMarkdownUrl(artifact.url!)
    return text
      .replace(new RegExp(`!\\[([^\\]\\r\\n]*)\\]\\(\\s*<?(?:\\./)?${path}>?\\s*\\)`, "g"), (_match, alt) => `![${githubMarkdownText(alt || artifact.alt || artifact.path)}](<${url}>)`)
      .replace(new RegExp(`(?<!!)\\[([^\\]\\r\\n]*)\\]\\(\\s*<?(?:\\./)?${path}>?\\s*\\)`, "g"), (_match, label) => `[${githubMarkdownText(label || artifact.alt || artifact.path)}](<${url}>)`)
      .replace(new RegExp(`(^|\\s)(?:\\./)?${path}(?![\\w.-])`, "g"), (_match, prefix) => `${prefix}${markdown}`)
  }, structuredBody)
  const explicitArtifacts = structuredArtifacts.flatMap((artifact) => {
    const path = normalizedDeliveryArtifactPath(artifact.path)
    if (path && referencedStructuredPaths.has(path)) return []
    const markdown = githubArtifactMarkdown(artifact)
    return markdown ? [markdown] : []
  })
  if (!explicitArtifacts.length) return rewrittenBody || body
  return rewrittenBody ? `${rewrittenBody}\n\n${explicitArtifacts.join("\n")}` : explicitArtifacts.join("\n")
}

function githubPullRequestCommentReplyEffect(context: AgentChannelDeliveryFinishEffectContext): AgentChannelDeliveryEffectIntent | undefined {
  const text = context.result?.text ?? context.text
  if (!text) return
  const body = text.trim() || "_No reply generated._"
  return context.reply(body)
}

export function githubPullRequestCommentFinishEffects(
  options: GitHubPullRequestCommentEventOptions,
): AgentChannelDeliveryFinishEffect | undefined {
  if (options.reply === false) return
  return options.reply === true || options.reply === undefined
    ? githubPullRequestCommentReplyEffect
    : options.reply
}

export function githubPullRequestEffects<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>(
  options: GitHubPullRequestEffectsOptions<TRuntimeConfig>,
): AgentChannelDeliveryEffects<TRuntimeConfig> {
  return forgeDeliveryEffects({
    provider: async context => await (await loadForge()).forgeProvider({ forge: "github", baseUrl: options.apiBaseUrl, token: await resolveEffectOption(options.token, context), fetch: forgeChannelFetch(options.fetch || fetch), userAgent: options.userAgent }),
    target: context => {
      const command = githubCommandFromEffect(context)
      return command ? githubForgeTarget(command) : undefined
    },
    statusContext: options.statusContext || "ViteHub Agent",
    reactions: "id",
    publishArtifacts: async (context, body, provider) => {
      const command = githubCommandFromEffect(context)
      return command ? await githubBodyWithArtifacts(context, body, options, command, provider) : body
    },
  })
}

function githubPullRequestContextValue(input: GitHubPullRequestReadInvocation): GitHubPullRequestContext {
  const value = pullRequest.read(input)
  if (!value.source?.repo) throw agentDiagnostics.AGENT_R0368({ message: "[vitehub] GitHub pull request workspace requires a repository source." })
  if (!value.source.ref) throw agentDiagnostics.AGENT_R0369({ message: "[vitehub] GitHub pull request workspace requires a source ref." })
  if (!value.head?.sha) throw agentDiagnostics.AGENT_R0370({ message: "[vitehub] GitHub pull request workspace requires the exact head SHA." })
  return value
}

function githubPullRequestInstallationId(value: GitHubPullRequestContext): number | undefined {
  const installationId = value.trigger?.installationId
  if (typeof installationId === "number") return installationId
  if (typeof installationId !== "string" || !installationId) return
  const parsed = Number(installationId)
  return Number.isFinite(parsed) ? parsed : undefined
}

export async function resolveGitHubPullRequestWorkspaceSources<TRuntimeConfig extends AgentRuntimeConfig>(
  workspace: GitHubPullRequestWorkspacePolicy,
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: Parameters<Extract<NonNullable<AgentCapabilityDefinition<TRuntimeConfig>["workspace"]>, (...args: never[]) => unknown>>[0],
): Promise<{ sources: Record<string, WorkspaceSourceInput> }> {
  const value = githubPullRequestContextValue(context)
  const token = await githubPullRequestMetadataToken(app, context, githubPullRequestInstallationId(value), value.repository)
  const { github: githubSource } = await import("@vite-hub/workspace")
  return {
    sources: {
      vitehubGitHubPullRequest: githubSource({
        ...(token ? { auth: token } : {}),
        materialize: "lazy" as const,
        mount: { path: workspace.mount ?? value.source!.mount },
        ref: value.head!.sha!,
        repo: value.source!.repo!,
      }),
    },
  }
}

export function githubPullRequestWorkspaceCapability<TRuntimeConfig extends AgentRuntimeConfig>(
  workspace: GitHubPullRequestWorkspacePolicy | undefined,
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
): AgentCapabilityDefinition<TRuntimeConfig> | undefined {
  if (!workspace?.enabled) return
  const capability = defineCapability({
    id: "github-pull-request-workspace",
    async workspace(context) {
      return await resolveGitHubPullRequestWorkspaceSources(workspace, app, context)
    },
  })
  return trustGitHubPullRequestWorkspaceCapability(Object.freeze(capability))
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The Channel's Agent runs this Capability, so the Channel's runtime configuration types it. It reads no runtime configuration.
export function githubPullRequestSkillCapability<TRuntimeConfig extends AgentRuntimeConfig>(
  workspace: GitHubPullRequestWorkspacePolicy | undefined,
): AgentCapabilityDefinition<TRuntimeConfig> | undefined {
  if (!workspace?.enabled) return
  return Object.assign(defineCapability({
    id: "github-pull-request-skills",
    workspace: {
      sources: {
        "skill.mergeConflicts": {
          content: mergeConflictSkillContent,
          mediaType: "text/markdown",
          workspacePath: mergeConflictSkillPath,
        },
      },
    },
  }), {
    [workspaceMaterializationPathsSymbol]: [mergeConflictSkillPath],
    [workspacePersistencePathsSymbol]: [mergeConflictSkillPath],
  })
}
