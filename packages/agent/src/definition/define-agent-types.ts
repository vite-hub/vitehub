/**
 * The types of `defineAgent()`: the `DefineAgent` overloads and the types that infer a configured Agent from its parent,
 * Channels, Capabilities and Workspace, and that reject Workspace Sources a Capability cannot read.
 * This module holds types only. It has no runtime code.
 */
import type { AgentPresetOptions, AgentPresetConfig, ConfiguredAgentDefinition } from "../agent-presets.ts"
import { colocatedAgentSkillsSymbol, type ColocatedAgentSkills } from "../internal/colocated-agent-skills.ts"
import { baseAgentCapabilitiesResolver } from "../capability-runtime.ts"
import type { WorkspaceAgentDefinition, WorkspaceAgentOptions } from "../workspace-agent.ts"
import type {
  AgentCapabilityDefinition,
  AgentCapabilityTypeContract,
  AgentInvocationContextValues,
  AgentRuntimeConfig,
  AgentRuntimeContext,
  AgentAdapter,
  AgentDefinition,
  AgentCapabilitiesResolver,
  AgentDriverKind,
  AgentOutputDefinition,
  AgentInterceptHandler,
  AgentModelResolver,
  AgentStaticCapabilitiesList,
  IsTypedAgentStaticCapabilitiesList,
  AgentInvokerOptions,
  AgentInvoker,
  AgentSettings,
  AgentCapabilitiesInput,
  AgentDriver,
  AgentDataOutputCarrier,
  AgentDefinitionHooks,
  AgentChannelMessageOf,
  AgentDataCarrier,
  AgentChannelDefinition,
  WorkspaceAgentWorkspaceConfig,
  ExternalAgentOptions,
  CustomAgentDriver,
} from "../types.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { WorkspaceName } from "@vite-hub/workspace"
import {
  baseAgentData,
  baseAgentDriver,
  baseAgentDriverKind,
  baseAgentIntercept,
  baseAgentModel,
  baseAgentOutput,
  baseAgentResolve,
} from "./base-agent-keys.ts"

type WorkspaceSourceNames<TWorkspace> =
  TWorkspace extends { sources: infer TSources }
    ? Extract<keyof NonNullable<TSources>, string>
    : string
type WorkspaceContribution<TWorkspace> =
  TWorkspace extends (...args: any[]) => infer TResult
    ? NonNullable<Awaited<TResult>>
    : NonNullable<TWorkspace>
type WorkspaceContributionSourceNames<TWorkspace> =
  WorkspaceContribution<TWorkspace> extends { sources?: infer TSources }
    ? Extract<keyof NonNullable<TSources>, string>
    : never
type CapabilityWorkspaceSourceNames<TCapability> =
  (TCapability extends { workspaceSources: infer TSources }
    ? Extract<keyof NonNullable<TSources>, string>
    : never)
  | (TCapability extends { workspace: infer TWorkspace }
    ? WorkspaceContributionSourceNames<TWorkspace>
    : never)
  | (TCapability extends { capabilities: infer TCapabilities }
    ? AgentCapabilitiesWorkspaceSourceNames<TCapabilities>
    : never)
type ResolvedAgentCapabilitiesInput<TCapabilities> =
  TCapabilities extends (...args: any[]) => infer TResult
    ? Awaited<TResult>
    : TCapabilities
type AgentCapabilitiesWorkspaceSourceNames<TCapabilities> =
  ResolvedAgentCapabilitiesInput<TCapabilities> extends readonly (infer TCapability)[]
    ? CapabilityWorkspaceSourceNames<TCapability>
    : never
type WorkspaceSourceHasRemovedScopes<TSource, TDepth extends readonly unknown[] = []> =
  TDepth["length"] extends 8
    ? false
    : TSource extends object
      ? "scopes" extends keyof TSource
        ? true
        : TSource extends { source: infer TWrappedSource }
          ? WorkspaceSourceHasRemovedScopes<TWrappedSource, [...TDepth, unknown]>
          : false
      : false
type WorkspaceSourceNamesWithRemovedScopes<TSources> =
  {
    [TSourceName in keyof NonNullable<TSources>]:
    true extends WorkspaceSourceHasRemovedScopes<NonNullable<TSources>[TSourceName]>
      ? TSourceName
      : never
  }[keyof NonNullable<TSources>]
type WorkspaceSourcesWithRemovedScopes<TWorkspace> =
  WorkspaceContribution<TWorkspace> extends { sources?: infer TSources }
    ? WorkspaceSourceNamesWithRemovedScopes<TSources>
    : never
type CapabilityWorkspaceSourcesWithRemovedScopes<TCapability> =
  (TCapability extends { workspaceSources: infer TSources }
    ? WorkspaceSourceNamesWithRemovedScopes<TSources>
    : never)
  | (TCapability extends { workspace: infer TWorkspace }
    ? WorkspaceSourcesWithRemovedScopes<TWorkspace>
    : never)
  | (TCapability extends { capabilities: infer TCapabilities }
    ? AgentCapabilitiesWorkspaceSourcesWithRemovedScopes<TCapabilities>
    : never)
type AgentCapabilitiesWorkspaceSourcesWithRemovedScopes<TCapabilities> =
  ResolvedAgentCapabilitiesInput<TCapabilities> extends readonly (infer TCapability)[]
    ? CapabilityWorkspaceSourcesWithRemovedScopes<TCapability>
    : never
