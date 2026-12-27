import "./channel-extensions.ts"
export { untrackedChannelWebhook } from "./internal/channel-delivery.ts"
export {
  channelHasCustomTitleEffect,
  messageChannelDeliveredReplyBody,
  messageChannelReplyBody,
  messageChannelSupportsTitleEffect,
  messageChannelTitleSupportContextKey,
} from "./internal/channel-delivery-support.ts"
export { matchesGitHubPullRequestFilter } from './internal/github-pull-request-filter.ts'
export { channelMessageContextKey } from "./internal/channel-delivery-handlers.ts"
import type { ForgeKind } from "./internal/forge-kind.ts"
import type {
  AgentChannelDefinitionOf,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethods,
  AgentRuntimeConfig,
} from "./types.ts"
import type { AgentChannelChatRouteBody } from "./server.ts"

import { channelAdapter, type AgentChannelOptions } from "./channels/channel-adapter.ts"
export { channelAdapter, defineChannelTrigger } from "./channels/channel-adapter.ts"
export type { AgentChannelOptions } from "./channels/channel-adapter.ts"
export { githubPullRequestTrigger, pullRequest } from "./channels/github-options.ts"
export type {
  GitHubAppIdentity,
  GitHubAppOptions,
  GitHubChannelActivityOptions,
  GitHubIssueCommentPayload,
  GitHubPullRequestCommand,
  GitHubPullRequestCommentEventOptions,
  GitHubPullRequestCommentMetadata,
  GitHubPullRequestContext,
  GitHubPullRequestFileMetadata,
  GitHubPullRequestFilter,
  GitHubPullRequestFilterContext,
  GitHubPullRequestFilterRules,
  GitHubPullRequestMetadata,
  GitHubPullRequestReadInvocation,
  GitHubPullRequestRefMetadata,
  GitHubPullRequestRunContext,
  GitHubPullRequestTrigger,
  GitHubPullRequestTriggerDefinition,
  GitHubPullRequestTriggerEvent,
  GitHubPullRequestTriggerEventName,
  GitHubPullRequestTriggerInput,
  GitHubPullRequestTriggerOptions,
  GitHubPullRequestTriggerResult,
  PullRequestCiMode,
  PullRequestContext,
  PullRequestFilter,
  PullRequestLifecycleEvent,
  PullRequestOptions,
  PullRequestTrigger,
} from "./channels/github-options.ts"
export { agentForgeChannel } from "./channels/forge-channels.ts"
export { agentGmailChannel, gmailChannelStatus, gmailClient, pollGmailChannel, syncGmailChannel } from "./channels/gmail.ts"
export type {
  GmailChannel,
  GmailChannelStatusOptions,
  GmailClientOptions,
  GmailMessageMethods,
  PollGmailChannelOptions,
  SyncGmailChannelOptions,
  SyncGmailChannelResult,
} from "./channels/gmail.ts"
export { agentChannelFromDefinition, agentChatChannel, normalizeAgentChannelInput } from "./internal/normalize-channel.ts"

export {
  deliveryArtifactAttachments,
  publishWorkspaceArtifacts,
  rewriteDeliveryArtifactMarkdown,
} from "./delivery-artifacts.ts"
export type { AgentChannelRetryingMessage, AgentChannelSkippedMessage, AgentChannelStatus } from "./internal/channel-status.ts"
export type {
  AgentDeliveryArtifactPublisher,
  AgentDeliveryArtifactPublishInput,
  AgentDeliveryArtifactPublishResult,
  PublishWorkspaceArtifactsOptions,
} from "./delivery-artifacts.ts"
export type {
  AgentActivityLink,
  AgentActivityStatus,
  AgentActivityTask,
  AgentActivityTaskStatus,
  AgentActivityTarget,
  AgentActivityUpdate,
  AgentChannelActivityContext,
  AgentChannelActivityDefinition,
  AgentChannelDeliveryEffectContext,
  AgentChannelDeliveryEffectIntent,
  AgentChannelDeliveryEffectIntentOptions,
  AgentChannelDeliveryEffectPayload,
  AgentChannelDeliveryEffectKind,
  AgentChannelDeliveryFinishEffect,
  AgentChannelDeliveryFinishEffectCallback,
  AgentChannelDeliveryFinishEffectResult,
  AgentChannelDeliveryFinishEffectContext,
  AgentChannelDeliveryReactionInput,
  AgentChannelDeliveryReactionPayload,
  AgentChannelDeliveryReplyInput,
  AgentChannelDeliveryReplyPayload,
  AgentChannelDeliveryReplyStream,
  AgentChannelDeliveryStatusInput,
  AgentChannelDeliveryStatusPayload,
  AgentChannelDeliveryStatusState,
  AgentChannelDefinition,
  AgentChannelFactory,
  AgentChannelInput,
  AgentChannelDefinitionOf,
  AgentChannelDispatchItem,
  AgentChannelDispatchOrder,
  AgentChannelDispatchOptions,
  AgentChannelHistory,
  AgentChannelHistoryCollection,
  AgentChannelHistoryQuery,
  AgentChannelInputs,
  AgentChannelMessage,
  AgentChannelMessageCalls,
  AgentChannelMessageContext,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethod,
  AgentChannelMessageMethodHandler,
  AgentChannelMessageMethods,
  AgentChannelMessageOf,
  AgentChannelReplyCalls,
  AgentChannelPullOptions,
  AgentChannelPullPage,
  AgentChannelPullResult,
  AgentChannels,
  AgentChannelState,
  AgentChannelStateBinding,
  AgentChannelStateTransaction,
  AgentChannelStateTransactionOptions,
  AgentChannelTriggerContext,
  AgentChannelTriggerDefinition,
  AgentDeliveryArtifact,
  AgentDurableChannelTriggerContext,
  AgentDeliveryArtifactPlacement,
  AgentGitHubMessageCalls,
  AgentMessageChannelSettings,
  AgentTriggerAcceptedInvocation,
  AgentTriggerFailedEvent,
  AgentTriggerPrepareResult,
  AgentTriggerTask,
  PublishedAgentDeliveryArtifact,
} from "./types.ts"
export interface AgentWebChatChannelOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
  TData = unknown,
  TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>,
  THistoryItem = unknown,
> extends AgentChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem> {}

export type { ForgeKind }

export function webChat<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: AgentWebChatChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): AgentChannelDefinitionOf<TRuntimeConfig, "web-chat", TData, TMethods>
export function webChat<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: AgentWebChatChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem>): AgentChannelDefinitionOf<TRuntimeConfig, "web-chat", TData, TMethods>
export function webChat<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: AgentWebChatChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem> = {}): AgentChannelDefinitionOf<TRuntimeConfig, "web-chat", TData, TMethods> {
  return channelAdapter("web-chat", {
    ...options,
    route: options.route ?? true,
  })
}
