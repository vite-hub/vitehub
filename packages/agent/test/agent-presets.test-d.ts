import { expectTypeOf, it } from "vitest"
import { codexDriver, defineAgent, defineCapability } from "../src/index.ts"
import { runAgentInline } from "../src/internal/agent-run.ts"
import { github, gmail, type GmailMessage } from "@vite-hub/channels/adapters"
import type { AgentChannelDefinition, AgentChannelMessageOf, AgentRuntimeContext, WorkspaceAgentWorkspaceConfig } from "../src/index.ts"
import type { GmailChannel } from "../src/channels.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"

it("selects a parent with extends and rejects preset selection", () => {
  const notes = defineAgent({ driver: codexDriver(), workspace: {} })
  const agent = defineAgent({ extends: notes, driver: { model: "custom" } })
  expectTypeOf(agent.__vitehubWorkspaceAgent).toEqualTypeOf<true>()

  // @ts-expect-error `preset` and `presets` are not Agent options. Use `extends`.
  defineAgent({ preset: "notes", presets: { notes } })
  // @ts-expect-error A parent must be an Agent Definition.
  defineAgent({ extends: { driver: codexDriver() } })
  // @ts-expect-error Legacy selection keys remain reserved as named option blocks.
  defineAgent({ configKey: "preset", options: {}, configure: () => notes })
  // @ts-expect-error Legacy selection keys remain reserved as named option blocks.
  defineAgent({ configKey: "presets", options: {}, configure: () => notes })
})

it("types preset options, nested overrides and chained definitions", () => {
  const preset = defineAgent({
    options: { autoMerge: false, filter: {} as { author?: { allow?: string[] }, when?: (value: string) => boolean } },
    configure: options => {
      expectTypeOf(options.autoMerge).toEqualTypeOf<boolean>()
      return defineAgent({ driver: codexDriver(), workspace: {} })
    },
  })
  const configured = defineAgent({ extends: preset, options: { autoMerge: true, filter: { author: { allow: ["me"] } } } })
  expectTypeOf(configured.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const child = defineAgent({ extends: configured, options: { autoMerge: false } })
  expectTypeOf(child.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  // @ts-expect-error Option names come from the preset.
  defineAgent({ extends: preset, options: { repairs: true } })
  // @ts-expect-error Nested options retain the declared types.
  defineAgent({ extends: child, options: { filter: { author: { allow: "me" } } } })
  // @ts-expect-error Callbacks retain their parameter types.
  defineAgent({ extends: child, options: { filter: { when: (value: number) => value > 0 } } })
  // @ts-expect-error A configure callback must return a definition.
  defineAgent({ options: {}, configure: () => ({ driver: codexDriver() }) })
})

it("preserves workspace overrides on configurable presets", () => {
  const plain = defineAgent({ options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver() }) })
  const workspace = defineAgent({ extends: plain, workspace: {}, options: { enabled: false } })
  expectTypeOf(workspace.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  expectTypeOf(workspace.options.enabled).toEqualTypeOf<boolean>()
  const child = defineAgent({ extends: workspace, workspace: { mode: "read" }, options: { enabled: true } })
  expectTypeOf(child.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
})

it("does not guarantee Workspace access from optional configured preset overrides", () => {
  const plain = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver() }) })
  const workspaceCapability = defineCapability({ id: "workspace", workspace: {} })
  function checkWorkspace(workspace: WorkspaceAgentWorkspaceConfig | undefined) {
    const extended = defineAgent({ extends: plain, workspace })
    const selected = defineAgent({ extends: plain, workspace })
    // @ts-expect-error An optional Workspace override may leave the definition without Workspace access.
    void extended.__vitehubWorkspaceAgent
    // @ts-expect-error Named selection preserves the same uncertainty.
    void selected.__vitehubWorkspaceAgent
    const child = defineAgent({ extends: extended })
    // @ts-expect-error Extending the uncertain definition does not guarantee Workspace access.
    void child.__vitehubWorkspaceAgent
    const explicit = defineAgent({ extends: extended, workspace: {} })
    expectTypeOf(explicit.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
    const inherited = defineAgent({ extends: explicit, workspace })
    expectTypeOf(inherited.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
    const contributed = defineAgent({ extends: extended, capabilities: [workspaceCapability] })
    expectTypeOf(contributed.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
    // @ts-expect-error Inferring the Workspace property must not accept unknown settings.
    defineAgent({ extends: plain, workspace, unknownSetting: true })
  }
  void checkWorkspace
  function checkOptionalProperty(settings: { workspace?: WorkspaceAgentWorkspaceConfig }) {
    const extended = defineAgent({ extends: plain, ...settings })
    const selected = defineAgent({ extends: plain, ...settings })
    // @ts-expect-error An optional property may be absent.
    void extended.__vitehubWorkspaceAgent
    // @ts-expect-error Named selection also accepts optional properties without promising Workspace access.
    void selected.__vitehubWorkspaceAgent
  }
  void checkOptionalProperty
})

it("rejects unsupported settings in every union spread member", () => {
  const plain = defineAgent({ options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver() }) })
  function checkSettings(settings: { workspace?: WorkspaceAgentWorkspaceConfig } | { unknownSetting: true }) {
    // @ts-expect-error A possible spread member contains an unsupported Agent setting.
    defineAgent({ extends: plain, ...settings })
    // @ts-expect-error Named selection validates every possible spread member too.
    defineAgent({ extends: plain, ...settings })
  }
  void checkSettings
})

