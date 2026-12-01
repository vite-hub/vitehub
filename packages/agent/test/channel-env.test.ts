import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { builtInChannelEnv, channelEnvValue } from "../src/channel-env.ts"
import { discoverAgentChannelEnv, discoverBuiltInChannelUses } from "../src/channel-env-discovery.ts"
import { ViteHubError } from "@vite-hub/runtime"

const kinds = Object.keys(builtInChannelEnv)

function uses(source: string) {
  return discoverBuiltInChannelUses(source, kinds).map(({ kind, optionKeys }) => ({ kind, keys: optionKeys && [...optionKeys].sort() }))
}

describe("built-in Channel discovery", () => {
  it("keeps Teams Env required for the runtime-supported adapter true value", () => {
    expect(uses(`
      import { teams } from "vite-hub/channels/adapters"
      teams({ adapter: true })
    `)).toEqual([{ kind: "teams", keys: [] }])
  })

  it("keeps Teams Env required for plain adapter options", () => {
    expect(uses(`
      import { teams } from "vite-hub/channels/adapters"
      teams({ adapter: { userName: "support" } })
    `)).toEqual([{ kind: "teams", keys: [] }])
  })

  it("keeps Teams Env required for upstream adapter options", () => {
    expect(uses(`
      import { teams } from "vite-hub/channels/adapters"
      teams({ adapter: { federated: { clientId: "managed-identity" }, token: () => "token" } })
    `)).toEqual([{ kind: "teams", keys: [] }])
  })

  it("omits Teams Env for custom adapter objects", () => {
    expect(uses(`
      import { teams } from "vite-hub/channels/adapters"
      teams({ adapter: { name: "custom" } })
    `)).toEqual([{ kind: "teams", keys: ["adapter"] }])
  })


  it.each(["as AgentOptions && actual", "satisfies AgentOptions || actual", "as AgentOptions ?? actual", "as AgentOptions ? actual : selected", "satisfies AgentOptions ? actual : selected"])("rejects runtime operations after unparenthesized settings assertions: %s", (expression) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { github, telegram } from "vite-hub/channels/adapters"
      const selected = { channels: { support: github } }
      const actual = { channels: { support: telegram } }
      export default defineAgent(selected ${expression})
    `)).toEqual([])
  })

  it("keeps conditional types in assertions", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(({} as T extends U ? A : B))
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("rejects runtime conditionals after a completed conditional type assertion", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ botToken: token } as T extends U ? A : B ? dynamicOptions : fallback)
    `)).toEqual([{ kind: "telegram", keys: undefined }])
  })

  it.each(["-", "+", "*", "/", "%", "**", "<", "<=", ">", ">=", "==", "===", "!=", "!==", "<<", ">>", ">>>", "^", "in", "instanceof", "&&", "||", "??"])("rejects runtime %s after Channel option assertions", (operator) => {
    for (const assertion of ["as", "satisfies"]) {
      // The parser reads `<` after a plain type name as the start of type arguments, so `{} as Type < value` does
      // not parse. TypeScript also rejects `<` and `<<` there.
      for (const type of operator.startsWith("<") ? ["Options<Runtime>"] : ["TelegramChannelOptions", "Options<Runtime>"]) {
        expect(uses(`
          import { telegram } from "vite-hub/channels/adapters"
          telegram({} ${assertion} ${type} ${operator} dynamicOptions)
        `)).toEqual([{ kind: "telegram", keys: undefined }])
      }
    }
  })

  it.each(["TelegramChannelOptions", "Options<Runtime>"])("rejects subtraction of a numeric literal after assertion to %s", (type) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({} as ${type} - 1)
    `)).toEqual([{ kind: "telegram", keys: undefined }])
  })

  it.each(["Options<Runtime>", "Options<() => Runtime>", "A | B", "A & B", "-1 | -2", "() => -1", "{ [K in keyof T]-?: T[K] }", "{ [K in keyof T]+?: T[K] }"])("preserves assertion type syntax: %s", (type) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({} as ${type})
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("finds factory calls imported from the Channels module", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram, github as gh } from "vite-hub/channels/adapters"
      export default defineAgent({
        channels: {
          bot: telegram({ mode: "webhook", "userName": "support" }),
          repo: gh(),
        },
      })
    `)).toEqual([
      { kind: "telegram", keys: ["mode", "userName"] },
      { kind: "github", keys: [] },
    ])
  })

  it("finds namespace calls and ignores plain options under built-in names", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import * as channels from "@vite-hub/agent/channels"
      export default defineAgent({
        channels: {
          discord: channels.discord({ adapter: true }),
          github: options,
          http: {},
        },
      })
    `)).toEqual([
      { kind: "discord", keys: ["adapter"] },
    ])
  })

  it("finds bracketed namespace factory calls", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import * as channels from "vite-hub/channels/adapters"
      export default defineAgent({ channels: { telegram: channels["telegram"]() } })
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each(["tele\\u0067ram", "tele\\x67ram", "tele\\u{67}ram"])("decodes escaped namespace factory members: %s", (member) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import * as channels from "vite-hub/channels/adapters"
      defineAgent({ channels: { support: channels["${member}"]() } })
      defineAgent({ channels: { support: channels["${member}"] } })
      defineAgent({ channels: { support: channels?.["${member}"]<Runtime>() } })
    `)).toEqual(Array.from({ length: 3 }, () => ({ kind: "telegram", keys: [] })))
  })

  it("recognizes only single parenthesized bare factory references", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      import * as factories from "vite-hub/channels/adapters"
      defineAgent({ channels: { support: (telegram), other: ((factories["telegram"])), typed: (telegram<Runtime>) } })
      defineAgent({ channels: { support: (telegram, custom), other: (telegram || custom) } })
      function build(telegram) { return defineAgent({ channels: { support: (telegram) } }) }
    `)).toEqual(Array.from({ length: 3 }, () => ({ kind: "telegram", keys: [] })))
  })

  it.each([
    "const support = telegram",
    "const support = channels.telegram",
    'const support = channels["telegram"]',
    "const first = telegram; const support = first",
    "const first = telegram, support = first",
    "const support = ((telegram<Runtime>))",
    "const support = telegram satisfies ChannelFactory",
    "const { telegram: support } = channels",
    "const { telegram = fallback } = channels; const support = telegram",
    "const { telegram: support = fallback } = channels",
    "const { telegram: first } = channels; const support = first",
    'const { ["telegram"]: support } = channels',
    "const { telegram: support }: typeof channels = (channels)",
    "const first = 1, { telegram: support } = channels",
    "const { telegram: first } = channels, support = first",
  ])("finds bare Channel factory aliases: %s", declaration => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      import * as channels from "vite-hub/channels/adapters"
      ${declaration}
      export default defineAgent({ channels: { support } })
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each([
    "const support = telegram",
    "const first = telegram; const support = first",
    "const support = channels.telegram",
    "const { telegram: support } = channels",
  ])("finds calls through Channel factory aliases: %s", declaration => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      import * as channels from "vite-hub/channels/adapters"
      ${declaration}
      export default defineAgent({ channels: { telegram: support() } })
      support({ botToken: token })
    `)).toEqual([{ kind: "telegram", keys: [] }, { kind: "telegram", keys: ["botToken"] }])
  })

  it.each(["", " = fallback"])("preserves factory kinds in shorthand and renamed namespace bindings: %s", initializer => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import * as channels from "@vite-hub/agent/channels"
      const { telegram${initializer}, github: repo } = channels
      export default defineAgent({ channels: { support: telegram, repo } })
    `)).toEqual([{ kind: "telegram", keys: [] }, { kind: "github", keys: [] }])
  })

  it("ignores shadowed aliases and aliases of non-factory expressions", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      const support = telegram
      const selected = telegram || custom
      const wrapped = () => telegram
      function build(support) { return defineAgent({ channels: { support } }) }
      { const support = custom; defineAgent({ channels: { support } }) }
      function called(support) { return defineAgent({ channels: { support: support() } }) }
      { const support = custom; defineAgent({ channels: { support: support() } }) }
      defineAgent({ channels: { selected, wrapped } })
    `)).toEqual([])
  })

  it("respects shadows and requires a namespace initializer for destructured aliases", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import * as channels from "vite-hub/channels/adapters"
      const { telegram: support } = channels
      const { telegram: selected } = channels || custom
      const { telegram: unrelated } = custom
      function build(support) { return defineAgent({ channels: { support } }) }
      { const support = custom; defineAgent({ channels: { support } }) }
      function local(channels) {
        const { telegram: nested } = channels
        return defineAgent({ channels: { nested } })
      }
      defineAgent({ channels: { selected, unrelated } })
    `)).toEqual([])
  })

  it("distinguishes JavaScript comparisons from TypeScript generic calls", () => {
    const source = `
      import { telegram } from "vite-hub/channels/adapters"
      telegram < Runtime > ({ botToken: token })
    `
    expect(discoverBuiltInChannelUses(source, kinds, { typescript: false })).toEqual([])
    expect(uses(source)).toEqual([{ kind: "telegram", keys: ["botToken"] }])
  })

  it("finds generic bare factory references by their imported kind", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as bot } from "vite-hub/channels/adapters"
      import * as channels from "vite-hub/channels/adapters"
      export default defineAgent({ channels: {
        support: bot<Runtime>,
        discord: channels.telegram<Map<string, (value: string) => void>>,
        repo: channels["github"]<Runtime>,
        explicit: bot<Runtime>({ botToken: token }),
      } })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "github", keys: [] },
      { kind: "telegram", keys: ["botToken"] },
    ])
  })

  it.each(["override", "public override"])("ignores %s method declarations but preserves calls in their bodies", (modifier) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      class Base { telegram() {} }
      class Derived extends Base {
        ${modifier} telegram() { telegram({ botToken: token }) }
      }
    `)).toEqual([{ kind: "telegram", keys: ["botToken"] }])
  })

  it.each(["@memo()", "@cache.memo({ enabled: true })", "@memo", "@memo() @trace()", "@memo<Options>()", "@memo<Map<string, () => void>>()"])("ignores decorated method declarations: %s", (decorator) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      class Helper {
        ${decorator} telegram() { telegram({ botToken: token }) }
      }
    `)).toEqual([{ kind: "telegram", keys: ["botToken"] }])
  })

  it("ignores method declarations while keeping calls inside method bodies", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      interface Tools { telegram(): void; telegram<T>(options: T): void }
      interface MoreTools {
        other(): void
        telegram(): void
      }
      type Helpers = { telegram(): void }
      const helpers = {
        telegram() {},
        async telegram() {},
        *telegram() {},
        run() { return telegram({ botToken: token }) },
      }
      class ToolsImpl {
        telegram() {}
        #telegram() {}
        async #telegramAsync() {}
        runPrivate() { this.#telegram() }
        static telegram<T>(): void {}
        run() { telegram() }
      }
      const selected = enabled ? await
        telegram({ adapter }) : fallback
    `)).toEqual([
      { kind: "telegram", keys: ["botToken"] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
    ])
  })

  it.each(["private", "protected", "public", "readonly", "private readonly", "public override readonly"])("treats %s constructor parameter properties as local bindings", (modifier) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      class Runner {
        constructor(${modifier} telegram: () => void) { telegram() }
        run() { telegram() }
      }
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each([
    "enabled ? configuredToken : undefined",
    "enabled ? undefined : configuredToken",
    "enabled ? configuredToken : (void 0)",
    "config?.token",
    "config?.[key]",
    "configuredToken ?? undefined",
    "(enabled ? configuredToken : undefined)",
    "enabled ? configuredToken ?? fallback : undefined",
    "enabled && undefined",
    "void configuredToken",
    "void getToken()",
    "void config?.token",
    "void (configuredToken + suffix)",
    "(void configuredToken)",
    "void +configuredToken",
    "void new Token()",
  ])("requires Env when botToken can be undefined: %s", (token) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ botToken: ${token} })
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("preserves supplied tokens with undefined inside call arguments", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ botToken: getToken(undefined) })
      telegram({ botToken: config?.token ?? configuredToken })
      telegram({ botToken: config?.token ? configuredToken : fallback })
      telegram({ botToken: config?.token || configuredToken })
    `)).toEqual(Array.from({ length: 4 }, () => ({ kind: "telegram", keys: ["botToken"] })))
  })

  it.each(["(undefined) + 'suffix'", "(config?.token) + '-suffix'", "(undefined) * 2", "!(config?.token)", "void configuredToken + 'suffix'"])("preserves defined values around grouped or void operands: %s", (token) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ botToken: ${token} })
    `)).toEqual([{ kind: "telegram", keys: ["botToken"] }])
  })

  it("unwraps asserted bare Channel factories and treats optional accessors as omitted", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      defineAgent({ channels: { support: <AgentChannelFactory>telegram } })
      telegram({ get botToken(): string | undefined { return configuredToken } })
    `)).toEqual([{ kind: "telegram", keys: [] }, { kind: "telegram", keys: [] }])
  })

  it("recognizes static computed option keys", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ ["botToken"]: token })
      telegram({ get ["botToken"]() { return undefined } })
    `)).toEqual([{ kind: "telegram", keys: ["botToken"] }, { kind: "telegram", keys: [] }])
  })


  it("treats method and constructor parameters as shadowing imports", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      const helpers = {
        run(telegram: () => void): { result: string } { return telegram() },
      }
      class Runner {
        constructor(telegram: () => void) { telegram() }
        run() { return telegram() }
      }
      telegram({ botToken: token })
    `)).toEqual([{ kind: "telegram", keys: [] }, { kind: "telegram", keys: ["botToken"] }])
  })

  it("keeps method parameter shadows through arrow-function return types", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      const helpers = {
        run(telegram: () => void): () => { ready: boolean } { telegram() },
        nested(telegram: () => void): () => () => { ready: boolean } { telegram() },
      }
      class Runner {
        run(telegram: () => void): () => { ready: boolean } { telegram() }
      }
      telegram({ botToken: token })
    `)).toEqual([{ kind: "telegram", keys: ["botToken"] }])
  })

  it("ignores methods after nested class heritage expressions", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      class Tools extends mixin({ feature: true }) {
        telegram() {}
      }
      const present = "telegram" in { telegram() {} }
      type Conditional<T> = T extends { telegram(): void } ? true : false
    `)).toEqual([])
  })

  it("treats bare arrow parameters as shadowing imports", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      const inspect = telegram => telegram()
      const inspectBlock = telegram => { telegram() }
      telegram({ botToken: token })
    `)).toEqual([{ kind: "telegram", keys: ["botToken"] }])
  })

  it("requires imported, unshadowed Agent factories for bare factory references", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      const defineAgent = (options) => options
      export default defineAgent({ channels: { support: telegram } })
    `)).toEqual([])
    expect(uses(`
      import { defineAgent as agent } from "vite-hub/agent"
      import * as agents from "@vite-hub/agent"
      import { discord, telegram } from "vite-hub/channels/adapters"
      function local(agent) { agent({ channels: { support: telegram } }) }
      const callback = (agent) => agent({ channels: { support: telegram } })
      function shadowed() {
        const agents = custom
        agents.defineAgent({ channels: { support: telegram } })
      }
      agent({ channels: { support: telegram } })
      agents.defineAgent({ channels: { support: discord } })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "discord", keys: [] },
    ])
  })

  it("keeps calls followed by standalone blocks while ignoring multiline methods", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      function run() { telegram()
        {} }
      const callback = () => { telegram()
        {} }
      const helpers = { telegram()
        {} }
      class Tools { telegram()
        {} }
      if (config.class) { telegram()
        {} }
      export default { telegram()
        {} }
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
    ])
  })

  it.each([
    "telegram?.({ botToken: token })",
    "telegram?.<Runtime>({ botToken: token })",
    "channels.telegram?.({ botToken: token })",
    "channels?.telegram({ botToken: token })",
    "channels?.telegram?.({ botToken: token })",
    "channels?.[\"telegram\"]({ botToken: token })",
    "channels?.[\"telegram\"]?.({ botToken: token })",
    "channels?.[\"telegram\"]<Runtime>({ botToken: token })",
    "channels?.[\"telegram\"]?.<Runtime>({ botToken: token })",
  ])("reads options from optional factory calls: %s", (factory) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      import * as channels from "vite-hub/channels/adapters"
      export default defineAgent({ channels: { telegram: ${factory} } })
    `)).toEqual([{ kind: "telegram", keys: ["botToken"] }])
  })

  it("reads parenthesized static options without treating comma expressions as literals", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(({}))
      telegram((({ botToken: token })))
      telegram((undefined))
      telegram(({}, options))
      telegram(({} || options))
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: ["botToken"] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: undefined },
      { kind: "telegram", keys: undefined },
    ])
  })

  it.each([
    "({} as TelegramChannelOptions)",
    "({} satisfies TelegramChannelOptions)",
    "(({} as Record<string, { value?: string }>))",
    "(({}) satisfies TelegramChannelOptions)",
  ])("preserves required Telegram Env for grouped asserted options: %s", async (options) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(${options})
    `)).toEqual([{ kind: "telegram", keys: [] }])
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import { telegram } from "vite-hub/channels/adapters"
        export default defineAgent({ channels: { telegram: telegram(${options}) } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken?.required).toBe(true)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("preserves explicit credentials in grouped asserted options", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(({ botToken: token } as TelegramChannelOptions))
      telegram((({ botToken: token }) satisfies TelegramChannelOptions))
    `)).toEqual([
      { kind: "telegram", keys: ["botToken"] },
      { kind: "telegram", keys: ["botToken"] },
    ])
  })

  it.each([
    "({} as TelegramChannelOptions, options)",
    "({} as TelegramChannelOptions || options)",
    "({} satisfies TelegramChannelOptions && options)",
  ])("keeps grouped asserted runtime expressions unknown: %s", (options) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(${options})
    `)).toEqual([{ kind: "telegram", keys: undefined }])
  })

  it("marks spread, computed, and variable options as unknown", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ ...shared })
      telegram({ [key]: value })
      telegram(options)
    `)).toEqual([
      { kind: "telegram", keys: undefined },
      { kind: "telegram", keys: undefined },
      { kind: "telegram", keys: undefined },
    ])
  })

  it("finds calls with type arguments", () => {
    expect(uses(`
      import * as channels from "vite-hub/channels/adapters"
      import { telegram } from "vite-hub/channels/adapters"
      telegram<Runtime>({ botToken: token })
      channels.discord<Map<string, (value: string) => void>>()
    `)).toEqual([
      { kind: "telegram", keys: ["botToken"] },
      { kind: "discord", keys: [] },
    ])
  })

  it("reads bare factory references only in the top-level defineAgent() channels option", () => {
    expect(uses(`
      import { defineAgent as agent } from "vite-hub/agent"
      import { discord, telegram } from "vite-hub/channels/adapters"
      type Settings = { channels: { support: telegram } }
      const defaults = { channels: { support: telegram } }
      export const first = agent<Runtime>({ provider: { channels: { support: telegram } }, channels: { support: telegram } })
      export default agent({ "channels": { telegram, discord } })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "discord", keys: [] },
    ])
  })

  it("classifies bare factories by their kind", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { discord, telegram } from "vite-hub/channels/adapters"
      const channels = { support: telegram, discord: telegram, telegram: { botToken: token } }
      export default defineAgent({ channels })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
    ])
  })

  it("ignores complete definitions and shadowed factory names", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram, discord } from "vite-hub/channels/adapters"
      function run(telegram) { return telegram() }
      const wrap = (discord, other) => discord({})
      export default defineAgent({ channels: { telegram: { kind: "custom" } } })
    `)).toEqual([])
  })

  it("distinguishes destructured parameter keys, bindings, types, and defaults", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      function build({ telegram: configured }: { telegram?: string }) { return telegram() }
      const buildArrow = ({ telegram: configured }: { telegram?: string }) => telegram()
      function typed(configured: telegram) { return telegram() }
      function defaulted(configured = telegram) { return telegram() }
      function shadowed({ factory: telegram }) { return telegram() }
      const shadowedArrow = ({ telegram }) => telegram()
    `)).toEqual(Array.from({ length: 4 }, () => ({ kind: "telegram", keys: [] })))
  })

  it("treats asserted undefined options as omitted", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ botToken: undefined as string | undefined })
      telegram({ botToken: undefined satisfies string | undefined })
      telegram({ botToken: (undefined) })
      telegram({ botToken: undefined! })
      telegram(undefined as TelegramOptions | undefined)
      telegram({ botToken: token as string | undefined })
      telegram({ botToken: undefined as string | undefined ?? token })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: ["botToken"] },
      { kind: "telegram", keys: ["botToken"] },
    ])
  })

  it("treats void zero options as omitted without accepting operations on them", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ botToken: void 0, adapter: (void 0) })
      telegram({ botToken: ((void 0)) })
      telegram(void 0)
      telegram((void 0))
      telegram(void(0))
      telegram({ botToken: void((0)) })
      telegram({ botToken: void 0 ?? token })
      telegram({ botToken: (void 0, token) })
    `)).toEqual([
      ...Array.from({ length: 6 }, () => ({ kind: "telegram", keys: [] })),
      { kind: "telegram", keys: ["botToken"] },
      { kind: "telegram", keys: ["botToken"] },
    ])
  })

  it.each(["as TelegramChannelOptions", "satisfies TelegramChannelOptions", "as Options<Runtime>"])("rejects runtime expressions after grouped asserted Channel options with %s", (assertion) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(({} ${assertion}) || dynamicOptions)
      telegram(({} ${assertion}) && dynamicOptions)
      telegram(({} ${assertion}) ?? dynamicOptions)
    `)).toEqual(Array.from({ length: 3 }, () => ({ kind: "telegram", keys: undefined })))
  })

  it.each(["settings", "(settings)", "settings as AgentOptions", "({ channels: { support: tg } })"])("scans locally resolved Agent settings: %s", (settings) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const settings = { channels: { support: tg }, driver: customDriver }
      defineAgent(${settings})
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each([
    'const unused = {}, channels = { support: tg }; defineAgent({ channels })',
    'const unused = call(1, 2), channels = { support: tg }, settings = { channels }; defineAgent(settings)',
    'const unused = [1, 2], channels = ({ support: tg }); defineAgent({ channels })',
    'const channels: Record<string, () => unknown> = { support: tg }; defineAgent({ channels })',
    'const channels: { telegram: () => unknown } = { support: tg }; defineAgent({ channels })',
    'const channels:\nRecord<string, () => unknown> = { support: tg }; defineAgent({ channels })',
  ])("resolves later const declarators: %s", (source) => {
    expect(uses(`import { defineAgent } from "vite-hub/agent"; import { telegram as tg } from "vite-hub/channels/adapters"; ${source}`)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each([
    'const settings, actual = { channels: { support: tg } };',
    'declare const settings: AgentOptions, actual = { channels: { support: tg } };',
    'declare const settings: Record<string, unknown>, actual = { channels: { support: tg } };',
    'declare const settings: { channels: unknown }; const actual = { channels: { support: tg } };',
    'declare const settings: AgentOptions\nconst actual = { channels: { support: tg } };',
  ])("does not borrow another declarator's initializer: %s", (declarations) => {
    expect(uses(`import { defineAgent } from "vite-hub/agent"; import { telegram as tg } from "vite-hub/channels/adapters"; ${declarations} defineAgent(settings)`)).toEqual([])
    expect(uses(`import { defineAgent } from "vite-hub/agent"; import { telegram as tg } from "vite-hub/channels/adapters"; ${declarations} defineAgent(actual)`)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("unwraps TypeScript angle assertions on Channel options", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(<TelegramOptions>{})
      telegram((<TelegramOptions>{}))
      telegram(<Options<Runtime>><TelegramOptions>{ botToken: token })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: ["botToken"] },
    ])
  })

  it("keeps calls in labeled and case statement blocks", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      label: { telegram()
        {} }
      switch (value) { case "ready": { telegram()
        {} } }
      try {} catch { telegram()
        {} }
      class Tools { static { telegram()
        {} } }
      const helpers = { telegram() {} }
      const present = "telegram" in { telegram() {} }
      type Conditional<T> = T extends { telegram(): void } ? true : { telegram(): void }
      const typed: { telegram(): void } = helpers
      function getHelpers(): { telegram(): void } { return helpers }
    `)).toEqual(Array.from({ length: 4 }, () => ({ kind: "telegram", keys: [] })))
  })

  it("unwraps single parenthesized Channels maps", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const channels: AgentChannelInputs | undefined = { support: tg }
      defineAgent({ channels: channels! })
      defineAgent({ channels: (({ support: tg })) })
      defineAgent({ channels: ({ support: tg }, custom) })
    `)).toEqual([{ kind: "telegram", keys: [] }, { kind: "telegram", keys: [] }])
  })

  it("resolves parenthesized local Channel maps without accepting comma expressions", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const channels = { support: tg }
      defineAgent({ channels: (channels) })
      defineAgent({ channels: ((channels)) })
      defineAgent({ channels: (channels, custom) })
    `)).toEqual([{ kind: "telegram", keys: [] }, { kind: "telegram", keys: [] }])
  })

  it("resolves single parenthesized module-level map initializers", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const first = ({ support: tg })
      const second = (({ support: tg } satisfies AgentChannels))
      const third = ({ support: tg }) as
        AgentChannels
      const comma = ({ support: tg }, custom)
      const operation = ({ support: tg } || custom)
      defineAgent({ channels: first })
      defineAgent({ channels: second })
      defineAgent({ channels: third })
      defineAgent({ channels: comma })
      defineAgent({ channels: operation })
    `)).toEqual(Array.from({ length: 3 }, () => ({ kind: "telegram", keys: [] })))
  })

  it.each([
    `({ support: tg }) && custom`,
    `(({ support: tg })) || custom`,
    `({ support: tg }) ? custom : other`,
    `({ support: tg })["custom"]`,
    `({ support: tg }) as AgentChannels && custom`,
    `({ support: tg }) as\nAgentChannels && custom`,
    `{ support: tg } && custom`,
    `({ support: tg })\n&& custom`,
  ])("rejects operations after module-level map initializers: %s", (expression) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const channels = ${expression}
      defineAgent({ channels })
    `)).toEqual([])
  })

  it("follows typed maps and explicit properties after spreads", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      import { telegram } from "vite-hub/channels/adapters"
      const base = {}
      const baseChannels = {}
      const channels: AgentChannels = { ...baseChannels, support: tg }
      function format(telegram) { return telegram() }
      export default defineAgent({ ...base, channels })
      export const second = defineAgent({ channels: { ...baseChannels, support: tg } })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
    ])
  })

  it("ignores complete Channel definitions with explicit kinds after spreads", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      const custom = { ...base, kind: "custom" }
      export default defineAgent({ channels: {
        telegram: { ...base, kind: "custom" },
        discord: { kind: "custom", ...base },
        github: custom,
      } })
    `)).toEqual([])
  })

  it("respects local declarations without hiding imported factories outside their scope", () => {
    expect(uses(`
      import { telegram, discord, github } from "vite-hub/channels/adapters"
      if (enabled) { const telegram = () => ({}); telegram() }
      function format() { const telegram = () => ({}); return telegram() }
      function mutable() { let discord = () => ({}); return discord() }
      function hoisted() { github(); if (enabled) { var github = () => ({}) } }
      const wrap = () => { const telegram = () => ({}); return telegram() }
      function multiple() { const first = value, telegram = () => ({}); telegram() }
      function destructured() { const { factory: telegram } = local; telegram() }
      for (const telegram of factories) { telegram() }
      const helpers = { format() { var telegram = local; return telegram() } }
      telegram({ botToken: token })
      discord()
      github()
    `)).toEqual([
      { kind: "telegram", keys: ["botToken"] },
      { kind: "discord", keys: [] },
      { kind: "github", keys: [] },
    ])
  })

  it("limits unbraced loop bindings to the loop body", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      for (const telegram of factories) telegram()
      for (let telegram of factories) telegram();
      for (let telegram = local; ready; next()) telegram();
      for await (const telegram of factories) telegram()
      for (const telegram of factories) telegram(), telegram();
      for (const telegram of factories) if (enabled) telegram(); else telegram();
      for (const telegram of factories) while (enabled) telegram();
      for (const telegram of factories) do telegram(); while (enabled);
      for (const telegram of factories) label: { telegram() }
      for (const telegram of factories) try { telegram() } catch { telegram() }
      defineAgent({ channels: { support: telegram() } })
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("respects shadowed namespace and bare factory references", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      import * as channels from "vite-hub/channels/adapters"
      function local() {
        const telegram = custom
        const channels = customFactories
        channels.discord()
        return defineAgent({ channels: { bot: telegram } })
      }
      channels.discord()
      export default defineAgent({ channels: { bot: telegram } })
    `)).toEqual([
      { kind: "discord", keys: [] },
      { kind: "telegram", keys: [] },
    ])
  })

  it("treats options set to undefined as omitted", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram({ botToken: undefined, adapter: undefined, mode: "webhook" })
    `)).toEqual([{ kind: "telegram", keys: ["mode"] }])
  })

  it("treats undefined Channel options as empty options", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      telegram(undefined)
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("recognizes async option methods and asserted local maps", () => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram } from "vite-hub/channels/adapters"
      const channels = { support: telegram }
      export const first = defineAgent({ channels: channels satisfies AgentChannelInputs })
      export const second = defineAgent({ channels: channels as AgentChannelInputs })
      telegram({ async botToken() { return token }, get webhookSecret() { return secret } })
    `)).toEqual([
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: [] },
      { kind: "telegram", keys: ["botToken", "webhookSecret"] },
    ])
  })

  it.each([
    "<AgentChannelInputs>channels",
    "(<AgentChannelInputs>channels)",
    "<AgentChannelInputs>{ support: tg }",
    "(<AgentChannelInputs>{ support: tg })",
    "(channels as AgentChannelInputs)",
    "(channels satisfies AgentChannelInputs)",
    "((channels as Record<string, () => unknown>))",
    "(channels! as AgentChannelInputs)",
    "((channels) satisfies AgentChannelInputs)",
  ])("resolves assertions inside parenthesized Channel maps: %s", (expression) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const channels = { support: tg }
      export default defineAgent({ channels: ${expression} })
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each(["<AgentChannelInputs>{ support: tg }", "(<AgentChannelInputs>{ support: tg })", "<Record<string, () => unknown>>{ support: tg }"])("resolves angle-asserted module Channel maps: %s", (initializer) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const channels = ${initializer};
      export default defineAgent({ channels })
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each([
    "(channels as AgentChannelInputs, other)",
    "(channels as AgentChannelInputs || other)",
    "(channels as AgentChannelInputs && other)",
    "(channels as AgentChannelInputs ? other : channels)",
  ])("ignores asserted map expressions with a different runtime value: %s", (expression) => {
    expect(uses(`
      import { defineAgent } from "vite-hub/agent"
      import { telegram as tg } from "vite-hub/channels/adapters"
      const channels = { support: tg }
      export default defineAgent({ channels: ${expression} })
    `)).toEqual([])
  })

  it("distinguishes destructuring keys and defaults from binding names", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      function computed() { const { [telegram]: value } = source; telegram() }
      function defaultValue() { const { value = fallback || telegram() } = source }
      function nested() { const { nested: { telegram } } = source; telegram() }
      function rest() { const { ...telegram } = source; telegram() }
    `)).toEqual([{ kind: "telegram", keys: [] }, { kind: "telegram", keys: [] }])
  })

  it("keeps imported factories visible after module-level computed destructuring", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      const { [telegram]: value } = source;
      telegram()
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("respects function, class, and catch bindings in their lexical scopes", () => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      function local() { function telegram() {}; telegram() }
      if (enabled) { class telegram {}; new telegram() }
      try {} catch (telegram) { telegram() }
      const named = function telegram() { return telegram() }
      const namedClass = class telegram { static run() { return new telegram() } }
      telegram()
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it.each([
    "const format = (telegram) => telegram(); telegram()",
    "const format = (telegram) => telegram()\ntelegram()",
    "const callbacks = [(telegram) => telegram(), telegram()]",
    "const format = wrap((telegram) => telegram()); telegram()",
  ])("ends expression-bodied arrow scopes at the expression boundary: %s", (source) => {
    expect(uses(`
      import { telegram } from "vite-hub/channels/adapters"
      ${source}
    `)).toEqual([{ kind: "telegram", keys: [] }])
  })

  it("ignores local and unrelated factories", () => {
    expect(uses(`
      import { telegram } from "./channels"
      import type { github } from "vite-hub/channels/adapters"
      const slack = () => ({})
      telegram({})
      bot.telegram({})
      // telegram() in a comment
      const label = "telegram()"
    `)).toEqual([])
  })

  it.each(["server/channels/support/index.ts", "server/channels/support.ts", "support.channel.ts", "backend/channels/support.ts"])("declares the Env of Channel adapters in %s", async (handler) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      const directory = handler.includes("/") ? handler.slice(0, handler.lastIndexOf("/")) : ""
      if (directory) await mkdir(join(root, directory), { recursive: true })
      await writeFile(join(root, handler), `
        import { defineChannel } from "vite-hub/channels"
        import { teams, discord, telegram } from "vite-hub/channels/adapters"
        export const others = [discord(), telegram()]
        export default defineChannel({ adapter: teams() })
      `)
      const declared = discoverAgentChannelEnv({ rootDir: root, ...(handler.startsWith("backend/") ? { serverDirs: [join(root, "backend")] } : {}) })
      for (const kind of ["teams", "discord", "telegram"] as const) {
        expect(Object.keys(declared[kind] ?? {}).sort()).toEqual(Object.keys(builtInChannelEnv[kind]).sort())
      }
      expect(declared.telegram?.botToken).toEqual({ names: ["TELEGRAM_BOT_TOKEN"], required: true, secret: true, description: expect.any(String) })
      expect(declared.teams?.appPassword).toEqual({ names: ["TEAMS_APP_PASSWORD"], required: true, secret: true, description: expect.any(String) })
      // The Teams SDK sends to the service URL of each conversation, so TEAMS_API_URL only pins a gateway or emulator.
      expect(declared.teams?.apiUrl).toEqual({ names: ["TEAMS_API_URL"], required: false, secret: false, description: expect.any(String) })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each(["createSlackAdapter()", "() => createSlackAdapter()"])("declares the Slack Env that the adapter %s reads", async (adapter) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server/agents"), { recursive: true })
      await writeFile(join(root, "server/agents/support.ts"), `
        import { createSlackAdapter } from "@chat-adapter/slack"
        import { defineAgent } from "vite-hub/agent"
        import { slack } from "vite-hub/channels/adapters"
        export default defineAgent({ channels: { slack: slack({ adapter: ${adapter} }) } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).slack).toEqual({
        botToken: { names: ["SLACK_BOT_TOKEN"], required: false, secret: true, canonical: false, description: expect.any(String) },
        signingSecret: { names: ["SLACK_SIGNING_SECRET"], required: false, secret: true, canonical: false, description: expect.any(String) },
      })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([
    { options: "{ userName: 'support' }", required: true },
    { options: "{ botToken: 'explicit-token' }", required: false },
    { options: "{ botToken: undefined }", required: true },
  ])("declares Telegram adapter credentials for $options", async ({ options, required }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "channels"), { recursive: true })
      await writeFile(join(root, "server", "channels", "support.ts"), `
        import { defineChannel } from "vite-hub/channels"
        import { telegram } from "vite-hub/channels/adapters"
        export default defineChannel({ adapter: telegram(${options}) })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken?.required).toBe(required)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("declares Channel Env for discovered Agents", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), [
        `import { defineAgent } from "vite-hub/agent"`,
        `import { telegram } from "vite-hub/channels/adapters"`,
        `export default defineAgent({ channels: { telegram: telegram(({})) } })`,
      ].join("\n"))
      await writeFile(join(root, "server", "agents", "calories.ts"), [
        `import { defineAgent } from "vite-hub/agent"`,
        `import { telegram } from "vite-hub/channels/adapters"`,
        `interface Helpers { telegram(): void }`,
        `const helpers = { telegram() {} }`,
        `class Tools { telegram() {} }`,
        `export default defineAgent({ channels: { telegram: telegram({ botToken: () => "token" }) } })`,
      ].join("\n"))
      await writeFile(join(root, "server", "agents", "unrelated.ts"), [
        `const defineAgent = (options) => options`,
        `export default defineAgent({ channels: { discord: {}, telegram: {} } })`,
      ].join("\n"))

      expect(discoverAgentChannelEnv({ rootDir: root })).toEqual({
        telegram: {
          apiBaseUrl: { names: ["TELEGRAM_API_BASE_URL"], required: false, secret: false, description: expect.any(String) },
          botToken: { names: ["TELEGRAM_BOT_TOKEN"], required: true, secret: true, description: expect.any(String) },
          webhookSecret: { names: ["TELEGRAM_WEBHOOK_SECRET_TOKEN"], required: false, secret: true, description: expect.any(String) },
        },
      })

      await rm(join(root, "server", "agents", "support.ts"))
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken?.required).toBe(false)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each(["(telegram)", "((telegram))", "telegram<Runtime>", "channels?.[\"telegram\"]()", "channels?.[\"telegram\"]", "support", "destructured", "support()", "destructured()", "defaulted"])("requires Telegram Env for %s", async (factory) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import { telegram } from "vite-hub/channels/adapters"
        import * as channels from "vite-hub/channels/adapters"
        const support = telegram
        const { telegram: destructured } = channels
        const { telegram: defaulted = fallback } = channels
        export default defineAgent({ channels: { support: ${factory} } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken).toEqual({
        names: ["TELEGRAM_BOT_TOKEN"], required: true, secret: true, description: expect.any(String),
      })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("requires Telegram Env for shorthand namespace destructuring with a default", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import * as channels from "vite-hub/channels/adapters"
        const { telegram = fallback } = channels
        export default defineAgent({ channels: { telegram } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken).toEqual({
        names: ["TELEGRAM_BOT_TOKEN"], required: true, secret: true, description: expect.any(String),
      })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})

describe("Telegram adapter Env requirements", () => {
  it.each(["vite-hub/channels/adapters", "vite-hub/agent/channels"])("discovers the required token in source that imports %s", async (importPath) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import { telegram } from "${importPath}"
        export default defineAgent({ channels: { telegram: telegram({ mode: "webhook" }) } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken?.required).toBe(true)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([
    ['async ["botToken"]() { return token }', false],
    ['async *["botToken"]() { yield token }', false],
    ['get ["botToken"]() { return undefined }', true],
    ['async ["adapter"]() { return customAdapter }', false],
    ['async *["adapter"]() { yield customAdapter }', false],
    ['get ["adapter"]() { return undefined }', true],
  ])("classifies computed option methods: %s", async (property, required) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import { telegram } from "vite-hub/channels/adapters"
        export default defineAgent({ channels: { telegram: telegram({ ${property} }) } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken?.required).toBe(required)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([
    ["adapter() { return customAdapter }", false],
    ["adapter<T>() { return customAdapter }", false],
    ["adapter<T, U>() { return customAdapter }", false],
    ["async adapter<T>() { return customAdapter }", false],
    ["*adapter<T>() { yield customAdapter }", false],
    ["async *adapter<T>() { yield customAdapter }", false],
    ["async adapter() { return customAdapter }", false],
    ["*adapter() { yield customAdapter }", false],
    ["get adapter() { return undefined }", true],
  ])("classifies adapter methods: %s", async (property, required) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import { telegram } from "vite-hub/channels/adapters"
        export default defineAgent({ channels: { telegram: telegram({ ${property} }) } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken?.required).toBe(required)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([
    ["enabled ? customAdapter : undefined", true],
    ["customAdapter", true],
    ["enabled && customAdapter", true],
    ["createAdapter()", true],
    ["({})", false],
    ["{}", false],
    ["() => customAdapter", false],
    ["async () => customAdapter", false],
    ["function () { return customAdapter }", false],
    ["(enabled ? {} : undefined)", true],
    ["({}) && customAdapter", true],
  ])("declares botToken required=%s for adapter %s", async (adapter, required) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "support.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import { telegram } from "vite-hub/channels/adapters"
        export default defineAgent({ channels: { support: telegram({ adapter: ${adapter} }) } })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).telegram?.botToken?.required).toBe(required)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})

describe("JavaScript Channel Env discovery", () => {
  it.each(["js", "mjs", "cjs"])("does not declare Env for comparisons in %s Agent files", async (extension) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-channel-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", `support.${extension}`), `
        import { defineAgent } from "vite-hub/agent"
        import { telegram } from "vite-hub/channels/adapters"
        const compared = telegram < Runtime > ({ botToken: token })
        export default defineAgent({ channels: {} })
      `)
      expect(discoverAgentChannelEnv({ rootDir: root })).toEqual({})
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})

// Each test imports the Channels module again after resetting mocks.
describe("built-in Channel Env at runtime", { timeout: 30_000 }, () => {
  afterEach(() => {
    vi.doUnmock("#vitehub/env/server")
    vi.doUnmock("@chat-adapter/telegram")
    vi.doUnmock("@chat-adapter/discord")
    vi.resetModules()
  })

  it("reads the canonical VITEHUB_ name before host names without Server Env", async () => {
    const context = { cloudflare: { env: { TELEGRAM_BOT_TOKEN: "vendor-token", VITEHUB_TELEGRAM_BOT_TOKEN: "canonical-token", VITEHUB_GITHUB_TOKEN: "", GH_TOKEN: "gh-token", FORGES_GITHUB_TOKEN: "forges-token" } } }
    // SAFETY: channelEnvValue reads only `cloudflare.env` from the callback context.
    expect(await channelEnvValue("telegram", "botToken", context as never)).toBe("canonical-token")
    // SAFETY: channelEnvValue reads only `cloudflare.env` from the callback context.
    expect(await channelEnvValue("github", "token", context as never)).toBe("forges-token")
  })

  it.each([
    { code: "ERR_MODULE_NOT_FOUND", message: "Cannot find package 'missing-provider' imported from /app/#vitehub/env/server/generated.mjs", missing: false },
    { code: "ERR_PACKAGE_IMPORT_NOT_DEFINED", message: 'Package import specifier "#missing-provider" is not defined in package /app/#vitehub/env/server/package.json', missing: false },
    { code: "ERR_MODULE_NOT_FOUND", message: "Cannot find package '#vitehub/env/server' imported from /app/agent.mjs", missing: true },
    { code: "ERR_PACKAGE_IMPORT_NOT_DEFINED", message: 'Package import specifier "#vitehub/env/server" is not defined in package /app/package.json', missing: true },
    { code: "ERR_LOAD_URL", message: "Failed to load url #vitehub/env/server (resolved id: #vitehub/env/server) in /app/agent.mjs. Does the file exist?", missing: true },
    { code: "ERR_LOAD_URL", message: "Failed to load url missing-provider (resolved id: missing-provider) in /app/#vitehub/env/server/generated.mjs. Does the file exist?", missing: false },
  ])("falls back only for the missing generated Env specifier: $message", ({ code, message, missing }) => {
    // Native imports preserve loader errors. Vitest wraps errors thrown by mock factories.
    const stdout = execFileSync(process.execPath, ["--input-type=module", "--eval", `
      import { registerHooks } from "node:module"
      registerHooks({ resolve(specifier, context, next) {
        if (specifier === "#vitehub/env/server") throw Object.assign(new Error(${JSON.stringify(message)}), { code: ${JSON.stringify(code)} })
        return next(specifier, context)
      } })
      const { channelEnvValue } = await import(${JSON.stringify(new URL("../src/channel-env.ts", import.meta.url).href)})
      try {
        const value = await channelEnvValue("telegram", "botToken", { cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token" } } })
        console.log(JSON.stringify({ value }))
      } catch (error) {
        console.log(JSON.stringify({ code: error.code, message: error.message }))
      }
    `], { encoding: "utf8", timeout: 10_000 })
    expect(JSON.parse(stdout)).toEqual(missing ? { value: "host-token" } : { code, message })
  })

  it("reads Telegram values from Server Env before host names", async () => {
    vi.resetModules()
    const { getActiveCloudflareEnv } = await import("@vite-hub/internal/runtime/cloudflare-env")
    const bindings: unknown[] = []
    const useServerEnv = vi.fn(() => {
      bindings.push(getActiveCloudflareEnv())
      return { telegram: { botToken: { unseal: () => "server-token" }, webhookSecret: "server-secret" } }
    })
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/channels.ts")
    const channel = telegram()
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    const context = { cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token" } } } as never

    if (typeof channel.adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    await expect(channel.adapter(context)).resolves.toEqual({ name: "telegram" })
    expect(createTelegramAdapter).toHaveBeenCalledWith({ botToken: "server-token", secretToken: "server-secret" })
    expect(useServerEnv).toHaveBeenCalledWith()
    expect(bindings.length).toBeGreaterThan(0)
    for (const env of bindings) expect(env).toEqual({ TELEGRAM_BOT_TOKEN: "host-token" })
  })

  it("loads Server Env again on the next read after a failed load", async () => {
    vi.resetModules()
    let failures = 1
    vi.doMock("#vitehub/env/server", () => {
      if (failures > 0) {
        failures--
        throw new Error("transient Server Env import failure")
      }
      return { useServerEnv: () => ({ telegram: { botToken: "server-token" } }) }
    })
    const { channelEnvValue: readChannelEnv } = await import("../src/channel-env.ts")

    // Vitest wraps the error that a mock factory throws.
    await expect(readChannelEnv("telegram", "botToken", {})).rejects.toThrow("error when mocking a module")
    await expect(readChannelEnv("telegram", "botToken", {})).resolves.toBe("server-token")
  })

  it("keeps explicit Telegram options ahead of Server Env", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => ({ telegram: { botToken: "server-token" } }) }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/channels.ts")
    const channel = telegram({ botToken: "option-token", webhookSecret: false })

    if (typeof channel.adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await channel.adapter({} as never)
    expect(createTelegramAdapter).toHaveBeenCalledWith({ allowUnverifiedWebhooks: true, botToken: "option-token" })
  })

  it("reads host names only for fields that Server Env does not declare", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => ({ telegram: { webhookSecret: undefined } }) }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/channels.ts")
    const channel = telegram()

    if (typeof channel.adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await channel.adapter({ cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token", TELEGRAM_WEBHOOK_SECRET_TOKEN: "stale-secret" } } } as never)
    expect(createTelegramAdapter).toHaveBeenCalledWith({ botToken: "host-token" })
  })

  it("keeps Server Env module load errors visible", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => { throw new Error("provider module failed") })
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter: vi.fn() }))
    const { telegram } = await import("../src/channels.ts")
    const channel = telegram()

    if (typeof channel.adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await expect(channel.adapter({ cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token" } } } as never)).rejects.toThrow()
  })

  it("keeps Server Env resolution errors visible", async () => {
    vi.resetModules()
    const missing = new ViteHubError("ENV_REQUIRED_MISSING", "[vitehub] Required Env value is missing.")
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => { throw missing } }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter: vi.fn() }))
    const { telegram } = await import("../src/channels.ts")
    const channel = telegram()

    if (typeof channel.adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await expect(channel.adapter({ cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token" } } } as never)).rejects.toBe(missing)
  })

  it("loads provider-backed Channel Env asynchronously", async () => {
    vi.resetModules()
    const group = Object.defineProperty({}, "botToken", {
      enumerable: true,
      get: () => { throw new ViteHubError("ENV_ASYNC_REQUIRED", "[vitehub] Server Env requires asynchronous loading.") },
    })
    const loadServerEnv = vi.fn(async () => ({ telegram: { botToken: "provider-token" } }))
    vi.doMock("#vitehub/env/server", () => ({ loadServerEnv, useServerEnv: () => ({ telegram: group }) }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/channels.ts")
    const channel = telegram({ webhookSecret: false })

    if (typeof channel.adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await channel.adapter({} as never)
    expect(createTelegramAdapter).toHaveBeenCalledWith({ allowUnverifiedWebhooks: true, botToken: "provider-token" })
    expect(loadServerEnv).toHaveBeenCalledOnce()
  })

  it.each(["channel", "send"])("skips unavailable Server Env for explicit Discord %s credentials", async (mode) => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => { throw new Error("unused provider module failed") })
    const createDiscordAdapter = vi.fn(() => ({ name: "discord", postMessage: async () => ({ id: "sent" }) }))
    vi.doMock("@chat-adapter/discord", () => ({ createDiscordAdapter }))
    const { discord } = await import("../src/channels.ts")
    const adapter = { applicationId: "app-id", botToken: "bot-token", publicKey: "public-key" }
    if (mode === "send") {
      await expect(discord({ adapter }).send("Hello", { recipient: "discord:channel" })).resolves.toEqual({ id: "sent" })
    } else {
      const channel = discord({ adapter })
      if (typeof channel.adapter !== "function") throw new Error("Expected Discord adapter resolver.")
      // SAFETY: The resolver only reads the host bindings from this context.
      await channel.adapter({} as never)
    }
    expect(createDiscordAdapter).toHaveBeenCalledWith(adapter)
  })

  it.each(["channel", "send"])("reads only omitted Discord %s credentials", async (mode) => {
    vi.resetModules()
    const group = {
      get applicationId() { throw new Error("unused application ID provider failed") },
      botToken: "env-token",
      get publicKey() { throw new Error("unused public key provider failed") },
    }
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => ({ discord: group }) }))
    const createDiscordAdapter = vi.fn(() => ({ name: "discord", postMessage: async () => ({ id: "sent" }) }))
    vi.doMock("@chat-adapter/discord", () => ({ createDiscordAdapter }))
    const { discord } = await import("../src/channels.ts")
    const adapter = { applicationId: "app-id", publicKey: "public-key" }
    if (mode === "send") {
      await expect(discord({ adapter }).send("Hello", { recipient: "discord:channel" })).resolves.toEqual({ id: "sent" })
    } else {
      const channel = discord({ adapter })
      if (typeof channel.adapter !== "function") throw new Error("Expected Discord adapter resolver.")
      // SAFETY: The resolver only reads the host bindings from this context.
      await channel.adapter({} as never)
    }
    expect(createDiscordAdapter).toHaveBeenCalledWith({ ...adapter, botToken: "env-token" })
  })

  it("skips unavailable Server Env for explicit Telegram send credentials", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => { throw new Error("unused provider module failed") })
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram", postMessage: async () => ({ id: "sent" }) }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/channels.ts")
    const adapter = { apiBaseUrl: "https://api.telegram.org", botToken: "bot-token" }
    await expect(telegram(adapter).send("Hello", { recipient: "telegram:chat" })).resolves.toEqual({ id: "sent" })
    expect(createTelegramAdapter).toHaveBeenCalledWith(adapter)
  })

  it("fills Discord adapter credentials from Server Env", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({
      useServerEnv: () => ({ discord: { applicationId: "app-id", botToken: { unseal: () => "bot-token" }, publicKey: "public-key" } }),
    }))
    const createDiscordAdapter = vi.fn(() => ({ name: "discord" }))
    vi.doMock("@chat-adapter/discord", () => ({ createDiscordAdapter }))
    const { discord } = await import("../src/channels.ts")
    const channel = discord({ adapter: true })

    if (typeof channel.adapter !== "function") throw new Error("Expected Discord adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await expect(channel.adapter({} as never)).resolves.toMatchObject({ name: "discord" })
    expect(createDiscordAdapter).toHaveBeenCalledWith({ applicationId: "app-id", botToken: "bot-token", publicKey: "public-key" })
  })

  it("builds the Teams adapter from Server Env when teams() has no adapter", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({
      useServerEnv: () => ({ teams: { appId: "app-id", appPassword: { unseal: () => "app-password" }, appTenantId: "tenant-id" } }),
    }))
    const createTeamsAdapter = vi.fn(() => ({ name: "teams" }))
    vi.doMock("@chat-adapter/teams", () => ({ createTeamsAdapter }))
    const { teams } = await import("../src/channels.ts")
    const channel = teams({ adapter: { userName: "support" } })

    if (typeof channel.adapter !== "function") throw new Error("Expected Teams adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await expect(channel.adapter({} as never)).resolves.toMatchObject({ name: "teams" })
    expect(createTeamsAdapter).toHaveBeenCalledWith({ appId: "app-id", appPassword: "app-password", appTenantId: "tenant-id", userName: "support" })
  })

  it("resolves a runtime Teams appId before building the adapter", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => ({ teams: {} }) }))
    const createTeamsAdapter = vi.fn(() => ({ name: "teams" }))
    vi.doMock("@chat-adapter/teams", () => ({ createTeamsAdapter }))
    const { teams } = await import("../src/channels.ts")
    const channel = teams({ adapter: { appId: () => "resolved-app-id" } })

    if (typeof channel.adapter !== "function") throw new Error("Expected Teams adapter resolver.")
    await expect(channel.adapter({} as never)).resolves.toMatchObject({ name: "teams" })
    expect(createTeamsAdapter).toHaveBeenCalledWith({ appId: "resolved-app-id" })
  })

  it("reads Teams host bindings without hubEnv()", async () => {
    vi.resetModules()
    const createTeamsAdapter = vi.fn(() => ({ name: "teams" }))
    vi.doMock("@chat-adapter/teams", () => ({ createTeamsAdapter }))
    const { teams } = await import("../src/channels.ts")
    const channel = teams()

    if (typeof channel.adapter !== "function") throw new Error("Expected Teams adapter resolver.")
    // SAFETY: This test fixture intentionally constructs the exact asserted channel contract.
    await channel.adapter({ cloudflare: { env: { TEAMS_APP_ID: "app-id", TEAMS_APP_PASSWORD: "app-password", TEAMS_APP_TENANT_ID: "tenant-id", TEAMS_API_URL: "https://smba.example" } } } as never)
    expect(createTeamsAdapter).toHaveBeenCalledWith({ apiUrl: "https://smba.example", appId: "app-id", appPassword: "app-password", appTenantId: "tenant-id" })
  })
})

describe("Forge Server Env discovery", () => {
  it.each([
    ["forge()", ["github"]],
    ["forge({ forge: 'gitlab' })", ["gitlab"]],
    ["forge({ forge: `gitlab` })", ["gitlab"]],
    ["forge({ forge: `${selected}` })", ["github", "gitlab", "forgejo"]],
    ["forge({ forge: 'gitlab', forge: selected })", ["github", "gitlab", "forgejo"]],
    ["forge({ forge: 'forgejo' })", ["forgejo"]],
    ["forge({ forge: selected })", ["github", "gitlab", "forgejo"]],
    ["forge(options)", ["github", "gitlab", "forgejo"]],
    ["forge({ forge: 'gitlab' + suffix })", ["github", "gitlab", "forgejo"]],
    ["forge({ forge: 'gitlab', ...options })", ["github", "gitlab", "forgejo"]],
    ["forge(({ forge: 'gitlab' }))", ["gitlab"]],
  ])("declares optional Forge fields for %s", async (expression, hosts) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-forge-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "reviewer.ts"), `
        import { defineAgent } from "vite-hub/agent"
        import { forge } from "vite-hub/agent/capabilities"
        export default defineAgent({ capabilities: [${expression}] })
      `)
      const env = discoverAgentChannelEnv({ rootDir: root })
      expect(Object.keys(env)).toEqual(hosts)
      for (const host of hosts) {
        expect(env[host]?.token?.secret).toBe(true)
        expect(Object.values(env[host]!).every(field => !field.required)).toBe(true)
      }
    }
    finally { await rm(root, { recursive: true, force: true }) }
  })

  it.each(["vite-hub/agent/capabilities", "@vite-hub/agent/capabilities"])("reads static strings from aliases and namespaces in %s", (module) => {
    const source = `import { forge as host } from '${module}'; import * as caps from '${module}'; host({ forge: 'gitlab' }); caps.forge({ forge: 'forgejo' })`
    const uses = discoverBuiltInChannelUses(source, ["forge"], { modules: new Set([module]), shorthands: false })
    expect(uses.map(use => use.stringOptions?.get("forge"))).toEqual(["gitlab", "forgejo"])
  })
})

it.each(["gitlab", "forgejo"] as const)("discovers and reads the shared %s Channel Env", async kind => {
  expect(uses(`import { ${kind} } from "vite-hub/channels/adapters"; ${kind}({ token: "explicit" })`)).toEqual([{ kind, keys: ["token"] }])
  expect(builtInChannelEnv[kind]).toEqual({
    baseUrl: { names: [`VITEHUB_${kind.toUpperCase()}_BASE_URL`, `FORGES_${kind.toUpperCase()}_BASE_URL`], description: expect.any(String) },
    token: { names: [`VITEHUB_${kind.toUpperCase()}_TOKEN`, `FORGES_${kind.toUpperCase()}_TOKEN`], secret: true, description: expect.any(String) },
    webhookSecret: { names: [`VITEHUB_${kind.toUpperCase()}_WEBHOOK_SECRET`, `FORGES_${kind.toUpperCase()}_WEBHOOK_SECRET`], secret: true, description: expect.any(String) },
  })
  const context = { capabilities: {}, memo: vi.fn(), runtime: "unknown" as const, waitUntil: vi.fn(),
    cloudflare: { env: { [`FORGES_${kind.toUpperCase()}_TOKEN`]: "host-token", [`FORGES_${kind.toUpperCase()}_BASE_URL`]: "https://host.test" } } }
  expect(await channelEnvValue(kind, "token", context)).toBe("host-token")
  expect(await channelEnvValue(kind, "baseUrl", context)).toBe("https://host.test")
})

describe("Gmail Channel Env", () => {
  it.each([
    ["a Gmail Channel shared from the Agent file", `import { defineAgent } from "vite-hub/agent"\nimport { gmail } from "vite-hub/channels/adapters"\nexport const inbox = gmail({ dryRun: true })\nexport default defineAgent({ channels: { gmail: inbox } })`],
    ["an Agent that extends the labeller preset", `import { defineAgent } from "vite-hub/agent"\nimport { labeller } from /* presets */ "vite-hub/presets/labeller"\nexport default defineAgent({ extends: labeller, options: { labels: {} } })`],
    ["an Agent that extends the scoped labeller preset", `import { defineAgent } from "vite-hub/agent"\nimport { labeller as base } from "@vite-hub/presets/labeller"\nexport default defineAgent({ extends: base })`],
  ])("declares the optional Gmail keys for %s", async (_name, source) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-gmail-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "mail.ts"), source)
      const gmail = discoverAgentChannelEnv({ rootDir: root }).gmail
      expect(Object.keys(gmail ?? {}).sort()).toEqual(["clientId", "clientSecret", "pubsubAudience", "pubsubServiceAccount", "pubsubSubscription", "pubsubTopic", "refreshToken"])
      expect(gmail?.refreshToken).toEqual({ names: ["GMAIL_REFRESH_TOKEN"], required: false, secret: true, description: expect.any(String) })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([
    `import type { LabellerOptions } from "vite-hub/presets/labeller"`,
    `import { type LabellerOptions } from "@vite-hub/presets/labeller"`,
    `const text = 'import { labeller } from "vite-hub/presets/labeller"'`,
  ])("does not declare Gmail keys for %s", async (source) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-gmail-env-"))
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "mail.ts"), `
        import { defineAgent } from "vite-hub/agent"
        ${source}
        export default defineAgent({})
      `)
      expect(discoverAgentChannelEnv({ rootDir: root }).gmail).toBeUndefined()
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("names the same variables as the Gmail Channel runtime", async () => {
    const { gmailEnvNames } = await import("../src/internal/gmail-channel.ts")
    expect(Object.fromEntries(Object.entries(builtInChannelEnv.gmail).map(([field, { names }]) => [field, names.at(-1)]))).toEqual(gmailEnvNames)
  })
})