type InvalidWorkspaceSourceGrant<TSourceName> = {
  readonly __vitehubInvalidWorkspaceSourceGrant: TSourceName
}
type InvalidWorkspaceSourceOption<TSourceName> = {
  readonly __vitehubInvalidWorkspaceSourceOption: TSourceName
}
type ValidateCapabilityWorkspaceSources<
  TSourceName,
  TWorkspace,
  TCapabilities,
  TCapability,
> =
  [TSourceName] extends [never]
    ? TCapability
    : TSourceName extends string
    ? string extends TSourceName
      ? TCapability
      : Exclude<TSourceName, WorkspaceSourceNames<TWorkspace> | AgentCapabilitiesWorkspaceSourceNames<TCapabilities>> extends never
        ? TCapability
        : TCapability & InvalidWorkspaceSourceGrant<Exclude<TSourceName, WorkspaceSourceNames<TWorkspace> | AgentCapabilitiesWorkspaceSourceNames<TCapabilities>>>
    : TCapability
type ValidateAgentCapability<TCapability, TWorkspace, TCapabilities> =
  TCapability extends AgentCapabilityDefinition<any, any, infer TTypeContract>
    ? TTypeContract extends { workspaceSources: infer TSourceName }
      ? ValidateCapabilityWorkspaceSources<TSourceName, TWorkspace, TCapabilities, TCapability>
      : TCapability
    : TCapability
type ValidateAgentCapabilitiesList<TCapabilities, TWorkspace> =
  TCapabilities extends readonly [unknown, ...unknown[]] | readonly []
    ? { [Index in keyof TCapabilities]: ValidateAgentCapability<TCapabilities[Index], TWorkspace, TCapabilities> }
    : TCapabilities extends readonly (infer TCapability)[]
      ? readonly ValidateAgentCapability<TCapability, TWorkspace, TCapabilities>[]
      : TCapabilities
type ValidateAgentCapabilities<TCapabilities, TWorkspace> =
  TCapabilities extends (...args: infer TArgs) => infer TResult
    ? (...args: TArgs) => TResult extends PromiseLike<infer TResolved>
      ? Promise<ValidateAgentCapabilitiesList<TResolved, TWorkspace>>
      : ValidateAgentCapabilitiesList<TResult, TWorkspace>
    : ValidateAgentCapabilitiesList<TCapabilities, TWorkspace>
type UnionToIntersection<T> =
  (T extends unknown ? (value: T) => void : never) extends (value: infer TIntersection) => void
    ? TIntersection
    : never
type CapabilityInvocationContextValues<TCapability> =
  TCapability extends AgentCapabilityDefinition<any, any, infer TTypeContract>
    ? TTypeContract extends AgentCapabilityTypeContract
      ? TTypeContract["invocationContext"] extends object
        ? TTypeContract["invocationContext"]
        : never
      : never
    : never
type AgentCapabilitiesInvocationContextValues<TCapabilities> =
  AgentInvocationContextValues & UnionToIntersection<
    ResolvedAgentCapabilitiesInput<TCapabilities> extends readonly [unknown, ...unknown[]] | readonly []
      ? CapabilityInvocationContextValues<ResolvedAgentCapabilitiesInput<TCapabilities>[number]>
      : ResolvedAgentCapabilitiesInput<TCapabilities> extends readonly (infer TCapability)[]
        ? CapabilityInvocationContextValues<TCapability>
        : unknown
  >
type ValidateWorkspaceAgentOptions<TOptions> =
  TOptions extends { capabilities?: infer TCapabilities, workspace: infer TWorkspace }
    ? { capabilities?: ValidateAgentCapabilities<TCapabilities, TWorkspace> }
      & ([WorkspaceSourcesWithRemovedScopes<TWorkspace> | AgentCapabilitiesWorkspaceSourcesWithRemovedScopes<TCapabilities>] extends [never]
        ? unknown
        : InvalidWorkspaceSourceOption<WorkspaceSourcesWithRemovedScopes<TWorkspace> | AgentCapabilitiesWorkspaceSourcesWithRemovedScopes<TCapabilities>>)
    : unknown
export type BaseAgentResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, CALL_OPTIONS = unknown> =
  (context: AgentRuntimeContext<TRuntimeConfig>) => Promise<AgentAdapter<CALL_OPTIONS>>
export type AgentDefinitionWithBaseResolve<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
> = AgentDefinition<TRuntimeConfig, CALL_OPTIONS, any, any, TOutput> & {
  [baseAgentCapabilitiesResolver]?: AgentCapabilitiesResolver<TRuntimeConfig, WorkspaceName, CALL_OPTIONS>
  [baseAgentDriverKind]?: AgentDriverKind
  [baseAgentDriver]?: unknown
  [baseAgentOutput]?: AgentOutputDefinition<TOutput>
  [baseAgentData]?: StandardSchemaV1
  [baseAgentIntercept]?: AgentInterceptHandler<TRuntimeConfig, CALL_OPTIONS>
  [baseAgentResolve]?: BaseAgentResolver<TRuntimeConfig, CALL_OPTIONS>
  [baseAgentModel]?: AgentModelResolver<TRuntimeConfig>
  [colocatedAgentSkillsSymbol]?: ColocatedAgentSkills
}