it("preserves structured output from configure through selection and extension", () => {
  const schema = {} as StandardSchemaV1<unknown, { summary: string }>
  const preset = defineAgent({ options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver({ output: { schema } }) }) })
  const selected = defineAgent({ extends: preset, options: { enabled: false } })
  const extended = defineAgent({ extends: selected, workspace: {}, hooks: { "agent:finish": event => {
    expectTypeOf(event.result).toEqualTypeOf<{ summary: string } | undefined>()
  } } })
  expectTypeOf(runAgentInline(extended, {} as AgentRuntimeContext, {})).resolves.toEqualTypeOf<Response | { summary: string }>()
})

it("exposes only the outer configuration when configure returns a configured Agent", () => {
  const inner = defineAgent({ options: { inner: true }, configure: () => defineAgent({ driver: codexDriver(), workspace: {} }) })
  const outer = defineAgent({ options: { outer: true }, configure: () => defineAgent({ extends: inner }) })
  expectTypeOf(outer.options.outer).toEqualTypeOf<boolean>()
  expectTypeOf(outer.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  // @ts-expect-error The outer preset replaces the inner option contract.
  void outer.options.inner
  // @ts-expect-error Inner options cannot be passed to the outer preset.
  defineAgent({ extends: outer, options: { inner: false } })
})

it("infers Workspace access contributed to configured presets", () => {
  const plain = defineAgent({ options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver() }) })
  const capability = defineCapability({ id: "workspace", workspace: {} })
  const selected = defineAgent({ extends: plain, capabilities: [capability] })
  expectTypeOf(selected.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  expectTypeOf(selected.options.enabled).toEqualTypeOf<boolean>()
  const extended = defineAgent({ extends: plain, capabilities: [capability] })
  expectTypeOf(extended.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const channel = defineAgent({ extends: plain, channels: { custom: { kind: "custom", capabilities: [capability] } } })
  expectTypeOf(channel.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const child = defineAgent({ extends: channel, options: { enabled: false } })
  expectTypeOf(child.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const noWorkspace = defineCapability({ id: "plain", metadata: {} })
  const unchanged = defineAgent({ extends: plain, capabilities: [noWorkspace] })
  // @ts-expect-error Capabilities without Workspace access do not promote the definition.
  void unchanged.__vitehubWorkspaceAgent
})

it("preserves built-in GitHub Workspace contributions through configured extensions", () => {
  const plain = defineAgent({ options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver() }) })
  const extended = defineAgent({ extends: plain, channels: { github: github({ pullRequest: true }) } })
  expectTypeOf(extended.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const selected = defineAgent({ extends: plain, channels: { github: () => github({ pullRequest: {} }) } })
  expectTypeOf(selected.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const configured = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), channels: { github: github({ pullRequest: { workspace: { mount: "repo" } } }) } }) })
  expectTypeOf(defineAgent({ extends: configured }).__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const disabled = defineAgent({ extends: extended, channels: { github: github({ pullRequest: { workspace: false } }) } })
  // @ts-expect-error Replacing the contributing Channel with disabled Workspace access removes it.
  void disabled.__vitehubWorkspaceAgent
  const noPullRequest = defineAgent({ extends: plain, channels: { github: github() } })
  // @ts-expect-error A GitHub Channel without pullRequest does not contribute a Workspace.
  void noPullRequest.__vitehubWorkspaceAgent
  const disabledPullRequest = defineAgent({ extends: plain, channels: { github: github({ pullRequest: false }) } })
  // @ts-expect-error A disabled pullRequest Channel does not contribute a Workspace.
  void disabledPullRequest.__vitehubWorkspaceAgent
})