type AgentCapabilitiesOption<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
  CALL_OPTIONS,
  TCapabilities extends AgentStaticCapabilitiesList<TRuntimeConfig, Name> | undefined,
> = (TCapabilities & ValidateStaticAgentCapabilities<TCapabilities>) | AgentCapabilitiesResolver<
  TRuntimeConfig,
  Name,
  CALL_OPTIONS,
  TCapabilities extends readonly AgentCapabilityDefinition<TRuntimeConfig, Name>[]
    ? TCapabilities
    : readonly AgentCapabilityDefinition<TRuntimeConfig, Name>[]
>

type ValidateStaticAgentCapability<TCapability> =
  TCapability extends AgentCapabilityDefinition ? TCapability : never

type ValidateStaticAgentCapabilities<TCapabilities> =
  TCapabilities extends readonly unknown[]
    ? number extends TCapabilities["length"]
      ? IsTypedAgentStaticCapabilitiesList<TCapabilities> extends true
        ? TCapabilities
        : readonly ValidateStaticAgentCapability<TCapabilities[number]>[]
      : { readonly [TIndex in keyof TCapabilities]: ValidateStaticAgentCapability<TCapabilities[TIndex]> }
    : TCapabilities

type AgentInvokerProfileOf<TOptions> = "invoker" extends keyof TOptions
  ? NonNullable<TOptions["invoker"]> extends AgentInvokerOptions<any, any, infer TProfile, any>
    ? TProfile
    : AgentInvoker
  : AgentInvoker

type AgentDefinitionLike = { resolve: (...args: never[]) => unknown }
type AgentDefinitionConstraint = AgentDefinition<AgentRuntimeConfig, unknown, AgentInvoker, AgentInvocationContextValues, unknown, unknown, unknown, unknown, unknown>

type ConfiguredOptionsRecord<TOptions> = [Extract<TOptions, readonly unknown[] | ((...args: never[]) => unknown)
  | Promise<unknown> | Date | Map<unknown, unknown> | Set<unknown> | RegExp | URL | URLSearchParams | Headers | FormData | Blob | Request | Response | EventTarget
  | WeakMap<object, unknown> | WeakSet<object> | Error | AbortController | AbortSignal
  | ArrayBuffer | ArrayBufferView | SharedArrayBuffer | ReadableStream<unknown> | WritableStream<unknown> | TransformStream<unknown, unknown>>] extends [never] ? unknown : never

type ConfiguredAgentOptions<TDefinition> = TDefinition extends { options: infer TOptions extends object } ? TOptions : never

type ConfiguredPresetSelection<TDefinition, TParent> =
  | ({ extends: TParent | readonly [TParent, AgentPresetOptions<NoInfer<ConfiguredAgentOptions<TDefinition>>>], options?: never } & AgentPresetConfig<NoInfer<TDefinition>>)
  | ({ extends: TParent, options?: AgentPresetOptions<NoInfer<ConfiguredAgentOptions<TDefinition>>> } & { [K in keyof AgentPresetConfig<NoInfer<TDefinition>>]?: never })

// Infer Workspace values and all spread keys separately so union members cannot hide unsupported settings.
type ConfiguredAgentWorkspaceOptions<TOptions, TDefinition, TKeys extends PropertyKey> = TOptions & Partial<Record<TKeys, unknown>> & Record<
  Exclude<TKeys, keyof ConfiguredAgentSettings<TDefinition> | (TDefinition extends { configKey: infer TKey extends string } ? TKey : never) | "extends" | "options">, never>

type ConfiguredAgentSettings<TDefinition> = TDefinition extends AgentDefinition<infer TRuntimeConfig, infer TCallOptions, infer TInvoker, infer TContext, infer TOutput, infer TDataInput, unknown, unknown, unknown>
  ? AgentSettings<TRuntimeConfig, TCallOptions, TInvoker, TContext, AgentCapabilitiesInput<TRuntimeConfig>, TOutput, AgentDriver<TRuntimeConfig, TCallOptions, TContext, TOutput>, TDefinition extends AgentDataOutputCarrier<infer TData> ? TData : unknown, never, TDataInput>
  : never

type ConfiguredAgentHooks<TDefinition, TChannels, TData = LayerData<TDefinition, undefined>, TOutput = LayerOutputFor<TDefinition, never>> = TDefinition extends AgentDefinition<infer TRuntimeConfig, infer TCallOptions, infer _TInvoker, infer TContext, infer _TOutput, unknown, unknown, unknown, unknown>
  ? AgentDefinitionHooks<TRuntimeConfig, TCallOptions, TContext, TOutput, AgentChannelMessageOf<MergeConfiguredWorkspaceState<TDefinition, undefined, undefined, TChannels>["channels"]>, TData>
  : never

type LayerDataInput<TDefinition, TSchema> = TSchema extends StandardSchemaV1<infer TInput, unknown> ? TInput : TDefinition extends AgentDataCarrier<infer TInput> ? TInput : unknown

type LayerData<TDefinition, TSchema> = TSchema extends StandardSchemaV1<unknown, infer TOutput>
  ? TOutput
  : TDefinition extends AgentDataOutputCarrier<infer TOutput> ? TOutput : unknown

type AgentInterceptOutput<TIntercept> = NoInfer<Exclude<Awaited<TIntercept>, undefined>>

type LayerDriverOutput<TDefinition, TDriver> = TDriver extends { output: { schema: StandardSchemaV1<unknown, infer TOutput> } }
  ? TOutput
  : TDefinition extends AgentDefinition<infer _TRuntimeConfig, infer _TCallOptions, infer _TInvoker, infer _TContext, infer _TOutput, infer _TDataInput, infer TDriverOutput, unknown, unknown>
    ? TDriverOutput
    : never



type LayerInterceptOutput<TDefinition, TIntercept, TReplace extends boolean> = TReplace extends true
  ? AgentInterceptOutput<TIntercept>
  : TDefinition extends import("../types.ts").AgentInterceptOutputCarrier<infer TOutput> ? TOutput : never

type LayerOutput<TDefinition, TIntercept, TReplace extends boolean, TDriver = never> = LayerDriverOutput<TDefinition, [TDriver] extends [never] ? {} : TDriver> | LayerInterceptOutput<TDefinition, TIntercept, TReplace>

type LayerOutputFor<TDefinition, TIntercept, TDriver = never> = LayerOutput<TDefinition, TIntercept, [TIntercept] extends [never] ? false : true, TDriver>

type LayerDefinition<TDefinition, TDataInput, TData, TIntercept, TReplace extends boolean, TDriver = never> = TDefinition extends AgentDefinition<infer TRuntimeConfig, infer TCallOptions, infer TInvoker, infer TContext, infer _TOutput, infer _TDataInput, infer _TDriverOutput, unknown, unknown>
  ? Omit<TDefinition, keyof AgentDefinition> & AgentDefinition<TRuntimeConfig, TCallOptions, TInvoker, TContext, LayerOutput<TDefinition, TIntercept, TReplace, TDriver>, TDataInput, [TDriver] extends [never] ? _TDriverOutput : LayerDriverOutput<TDefinition, TDriver>, TData, LayerInterceptOutput<TDefinition, TIntercept, TReplace>>
    // The layer replaces `channels` with the generic type, so keep the parent's declared Channels in the state.
    & (TDefinition extends { [configuredAgentWorkspace]: unknown } ? {} : { [configuredAgentWorkspace]: ConfiguredWorkspaceState<TDefinition> })
  : never

type ConfiguredLayerSettings<TDefinition, TSchema, TIntercept, TDriver> = ConfiguredAgentSettings<LayerDefinition<TDefinition, LayerDataInput<TDefinition, TSchema>, LayerData<TDefinition, TSchema>, TIntercept, [TIntercept] extends [never] ? false : true, TDriver>>

type ConfiguredCapabilitiesWorkspace<TCapabilities> = TCapabilities extends readonly (infer TCapability)[]
  ? TCapability extends { workspace: object | ((...args: any[]) => any) }
    ? true
    : TCapability extends { capabilities: infer TNested }
      ? ConfiguredCapabilitiesWorkspace<TNested>
      : never
  : never

type ConfiguredChannelsWorkspace<TChannels> = TChannels extends object
  ? { [K in keyof TChannels]: TChannels[K] extends (...args: any[]) => infer TResult
    ? ConfiguredChannelsWorkspace<{ value: TResult }>
    : TChannels[K] extends { capabilities: infer TCapabilities }
      ? ConfiguredCapabilitiesWorkspace<TCapabilities>
      : TChannels[K] extends { workspace: object | ((...args: any[]) => any) }
        ? true
        : never }[keyof TChannels]
  : never

// Track contribution identities so replacements can remove inferred Workspace access.
declare const configuredAgentWorkspace: unique symbol

type ConfiguredWorkspaceState<TDefinition> = TDefinition extends { [configuredAgentWorkspace]: infer TState }
  ? TState
  : { workspace: TDefinition extends { __vitehubWorkspaceAgent: true } ? true : false, capabilities: undefined, channels: TDefinition extends { readonly channels: infer TChannels } ? TChannels : undefined }

// Drop the index signature of AgentChannels, so only Channels with a declared name remain.
type DeclaredChannelInputs<TChannels> = { [K in keyof TChannels as K extends string ? string extends K ? never : K : never]: TChannels[K] }

// defineAgent() calls Channel factories and normalizes `defineChannel()` values to Agent Channel definitions.
type DeclaredAgentChannel<TInput> = [TInput] extends [never]
  ? AgentChannelDefinition
  : TInput extends (...args: never[]) => infer TChannel
    ? TChannel
    : TInput extends { kind: string } | undefined ? TInput : AgentChannelDefinition

type KnownChannelKeys<TChannels> = TChannels extends object ? keyof DeclaredChannelInputs<TChannels> : never

type RequiredChannelKeys<TChannels, TKey = KnownChannelKeys<TChannels>> = TKey extends PropertyKey
  ? [TChannels] extends [Record<TKey, unknown>] ? TKey : never
  : never

type RequiredNamedChannelKeys<TNames extends readonly string[], TName = TNames[number]> = number extends TNames["length"] ? never : TName extends string
  ? {} extends Record<TName, unknown> ? never
    : true extends { [TIndex in keyof TNames]-?: [TNames[TIndex]] extends [TName] ? true : false }[number] ? TName : never
  : never

type ChannelInputMap<TChannels> = TChannels extends readonly string[]
  ? Record<RequiredNamedChannelKeys<TChannels>, AgentChannelDefinition> & Partial<Record<TChannels[number], AgentChannelDefinition>>
  : TChannels