it("accepts interface options and rejects non-record roots", () => {
  interface PresetOptions { enabled: boolean }
  const options: PresetOptions = { enabled: true }
  const preset = defineAgent({ options, configure: value => {
    expectTypeOf(value).toEqualTypeOf<PresetOptions>()
    return defineAgent({ driver: codexDriver() })
  } })
  expectTypeOf(defineAgent({ extends: preset, options: { enabled: false } }).options.enabled).toEqualTypeOf<boolean>()
  // @ts-expect-error The root options value must be a record, not an array.
  defineAgent({ options: [], configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error Promise roots are not plain option records.
  defineAgent({ options: Promise.resolve({ enabled: true }), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error Callback values may only be nested in a record.
  defineAgent({ options: () => true, configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error WeakMap roots are not plain option records.
  defineAgent({ options: new WeakMap(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error WeakSet roots are not plain option records.
  defineAgent({ options: new WeakSet(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error Error roots are not plain option records.
  defineAgent({ options: new Error(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error AbortController roots are not plain option records.
  defineAgent({ options: new AbortController(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error AbortSignal roots are not plain option records.
  defineAgent({ options: new AbortController().signal, configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error Blob roots are not plain option records.
  defineAgent({ options: new Blob([]), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error File roots inherit Blob and are not plain option records.
  defineAgent({ options: new File([], "input"), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error EventTarget roots are not plain option records.
  defineAgent({ options: new EventTarget(), configure: () => defineAgent({ driver: codexDriver() }) })
  defineAgent({ options: { target: new EventTarget() }, configure: value => {
    expectTypeOf(value.target).toEqualTypeOf<EventTarget>()
    return defineAgent({ driver: codexDriver() })
  } })
  // @ts-expect-error Request roots are not plain option records.
  defineAgent({ options: new Request("https://example.com"), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error Response roots are not plain option records.
  defineAgent({ options: new Response(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error Headers roots are not plain option records.
  defineAgent({ options: new Headers(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error FormData roots are not plain option records.
  defineAgent({ options: new FormData(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error URLSearchParams roots are not plain option records.
  defineAgent({ options: new URLSearchParams(), configure: () => defineAgent({ driver: codexDriver() }) })
  defineAgent({ options: { headers: new Headers(), form: new FormData(), blob: new Blob([]), request: new Request("https://example.com"), response: new Response() }, configure: value => {
    expectTypeOf(value.request).toEqualTypeOf<Request>()
    expectTypeOf(value.response).toEqualTypeOf<Response>()
    expectTypeOf(value.blob).toEqualTypeOf<Blob>()
    expectTypeOf(value.headers).toEqualTypeOf<Headers>()
    expectTypeOf(value.form).toEqualTypeOf<FormData>()
    return defineAgent({ driver: codexDriver() })
  } })
  // @ts-expect-error Built-in instances may only be nested in a record.
  defineAgent({ options: new Date(), configure: () => defineAgent({ driver: codexDriver() }) })
})

it("rejects option unions with non-record members and accepts record unions", () => {
  type RecordOptions = { enabled: boolean }
  function checkOptions(
    dateOptions: RecordOptions | Date,
    controllerOptions: RecordOptions | AbortController,
    headersOptions: RecordOptions | Headers,
    formOptions: RecordOptions | FormData,
    arrayOptions: RecordOptions | readonly string[],
    callbackOptions: RecordOptions | (() => boolean),
    recordOptions: RecordOptions | { mode: string },
  ) {
    // @ts-expect-error Every union member must be a record, excluding AbortController roots.
    defineAgent({ options: controllerOptions, configure: () => defineAgent({ driver: codexDriver() }) })
    // @ts-expect-error Every union member must be a record, excluding Headers roots.
    defineAgent({ options: headersOptions, configure: () => defineAgent({ driver: codexDriver() }) })
    // @ts-expect-error Every union member must be a record, excluding FormData roots.
    defineAgent({ options: formOptions, configure: () => defineAgent({ driver: codexDriver() }) })
    // @ts-expect-error Every union member must be a record, excluding Date roots.
    defineAgent({ options: dateOptions, configure: () => defineAgent({ driver: codexDriver() }) })
    // @ts-expect-error Every union member must be a record, excluding array roots.
    defineAgent({ options: arrayOptions, configure: () => defineAgent({ driver: codexDriver() }) })
    // @ts-expect-error Every union member must be a record, excluding callback roots.
    defineAgent({ options: callbackOptions, configure: () => defineAgent({ driver: codexDriver() }) })
    defineAgent({ options: recordOptions, configure: value => {
      expectTypeOf(value).toEqualTypeOf<RecordOptions | { mode: string }>()
      return defineAgent({ driver: codexDriver() })
    } })
  }
  void checkOptions
})

it("recomputes contributed Workspace types after channel and capability replacement", () => {
  const plain = defineAgent({ options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver() }) })
  const workspaceCapability = defineCapability({ id: "workspace", workspace: {} })
  const replacementCapability = defineCapability({ id: "workspace", metadata: {} })
  const channel = defineAgent({ extends: plain, channels: { custom: { kind: "custom", capabilities: [workspaceCapability] } } })
  const removedChannel = defineAgent({ extends: channel, channels: { custom: { kind: "custom" } } })
  // @ts-expect-error Replacing the only contributing channel removes Workspace access.
  void removedChannel.__vitehubWorkspaceAgent
  const capability = defineAgent({ extends: plain, capabilities: [workspaceCapability] })
  const removedCapability = defineAgent({ extends: capability, capabilities: [replacementCapability] })
  // @ts-expect-error Replacing the only contributing capability removes Workspace access.
  void removedCapability.__vitehubWorkspaceAgent
  const retainedChannel = defineAgent({ extends: channel, channels: { other: { kind: "custom" } } })
  expectTypeOf(retainedChannel.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const otherCapability = defineCapability({ id: "other", metadata: {} })
  const retainedCapability = defineAgent({ extends: capability, capabilities: [otherCapability] })
  expectTypeOf(retainedCapability.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const explicit = defineAgent({ extends: channel, workspace: {} })
  const retainedExplicit = defineAgent({ extends: explicit, channels: { custom: { kind: "custom" } } })
  expectTypeOf(retainedExplicit.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const baseWorkspace = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), workspace: {} }) })
  const retainedBase = defineAgent({ extends: baseWorkspace, channels: {}, capabilities: [] })
  expectTypeOf(retainedBase.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
})

it("removes Workspace contributed by a configured callback result", () => {
  const plain = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver() }) })
  const capability = defineCapability({ id: "workspace", workspace: {} })
  const preset = defineAgent({ options: { enabled: true }, configure: () => defineAgent({
    extends: plain, channels: { custom: { kind: "custom", capabilities: [capability] } },
  }) })
  expectTypeOf(preset.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const child = defineAgent({ extends: preset, channels: { custom: { kind: "custom" } } })
  // @ts-expect-error The callback's only Workspace contribution was replaced.
  void child.__vitehubWorkspaceAgent
})

it("recomputes Workspace contributions returned directly by configure", () => {
  const capability = defineCapability({ id: "workspace", workspace: {} })
  const replacement = defineCapability({ id: "workspace", metadata: {} })
  const capabilityPreset = defineAgent({ options: {}, configure: () => defineAgent({
    driver: codexDriver(), capabilities: [capability],
  }) })
  expectTypeOf(capabilityPreset.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const replacedCapability = defineAgent({ extends: capabilityPreset, capabilities: [replacement] })
  // @ts-expect-error Replacing the callback's only Capability removes Workspace access.
  void replacedCapability.__vitehubWorkspaceAgent
  const customPreset = defineAgent({ options: {}, configure: () => defineAgent({
    driver: { run: () => ({ text: "custom" }) }, capabilities: [capability],
  }) })
  expectTypeOf(customPreset.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const replacedCustom = defineAgent({ extends: customPreset, capabilities: [replacement] })
  // @ts-expect-error Custom Drivers use the same Capability replacement contract.
  void replacedCustom.__vitehubWorkspaceAgent
  const channelPreset = defineAgent({ options: {}, configure: () => defineAgent({
    driver: codexDriver(), channels: { custom: { kind: "custom", capabilities: [capability] } },
  }) })
  expectTypeOf(channelPreset.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const replacedChannel = defineAgent({ extends: channelPreset, channels: { custom: { kind: "custom" } } })
  // @ts-expect-error Replacing the callback's only Channel removes Workspace access.
  void replacedChannel.__vitehubWorkspaceAgent
  const retained = defineAgent({ extends: channelPreset, channels: { other: { kind: "custom" } } })
  expectTypeOf(retained.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const explicitPreset = defineAgent({ options: {}, configure: () => defineAgent({
    driver: codexDriver(), workspace: {}, capabilities: [capability],
  }) })
  const explicit = defineAgent({ extends: explicitPreset, capabilities: [replacement] })
  expectTypeOf(explicit.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
})

it("replaces the whole Capability value when either layer uses a resolver", () => {
  const workspace = defineCapability({ id: "workspace", workspace: {} })
  const plain = defineCapability({ id: "plain", metadata: {} })
  const preset = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), capabilities: [workspace] }) })
  const retained = defineAgent({ extends: preset, capabilities: [] })
  expectTypeOf(retained.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const replaced = defineAgent({ extends: preset, capabilities: () => [plain] })
  // @ts-expect-error A resolver replaces all inherited Capabilities regardless of ID.
  void replaced.__vitehubWorkspaceAgent
  const asyncReplaced = defineAgent({ extends: preset, capabilities: async () => [plain] })
  // @ts-expect-error Async resolvers use the same whole-value replacement.
  void asyncReplaced.__vitehubWorkspaceAgent
  const resolver = defineAgent({ extends: preset, capabilities: () => [workspace] })
  // @ts-expect-error Resolver results do not statically promote the definition.
  void resolver.__vitehubWorkspaceAgent
  const unchanged = defineAgent({ extends: resolver })
  // @ts-expect-error Preserving a resolver does not restore removed Workspace access.
  void unchanged.__vitehubWorkspaceAgent
  const array = defineAgent({ extends: unchanged, capabilities: [plain] })
  // @ts-expect-error A static list replaces an inherited resolver instead of merging IDs.
  void array.__vitehubWorkspaceAgent
  const explicit = defineAgent({ extends: preset, workspace: {}, capabilities: () => [plain] })
  expectTypeOf(explicit.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
})

it("requires complete method-bearing option values", () => {
  class Client {
    constructor(public endpoint: string) {}
    connect() { return this.endpoint }
  }
  const preset = defineAgent({
    options: { client: new Client("default"), nested: { client: new Client("nested"), enabled: true }, callback: (): boolean => true },
    configure: options => {
      expectTypeOf(options.client.connect()).toEqualTypeOf<string>()
      return defineAgent({ driver: codexDriver() })
    },
  })
  defineAgent({ extends: preset, options: { client: new Client("override") } })
  defineAgent({ extends: preset, options: { nested: { client: new Client("override") } } })
  defineAgent({ extends: preset, options: { callback: () => false } })
  // @ts-expect-error Class replacements must include their methods.
  defineAgent({ extends: preset, options: { client: { endpoint: "override" } } })
  // @ts-expect-error Nested class replacements must include their methods.
  defineAgent({ extends: preset, options: { nested: { client: { endpoint: "override" } } } })
})

it("does not retain Workspace access when widened Capability IDs can overlap", () => {
  const id: string = "workspace"
  const workspace = defineCapability({ id, workspace: {} })
  const plain = defineCapability({ id: "workspace", metadata: {} })
  const preset = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), capabilities: [workspace] }) })
  expectTypeOf(preset.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const replaced = defineAgent({ extends: preset, capabilities: [plain] })
  // @ts-expect-error The literal child ID can replace the widened parent ID.
  void replaced.__vitehubWorkspaceAgent
  const named = defineAgent({ extends: preset, capabilities: [plain] })
  // @ts-expect-error Named selection uses the same conservative replacement rule.
  void named.__vitehubWorkspaceAgent
  const retained = defineAgent({ extends: preset, capabilities: [] })
  expectTypeOf(retained.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const explicit = defineAgent({ extends: preset, workspace: {}, capabilities: [plain] })
  expectTypeOf(explicit.__vitehubWorkspaceAgent).toEqualTypeOf<true>()

  const unionWorkspace = defineCapability({ id: id as "workspace" | "other", workspace: {} })
  const unionPreset = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), capabilities: [unionWorkspace] }) })
  const unionReplaced = defineAgent({ extends: unionPreset, capabilities: [plain] })
  // @ts-expect-error A partially overlapping ID union cannot guarantee Workspace access.
  void unionReplaced.__vitehubWorkspaceAgent
  const unrelated = defineCapability({ id: "unrelated", metadata: {} })
  const disjoint = defineAgent({ extends: unionPreset, capabilities: [unrelated] })
  expectTypeOf(disjoint.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
})

it("removes Workspace access for equal branded and enum Capability IDs", () => {
  const workspace = defineCapability({ id: "workspace" as string & { brand: "parent" }, workspace: {} })
  const plain = defineCapability({ id: "workspace" as string & { brand: "child" }, metadata: {} })
  const preset = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), capabilities: [workspace] }) })
  const replaced = defineAgent({ extends: preset, capabilities: [plain] })
  // @ts-expect-error Distinct brands can have the same runtime string.
  void replaced.__vitehubWorkspaceAgent
  enum ParentId { Workspace = "workspace" }
  enum ChildId { Workspace = "workspace" }
  const enumWorkspace = defineCapability({ id: ParentId.Workspace, workspace: {} })
  const enumPlain = defineCapability({ id: ChildId.Workspace, metadata: {} })
  const enumPreset = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), capabilities: [enumWorkspace] }) })
  const enumReplaced = defineAgent({ extends: enumPreset, capabilities: [enumPlain] })
  // @ts-expect-error Distinct enums can have the same runtime string.
  void enumReplaced.__vitehubWorkspaceAgent
})

it("retains Workspace access for disjoint branded literal Capability IDs", () => {
  const workspace = defineCapability({ id: "workspace" as "workspace" & { brand: "parent" }, workspace: {} })
  const unrelated = defineCapability({ id: "unrelated" as "unrelated" & { brand: "child" }, metadata: {} })
  const same = defineCapability({ id: "workspace" as "workspace" & { brand: "child" }, metadata: {} })
  const preset = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), capabilities: [workspace] }) })
  const retained = defineAgent({ extends: preset, capabilities: [unrelated] })
  expectTypeOf(retained.__vitehubWorkspaceAgent).toEqualTypeOf<true>()
  const replaced = defineAgent({ extends: preset, capabilities: [same] })
  // @ts-expect-error Equal literal values replace each other despite distinct brands.
  void replaced.__vitehubWorkspaceAgent
})

it("rejects stream option roots and preserves nested streams", () => {
  // @ts-expect-error ReadableStream roots are not plain option records.
  defineAgent({ options: new ReadableStream<string>(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error WritableStream roots are not plain option records.
  defineAgent({ options: new WritableStream<string>(), configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error TransformStream roots are not plain option records.
  defineAgent({ options: new TransformStream<string, number>(), configure: () => defineAgent({ driver: codexDriver() }) })
  defineAgent({ options: { input: new ReadableStream<string>(), output: new WritableStream<string>(), transform: new TransformStream<string, number>() }, configure: value => {
    expectTypeOf(value.input).toEqualTypeOf<ReadableStream<string>>()
    expectTypeOf(value.output).toEqualTypeOf<WritableStream<string>>()
    expectTypeOf(value.transform).toEqualTypeOf<TransformStream<string, number>>()
    return defineAgent({ driver: codexDriver() })
  } })
})

it("types named blocks and tuples for configured presets", () => {
  const preset = defineAgent({ configKey: "repair", options: { enabled: true, steps: ["first"] }, configure: () => defineAgent({ driver: codexDriver() }) })
  expectTypeOf(preset.configKey).toEqualTypeOf<"repair">()
  const named = defineAgent({ extends: preset, repair: { enabled: false } })
  expectTypeOf(named.configKey).toEqualTypeOf<"repair">()
  defineAgent({ extends: [preset, { steps: [] }], repair: { enabled: false } })
  // @ts-expect-error Unknown options are rejected for the named block.
  defineAgent({ extends: preset, repair: { typo: true } })
  // @ts-expect-error Tuple options use the configured preset schema.
  defineAgent({ extends: [preset, { enabled: "yes" }] })
  // @ts-expect-error Extending a preset cannot rename its option block.
  defineAgent({ extends: preset, wrong: { enabled: false } })
})

it("rejects conflicting preset option selectors", () => {
  const preset = defineAgent({ configKey: "repair", options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver() }) })
  // @ts-expect-error Use named options or legacy options, not both.
  defineAgent({ extends: preset, repair: { enabled: true }, options: { enabled: false } })
  // @ts-expect-error Tuple options cannot also use legacy options.
  defineAgent({ extends: [preset, { enabled: true }], options: { enabled: false } })
})

it("types the declared Channels of an Agent and of its children", () => {
  const channel = github()
  type Channel = NonNullable<(typeof channel)["~channel"]>
  const agent = defineAgent({ driver: codexDriver(), channels: { github: channel } })
  expectTypeOf(agent.channels.github).toEqualTypeOf<Channel>()
  const child = defineAgent({ extends: agent, channels: { web: () => github() } })
  expectTypeOf(child.channels.github).toEqualTypeOf<Channel>()
  expectTypeOf(child.channels.web).toEqualTypeOf<Channel>()
  const preset = defineAgent({ options: { enabled: true }, configure: () => defineAgent({ driver: codexDriver(), channels: { github: github() } }) })
  expectTypeOf(defineAgent({ extends: preset }).channels.github.kind).toEqualTypeOf<"github">()
  // @ts-expect-error An Agent without Channels keeps the optional record.
  void defineAgent({ driver: codexDriver() }).channels.github
})

it("uses registry names instead of tuple keys for named Channels", () => {
  const agent = defineAgent({ driver: codexDriver(), channels: { mail: gmail(), repo: github() } })
  const named = defineAgent({ driver: codexDriver(), channels: ["mail"] })
  expectTypeOf(named.channels.mail).toEqualTypeOf<AgentChannelDefinition>()
  // @ts-expect-error The resulting record has no tuple index.
  void named.channels[0]
  // @ts-expect-error The resulting record has no tuple length.
  void named.channels.length
  const child = defineAgent({ extends: agent, channels: ["mail"] })
  expectTypeOf(child.channels.mail).toEqualTypeOf<AgentChannelDefinition>()
  expectTypeOf(child.channels.repo.kind).toEqualTypeOf<"github">()
  function check(names: readonly "mail"[]) {
    const selected = defineAgent({ driver: codexDriver(), channels: names })
    expectTypeOf(selected.channels.mail).toEqualTypeOf<AgentChannelDefinition | undefined>()
  }
  void check
})

it("types the raw gmail() value without fields that only the Agent Channel has", () => {
  const raw = gmail()
  expectTypeOf(raw).not.toHaveProperty("history")
  expectTypeOf(raw).not.toHaveProperty("triggers")
  expectTypeOf(raw).not.toHaveProperty("message")
  const channels = { direct: raw, factory: () => raw }
  const agent = defineAgent({ driver: codexDriver(), channels })
  expectTypeOf(agent.channels.direct).toEqualTypeOf<GmailChannel>()
  expectTypeOf(agent.channels.factory).toEqualTypeOf<GmailChannel>()
  type HookMessage = NonNullable<AgentChannelMessageOf<typeof channels>>
  expectTypeOf<HookMessage["data"]>().toEqualTypeOf<GmailMessage>()
  expectTypeOf<HookMessage["archive"]>().toBeCallableWith()
})

it("preserves conditional Channel presence and replacements", () => {
  function check(enabled: boolean) {
    const agent = defineAgent({ driver: codexDriver(), channels: enabled ? { mail: gmail() } : undefined })
    expectTypeOf(agent.channels?.mail.kind).toEqualTypeOf<"gmail" | undefined>()
    const preset = defineAgent({ options: {}, configure: () => defineAgent({ driver: codexDriver(), channels: { mail: gmail() } }) })
    const child = defineAgent({ extends: preset, channels: enabled ? { mail: github(), extra: github() } : undefined })
    expectTypeOf(child.channels.mail.kind).toEqualTypeOf<"github" | "gmail">()
    expectTypeOf(child.channels.extra?.kind).toEqualTypeOf<"github" | undefined>()
  }
  void check
})