type ChannelInputAt<TChannels, TKey> = TChannels extends object ? TKey extends keyof TChannels ? TChannels[TKey] : never : never

type MergedChannelInput<TParent, TChild, TKey> = TKey extends RequiredChannelKeys<TChild>
  ? ChannelInputAt<TChild, TKey>
  : ChannelInputAt<TParent, TKey> | ChannelInputAt<TChild, TKey>

type MergeChannelInputMaps<TParent, TChild, TKeys = KnownChannelKeys<TParent | TChild>, TRequired = RequiredChannelKeys<TParent> | RequiredChannelKeys<TChild>, TIndex = ChannelInputAt<TParent | TChild, string>> = {
  [TKey in Extract<TKeys, TRequired & PropertyKey>]: Exclude<MergedChannelInput<TParent, TChild, TKey>, undefined>
} & {
  [TKey in Exclude<Extract<TKeys, PropertyKey>, TRequired>]?: MergedChannelInput<TParent, TChild, TKey>
} & ([TIndex] extends [never] ? unknown : Partial<Record<string, TIndex>>)

type MergeConfiguredChannels<TParent, TChild, TChildMap = ChannelInputMap<TChild>> = [TChildMap] extends [undefined]
  ? TParent
  : ([TParent] extends [undefined] ? MergeChannelInputMaps<undefined, NonNullable<TChildMap>> : MergeChannelInputMaps<TParent, TChildMap>)
    | (undefined extends TParent & TChildMap ? undefined : never)

type ChannelOptionsInput<TOptions, TChannels> = "channels" extends keyof TOptions ? TOptions["channels"] : TChannels

type WithDeclaredAgentChannels<TDefinition, TChannels, TDeclared = DeclaredChannelInputs<NonNullable<TChannels>>> = [keyof TDeclared] extends [never]
  ? TDefinition
  : Omit<TDefinition, "channels"> & {
      readonly channels: { readonly [TKey in keyof TDeclared]: DeclaredAgentChannel<TDeclared[TKey]> } | (undefined extends TChannels ? undefined : never)
    }

type ConfiguredCapabilityMembers<TCapabilities> = TCapabilities extends readonly (infer TCapability)[] ? TCapability : never

// Brands are erased at runtime; enum members compare by their string values.
type ConfiguredCapabilityString<TId> = TId extends string
  ? TId extends infer TValue & Pick<TId, Exclude<keyof TId, keyof string>>
    ? TValue extends string ? `${TValue}` : string
    : string
  : never

type RetainedConfiguredCapabilityMembers<TParent, TChildId> = TParent extends { id: infer TParentId }
  ? [ConfiguredCapabilityString<TParentId> & ConfiguredCapabilityString<TChildId>] extends [never]
    ? TParent
    : never
  : TParent

// Widened IDs can overlap literal replacements, so only retain provably distinct IDs.
type MergeConfiguredCapabilityMembers<TParent, TChild> = RetainedConfiguredCapabilityMembers<TParent, TChild extends { id: infer TId } ? TId : never> | TChild

type MergeConfiguredCapabilities<TParent, TChild> = TChild extends undefined
  ? TParent
  : TParent extends readonly unknown[]
    ? TChild extends readonly unknown[]
      ? readonly MergeConfiguredCapabilityMembers<ConfiguredCapabilityMembers<TParent>, ConfiguredCapabilityMembers<TChild>>[]
      : TChild
    : TChild

type MergeConfiguredWorkspaceState<TDefinition, TWorkspace, TCapabilities, TChannels> =
  ConfiguredWorkspaceState<TDefinition> extends { workspace: infer TExplicit, capabilities: infer TParentCapabilities, channels: infer TParentChannels }
    ? {
        workspace: TWorkspace extends WorkspaceAgentWorkspaceConfig ? true : TExplicit
        capabilities: MergeConfiguredCapabilities<TParentCapabilities, TCapabilities>
        channels: MergeConfiguredChannels<TParentChannels, TChannels>
      }
    : never

type ConfiguredAgentWorkspace<TDefinition, TWorkspace, TCapabilities, TChannels,
  TState = MergeConfiguredWorkspaceState<TDefinition, TWorkspace, TCapabilities, TChannels>> =
  TState extends { workspace: infer TExplicit, capabilities: infer TMergedCapabilities, channels: infer TMergedChannels }
    ? WithDeclaredAgentChannels<[TExplicit] extends [true]
        ? ConfiguredWorkspaceDefinition<Omit<TDefinition, typeof configuredAgentWorkspace>, TCapabilities>
        : true extends ConfiguredCapabilitiesWorkspace<TMergedCapabilities> | ConfiguredChannelsWorkspace<DeclaredChannelInputs<TMergedChannels>>
          ? ConfiguredWorkspaceDefinition<Omit<AgentDefinitionFromWorkspace<TDefinition>, typeof configuredAgentWorkspace>, TCapabilities>
          : ConfiguredContextDefinition<Omit<AgentDefinitionFromWorkspace<TDefinition>, typeof configuredAgentWorkspace>, TCapabilities>, TMergedChannels>
      & { [configuredAgentWorkspace]: TState }
    : never

type ConfiguredContextDefinition<TDefinition, TCapabilities> = TDefinition extends AgentDefinition<infer TRuntimeConfig, infer TCallOptions, infer TInvoker, infer TContext, infer TOutput, infer TDataInput, infer TDriverOutput, infer TData, unknown>
  ? Omit<TDefinition, keyof AgentDefinition> & AgentDefinition<TRuntimeConfig, TCallOptions, TInvoker,
      TContext & AgentCapabilitiesInvocationContextValues<ConfiguredAgentSettings<TDefinition>["capabilities"] | TCapabilities>,
      TOutput, TDataInput, TDriverOutput, TData, LayerInterceptOutput<TDefinition, never, false>>
  : never

type AgentDefinitionFromWorkspace<TDefinition> = TDefinition extends { __vitehubWorkspaceAgent: true } & AgentDefinition<infer TRuntimeConfig, infer TCallOptions, infer TInvoker, infer TContext, infer TOutput, infer TDataInput, infer TDriverOutput, infer TData, unknown>
  ? AgentDefinition<TRuntimeConfig, TCallOptions, TInvoker, TContext, TOutput, TDataInput, TDriverOutput, TData, LayerInterceptOutput<TDefinition, never, false>>
  : TDefinition

type ConfiguredWorkspaceDefinition<TDefinition, TCapabilities = ConfiguredAgentSettings<TDefinition>["capabilities"]> = TDefinition extends AgentDefinition<infer TRuntimeConfig, infer TCallOptions, infer TInvoker, infer TContext, infer TOutput, infer TDataInput, infer TDriverOutput, infer TData, unknown>
  ? Omit<TDefinition, keyof AgentDefinition> & WorkspaceAgentDefinition<TRuntimeConfig, WorkspaceName, TCallOptions, TInvoker,
      TContext & AgentCapabilitiesInvocationContextValues<ConfiguredAgentSettings<TDefinition>["capabilities"] | TCapabilities>,
      AgentCapabilitiesInput<TRuntimeConfig>, TOutput, TDataInput, TData, TDriverOutput, LayerInterceptOutput<TDefinition, never, false>> & AgentDefinition<TRuntimeConfig, TCallOptions, TInvoker, TContext, TOutput, TDataInput, TDriverOutput, TData, LayerInterceptOutput<TDefinition, never, false>>
  : never

export interface DefineAgent {
  (options: ExternalAgentOptions): AgentDefinition

  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    TContextValues extends object = AgentInvocationContextValues,
    TOutput = unknown,
    TParent extends WorkspaceAgentDefinition<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TInvokerProfile, TContextValues, any, TOutput, unknown, unknown, unknown, unknown> = WorkspaceAgentDefinition<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TInvokerProfile, TContextValues, any, TOutput, unknown, unknown, unknown, unknown>,
    const TChannels extends AgentSettings<TRuntimeConfig>["channels"] = undefined,
    TSchema extends StandardSchemaV1<any, any> | undefined = undefined,
    TIntercept = never,
    const TDriver extends Partial<AgentDriver> = {},
    const TChannelOptions extends { channels?: unknown } = {},
  >(
    options: Omit<Partial<AgentSettings<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, AgentCapabilitiesInput<TRuntimeConfig>, LayerOutputFor<TParent, TIntercept, TDriver>, AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, LayerOutputFor<TParent, TIntercept, TDriver>>, LayerData<TParent, TSchema>, TIntercept, LayerDataInput<TParent, TSchema>>>, "driver" | "workspace" | "data" | "intercept" | "channels" | "hooks"> & {
      extends: TParent & { options?: never }
      driver?: TDriver & Partial<AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues>>
      channels?: TChannels
      hooks?: ConfiguredAgentHooks<NoInfer<TParent>, TChannels, LayerData<TParent, TSchema>, LayerOutputFor<TParent, TIntercept, TDriver>>
      data?: TSchema
      intercept?: AgentInterceptHandler<TRuntimeConfig, CALL_OPTIONS, TContextValues, LayerData<TParent, TSchema>, TIntercept>
      workspace?: WorkspaceAgentWorkspaceConfig
    } & TChannelOptions,
  ): ConfiguredAgentWorkspace<ConfiguredWorkspaceDefinition<LayerDefinition<TParent, LayerDataInput<TParent, TSchema>, LayerData<TParent, TSchema>, TIntercept, [TIntercept] extends [never] ? false : true, TDriver>>, undefined, undefined, ChannelOptionsInput<TChannelOptions, TChannels>>

  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    TContextValues extends object = AgentInvocationContextValues,
    TOutput = unknown,
    TParent extends AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, TOutput, unknown, unknown, unknown, unknown> = AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, TOutput, unknown, unknown, unknown, unknown>,
    const TChannels extends AgentSettings<TRuntimeConfig>["channels"] = undefined,
    TSchema extends StandardSchemaV1<any, any> | undefined = undefined,
    TIntercept = never,
    const TDriver extends Partial<AgentDriver> = {},
    const TChannelOptions extends { channels?: unknown } = {},
  >(
    options: Omit<Partial<AgentSettings<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, AgentCapabilitiesInput<TRuntimeConfig>, LayerOutputFor<TParent, TIntercept, TDriver>, AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, LayerOutputFor<TParent, TIntercept, TDriver>>, LayerData<TParent, TSchema>, TIntercept, LayerDataInput<TParent, TSchema>>>, "driver" | "workspace" | "data" | "intercept" | "channels" | "hooks"> & {
      extends: TParent & { options?: never }
      driver?: TDriver & Partial<AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues>>
      channels?: TChannels
      hooks?: ConfiguredAgentHooks<NoInfer<TParent>, TChannels, LayerData<TParent, TSchema>, LayerOutputFor<TParent, TIntercept, TDriver>>
      data?: TSchema
      intercept?: AgentInterceptHandler<TRuntimeConfig, CALL_OPTIONS, TContextValues, LayerData<TParent, TSchema>, TIntercept>
      workspace?: WorkspaceAgentWorkspaceConfig
    } & TChannelOptions,
  ): ConfiguredAgentWorkspace<LayerDefinition<TParent, LayerDataInput<TParent, TSchema>, LayerData<TParent, TSchema>, TIntercept, [TIntercept] extends [never] ? false : true, TDriver>, undefined, undefined, ChannelOptionsInput<TChannelOptions, TChannels>>

  <TOptions extends object, TDefinition extends AgentDefinitionConstraint, const TConfigKey extends string = never>(options: {
    configKey?: TConfigKey & (TConfigKey extends keyof AgentSettings | "extends" | "preset" | "presets" | "options" | "configure" | "configKey" | "resolve" | "run" | "constructor" | "prototype" ? never : unknown)
    options: TOptions & ConfiguredOptionsRecord<TOptions>
    configure: (options: TOptions) => TDefinition
  }): ConfiguredAgentDefinition<TOptions, TDefinition, TConfigKey>

  <
    TDefinition extends ConfiguredAgentDefinition<object, AgentDefinitionLike>,
    const TWorkspace extends { workspace?: WorkspaceAgentWorkspaceConfig, channels?: unknown } = {},
    const TKeys extends PropertyKey = never,
    const TCapabilities extends ConfiguredAgentSettings<NoInfer<TDefinition>>["capabilities"] = undefined,
    const TChannels extends ConfiguredAgentSettings<NoInfer<TDefinition>>["channels"] = undefined,
    TSchema extends StandardSchemaV1<any, any> | undefined = undefined,
    TIntercept = never,
    const TDriver extends Partial<AgentDriver> = {},
  >(options:
    Omit<Partial<ConfiguredLayerSettings<NoInfer<TDefinition>, TSchema, TIntercept, TDriver>>, "driver" | "workspace" | "capabilities" | "channels" | "data" | "intercept" | "hooks"> & {
      driver?: TDriver & Partial<AgentDriver>
      hooks?: ConfiguredAgentHooks<NoInfer<TDefinition>, TChannels, LayerData<TDefinition, TSchema>, LayerOutputFor<TDefinition, TIntercept, TDriver>>
      data?: TSchema
      intercept?: AgentInterceptHandler<AgentRuntimeConfig, unknown, AgentInvocationContextValues, LayerData<NoInfer<TDefinition>, TSchema>, TIntercept>
      capabilities?: TCapabilities
      channels?: TChannels
    } & ConfiguredPresetSelection<TDefinition, TDefinition> & ConfiguredAgentWorkspaceOptions<TWorkspace, TDefinition, TKeys>
  ): ConfiguredAgentDefinition<TDefinition["options"], ConfiguredAgentWorkspace<LayerDefinition<TDefinition, LayerDataInput<TDefinition, TSchema>, LayerData<TDefinition, TSchema>, TIntercept, [TIntercept] extends [never] ? false : true, TDriver>, TWorkspace["workspace"], TCapabilities, ChannelOptionsInput<TWorkspace, TChannels>>, TDefinition extends { configKey: infer TKey extends string } ? TKey : never>

  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    Name extends WorkspaceName = WorkspaceName,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    const TCapabilities extends AgentStaticCapabilitiesList<TRuntimeConfig, Name> | undefined = readonly AgentCapabilityDefinition<TRuntimeConfig, Name>[] | undefined,
    TOutput = unknown,
    const TChannels extends AgentSettings<TRuntimeConfig>["channels"] = undefined,
    TData = unknown,
    TIntercept = never,
    TDataInput = TData,
    const TOptions extends Omit<WorkspaceAgentOptions<
      TRuntimeConfig,
      Name,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>,
      TOutput,
      CustomAgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    >, "hooks" | "driver"> = Omit<WorkspaceAgentOptions<
      TRuntimeConfig,
      Name,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>,
      TOutput,
      CustomAgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    >, "hooks" | "driver">,
  >(
    options: TOptions & { channels?: TChannels, hooks?: AgentDefinitionHooks<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, AgentChannelMessageOf<TChannels>, TData>, capabilities?: AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>, driver: CustomAgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>, data?: StandardSchemaV1<TDataInput, TData>, intercept?: AgentInterceptHandler<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TData, TIntercept> } & ValidateWorkspaceAgentOptions<TOptions>,
  ): ConfiguredAgentWorkspace<WorkspaceAgentDefinition<TRuntimeConfig, Name, CALL_OPTIONS, AgentInvokerProfileOf<TOptions>, AgentCapabilitiesInvocationContextValues<TCapabilities>, AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, TDataInput, TData, TOutput, AgentInterceptOutput<TIntercept>>, TOptions["workspace"], TCapabilities, ChannelOptionsInput<TOptions, TChannels>>
  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    Name extends WorkspaceName = WorkspaceName,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    const TCapabilities extends AgentStaticCapabilitiesList<TRuntimeConfig, Name> | undefined = readonly AgentCapabilityDefinition<TRuntimeConfig, Name>[] | undefined,
    TOutput = unknown,
    const TChannels extends AgentSettings<TRuntimeConfig>["channels"] = undefined,
    TData = unknown,
    TIntercept = never,
    TDataInput = TData,
    const TOptions extends Omit<WorkspaceAgentOptions<
      TRuntimeConfig,
      Name,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>,
      TOutput,
      AgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    >, "hooks" | "driver"> = Omit<WorkspaceAgentOptions<
      TRuntimeConfig,
      Name,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>,
      TOutput,
      AgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    >, "hooks" | "driver">,
  >(
    options: TOptions & { channels?: TChannels, hooks?: AgentDefinitionHooks<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, AgentChannelMessageOf<TChannels>, TData>, capabilities?: AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>, driver: AgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>, data?: StandardSchemaV1<TDataInput, TData>, intercept?: AgentInterceptHandler<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TData, TIntercept> } & ValidateWorkspaceAgentOptions<TOptions>,
  ): ConfiguredAgentWorkspace<WorkspaceAgentDefinition<TRuntimeConfig, Name, CALL_OPTIONS, AgentInvokerProfileOf<TOptions>, AgentCapabilitiesInvocationContextValues<TCapabilities>, AgentCapabilitiesOption<TRuntimeConfig, Name, CALL_OPTIONS, TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, TDataInput, TData, TOutput, AgentInterceptOutput<TIntercept>>, TOptions["workspace"], TCapabilities, ChannelOptionsInput<TOptions, TChannels>>
  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    const TCapabilities extends AgentStaticCapabilitiesList<TRuntimeConfig> | undefined = readonly AgentCapabilityDefinition<TRuntimeConfig>[] | undefined,
    TOutput = unknown,
    const TChannels extends AgentSettings<TRuntimeConfig>["channels"] = undefined,
    TData = unknown,
    TIntercept = never,
    TDataInput = TData,
    const TChannelOptions extends { channels?: unknown } = {},
  >(
    options: Omit<AgentSettings<
      TRuntimeConfig,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>,
      TOutput,
      CustomAgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    >, "hooks"> & { hooks?: AgentDefinitionHooks<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, AgentChannelMessageOf<TChannels>, TData>, capabilities?: AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>, workspace?: never, channels?: TChannels } & TChannelOptions,
  ): ConfiguredAgentWorkspace<AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, TDataInput, TOutput, TData, AgentInterceptOutput<TIntercept>>, undefined, TCapabilities, ChannelOptionsInput<TChannelOptions, TChannels>>
  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    const TCapabilities extends AgentStaticCapabilitiesList<TRuntimeConfig> | undefined = readonly AgentCapabilityDefinition<TRuntimeConfig>[] | undefined,
    TOutput = unknown,
    const TChannels extends AgentSettings<TRuntimeConfig>["channels"] = undefined,
    TData = unknown,
    TIntercept = never,
    TDataInput = TData,
    const TChannelOptions extends { channels?: unknown } = {},
  >(
    options: Omit<AgentSettings<
      TRuntimeConfig,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>,
      TOutput,
      AgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    >, "hooks"> & { hooks?: AgentDefinitionHooks<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, AgentChannelMessageOf<TChannels>, TData>, capabilities?: AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>, workspace?: never, channels?: TChannels } & TChannelOptions,
  ): ConfiguredAgentWorkspace<AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, TDataInput, TOutput, TData, AgentInterceptOutput<TIntercept>>, undefined, TCapabilities, ChannelOptionsInput<TChannelOptions, TChannels>>
  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    const TCapabilities extends AgentStaticCapabilitiesList<TRuntimeConfig> | undefined = readonly AgentCapabilityDefinition<TRuntimeConfig>[] | undefined,
    TOutput = unknown,
    TData = unknown,
    TIntercept = never,
    TDataInput = TData,
  >(
    options: AgentSettings<
      TRuntimeConfig,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>,
      TOutput,
      CustomAgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    > & { capabilities?: AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>, workspace?: never },
  ): AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, TDataInput, TOutput, TData, AgentInterceptOutput<TIntercept>>
  <
    TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
    CALL_OPTIONS = unknown,
    const TInvokerProfile extends AgentInvoker = AgentInvoker,
    const TCapabilities extends AgentStaticCapabilitiesList<TRuntimeConfig> | undefined = readonly AgentCapabilityDefinition<TRuntimeConfig>[] | undefined,
    TOutput = unknown,
    TData = unknown,
    TIntercept = never,
    TDataInput = TData,
  >(
    options: AgentSettings<
      TRuntimeConfig,
      CALL_OPTIONS,
      TInvokerProfile,
      AgentCapabilitiesInvocationContextValues<TCapabilities>,
      AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>,
      TOutput,
      AgentDriver<TRuntimeConfig, CALL_OPTIONS, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput>,
      TData,
      TIntercept,
      TDataInput
    > & { capabilities?: AgentCapabilitiesOption<TRuntimeConfig, WorkspaceName, CALL_OPTIONS, TCapabilities>, workspace?: never },
  ): AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, AgentCapabilitiesInvocationContextValues<TCapabilities>, TOutput | AgentInterceptOutput<TIntercept>, TDataInput, TOutput, TData, AgentInterceptOutput<TIntercept>>

}
