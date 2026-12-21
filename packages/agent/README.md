# @vite-hub/agent

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="AI SDK" src="https://img.shields.io/static/v1?label=AI+SDK&amp;message=v7&amp;color=blue">
</p>

`@vite-hub/agent` defines Agents from files such as `server/agents/support/agent.ts`. Each Agent selects one Driver: an AI SDK model, a built-in coding provider, typed TypeSafe Jev questions, application-owned `driver.run` logic, or `driver: "external"` for an Agent that a process outside the app runs.

Keep the three pieces separate:

- **Agent Driver**: the model, coding provider, or application-owned function that runs the Agent.
- **Capabilities**: opt-in abilities such as chat, shell, search, storage, sandbox, and MCP tools.
- **Workspace**: file-system context the agent can inspect, reason from, and optionally update while doing a task.

## Install

```sh
pnpm add vite-hub @vite-hub/agent @vite-hub/env @vite-hub/workspace ai
```

Apps turn Agents on with `vitehub({ agent })`. `@vite-hub/agent/vite` exports `hubAgent()`, the plugin that it adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

`ai` is required for model-backed drivers and AI SDK-powered capabilities such as model-backed `title()` and `transcribe()`. Agents with `driver.run` can bundle without installing `ai`.

`driver.ask` requires the optional peer `advocaat`. ViteHub imports it only when an ask Driver runs. When the application does not install it, the build keeps the import external, so other Agents still build.

Add the AI SDK model provider you pass to `model`.

When Vite bundles Gateways, it keeps all three AI SDK providers by default so an Agent can choose one at runtime. If you know which providers you need, list them in `vitehub({ agent: { models: { providers: ["openai"] } } })`.

- `openai` handles Responses and Chat Completions through the `openai()` preset.
- `anthropic` handles Messages.
- `openai-compatible` handles Chat Completions through other gateways.

Use `[]` to omit all three from Gateways. If an Agent requests an excluded provider, the error tells you which name to add before you rebuild. The list does not affect `vite dev`, direct SDK imports, or the ChatGPT model through Connections.

Provider Drivers use [ai-harnesses](https://github.com/onmax/ai-harnesses) for sessions, turns and events. The Agent package bundles this library and the ACP SDK. ViteHub stores the native session cursor in SQLite and reads existing provider sessions on upgrade. If you set Codex launch arguments in `driver.env`, use `VITEHUB_CODEX_LAUNCH_ARGS`.

Install only the provider packages an Agent uses:

```sh
pnpm add @openai/codex@0.169.0
pnpm add @anthropic-ai/claude-agent-sdk@0.3.326
```

ViteHub resolves those project dependencies directly. Production self-hosted Node builds on macOS and Linux copy only the build host's native payload, including the Linux libc variant, so build on the same host type used for deployment. Without `@openai/codex`, the Codex Driver keeps using `codex` from the host `PATH`. For Claude Code, ViteHub uses the binary from the Agent SDK package or the host's `claude` command. Configure credentials on the host or pass a gateway. Codex also accepts a `driver.credentials` resolver.

CLI discovery loads the application Vite config without registering the development invocation route. Middleware stages behave the same way. Normal `vite dev` keeps the development endpoint. The generated registry also handles the first SSR import cycle through Agent server internals.

The Vite integration requires Vite 8. Configure build inputs, output options, and external dependencies under `build.rolldownOptions`.

## Minimal API

```ts
// server/agents/support/agent.ts
import { defineAgent } from "@vite-hub/agent"
import { workspaceShell } from "@vite-hub/agent/capabilities"
import { webChat } from "vite-hub/agent/channels"
import { file } from "@vite-hub/workspace"

export default defineAgent({
  driver: {
    model: "openai/gpt-5.1-mini",
    instructions: [
      "Answer support questions from the workspace.",
      "Use the support Source for support policies and known answers.",
    ],
  },
  channels: {
    web: webChat(),
  },
  capabilities: [workspaceShell()],
  workspace: {
    sources: {
      support: file({
        path: "support.md",
      }),
    },
  },
});
```

Each `channels` value is a Channel definition, such as `webChat()`, or a factory that returns one. A plain options object under a built-in name, such as `telegram: { ... }`, throws `AGENT_R0425`. `defineAgent()` does not import the built-in Channels, so the server bundle contains only the Channels and chat adapters that the Agent imports.

## Typed questions

`driver.ask` answers typed questions with TypeSafe Jev. Questions are sent in deterministic sequential batches when their combined request would exceed the provider budget; an empty question map skips Jev. For each question, the serialized shared state plus that question and request overhead must fit below 30,000 bytes, otherwise the Invocation fails. The answers are the Invocation output, and `runAgent()` infers the type of `result.output` from the questions:

```ts
// server/agents/labeller.ts
import { defineAgent } from "@vite-hub/agent";
import { ask } from "@vite-hub/gateways";

export default defineAgent({
  driver: {
    ask: {
      label: ask.choice("Which label fits this email?", { invoice: "Bills and receipts.", none: "No label fits." }),
      urgent: ask.if("Does it need action today?"),
    },
  },
});
```

Jev requests go through the AI gateway in `driver.gateway`, or through `typesafe()` from `@vite-hub/gateways`, which reads `TYPESAFE_API_KEY`. The gateway retries 408, 429, and 5xx provider answers and network failures. A rejected key fails with `GATEWAYS_R0008` and status 503, and a provider that still fails after three attempts with `GATEWAYS_R0009` and status 502. A `driver.gateway` without `ask()`, such as `cliproxy()`, fails at definition time with `AGENT_R1013`.

Jev reads Invocation `data` when a caller sets it, else the prompt text, else the latest user message. `ask.choice()`, `ask.switch()`, `ask.score()`, `ask.chance()`, and `ask.if()` return plain question objects. `driver.ask` also accepts a function that returns the questions for each Invocation.

`ask.if()` accepts a finite threshold from `0` to `1`, inclusive. It defaults to `0.5`.

Each question is recorded in the Invocation trace as `agent.tool.start`, then `agent.tool.finish` or `agent.tool.error`, with `tool.id` `ask:<key>`, the answer in `ask.answer`, and `ask.probabilities`, `ask.confidence`, and `ask.model`. Each Jev request adds `agent.usage.recorded` with its token counts. The answers are `result.output` on `agent.invocation.finish`.

Each Jev request is also one call (`model`, `provider`, `usage`) of the Invocation usage record. `event.invocation.usage` and `usage.record` on `agent.invocation.finish` sum the calls and name the model when every call used the same one, so the Console usage and cost table counts ask runs. Add `usage({ pricing })` to the Agent to price them.

See [AI gateways](../../docs/content/docs/gateways/index.md).

## External Agents

`driver: "external"` defines an Agent that a process outside the app runs, such as Codex or Claude Code on a laptop or a CI runner. The Agent keeps its description, Workspace, and Invocation journal. Write its runs with `importAgentSession()` from `@vite-hub/agent/sessions`. It has no runtime: `runAgent()`, `streamAgent()`, and `startAgentInvocation()` fail with `AGENT_EXTERNAL_DRIVER_RUN` before they write a record, and a `runtime` option fails with `AGENT_EXTERNAL_DRIVER_RUNTIME`. Workflow discovery skips it, and Dev Loop Workspace commands (`vitehub agent dev "!cmd"`) still run.

```ts
// server/agents/coding-agent.ts
import { defineAgent } from "@vite-hub/agent";

export default defineAgent({
  description: "Codex or Claude Code, building Nuxt projects from a product spec.",
  workspace: "meetups",
  driver: "external",
});
```

## Direct invocations

`runAgent(agent, input, options?)` runs the Agent in the calling process and returns `[error, result]`. It does not throw for a failed run. `result.text` has the final text, and `result.output` has the typed Agent output: the `driver.output` schema value, the `driver.ask` answers, the `intercept` value, or the value that a `run` Driver returns. `runAgent()` consumes streamed output and `Response` bodies before it returns. `error.code` is `AGENT_RUN_FAILED`, `AGENT_RUN_CANCELLED`, or `AGENT_MODEL_GATEWAY_UNAUTHENTICATED`, and `error.cause` has the original failure.

```ts fragment
const [error, result] = await runAgent(agent, { prompt: "Summarize the policy." }, {
  runtimeContext: getRuntimeContext(event),
})
if (error) throw error
console.log(result.text)
```

`runtimeContext` is the host Runtime Context, such as `getRuntimeContext(event)` from `@vite-hub/runtime`. It is not `input.context`, which holds the Invocation context values. Without `runtimeContext`, ViteHub creates an isolated memo cache and run ID and waits for background work before it returns. When `runtimeContext.waitUntil` is set, the host keeps background work alive.

Inside a running host, `runAgent(agent, input)` gets the same runtime capabilities that the generated Agent routes give Agents, such as Connections, KV, Blob, Database, Console, and Schedules. A Schedule handler does not need to import or pass them. `runAgent(agent, input, { runtimeContext: { capabilities } })` overrides them key by key. The generated route module registers these capabilities when it loads. Nitro imports it on its first request. An Invocation that starts before any request, such as a Schedule on a new Worker, loads it before the Invocation starts. The generated Deno server and Netlify function are that module. In each case the capabilities are ready before a Schedule runs. A script that runs without the host server, such as a test, gets only the capabilities it passes.

`runAgent()` and `streamAgent()` run the Agent inline, whatever its `runtime`. The generated routes and Channels start Workflow runs. Use `startAgentInvocation()` to start a run that you inspect or cancel later.

`streamAgent(agent, input, options?)` returns `[error, events]`, where `events` is an `AsyncIterable<StreamEvent>`. With `output: "ui-message-stream"`, it returns `[error, response]` with an AI SDK UI message stream `Response`. Errors during stream consumption reach the reader. See the [invocation guide](https://vitehub.dev/docs/agents/invocations).

Trusted code can scope extra tools and Agent Capabilities to one Invocation with the options argument: `runAgent(agent, input, { tools, capabilities, schedule })`. `capabilities` join the run after the Agent's own Capabilities and do not change the Agent Definition. They cannot add triggers, Workspace Sources, or chat access, and a repeated Capability id fails setup. `runtimeContext.capabilities` is a different option: it replaces host runtime values, such as Connections or KV. See [scheduled results](https://vitehub.dev/docs/agents/invocations#scheduled-results-and-process-recovery).

## Run on the AI emulator

`VITEHUB_MODELS=emulate` sends the model requests of every model Driver Agent to the AI emulator (`@emulators/ai`), with no AI key. Use it in dev and tests. `VITEHUB_EMULATE_URL` sets the emulator URL; the default is `http://localhost:4014`. The switch and the URL are read from the Cloudflare bindings of the run, else from `process.env`. They read no other Server Env value.

`materializeAgentModel()` in `src/internal/agent-model.ts` is the one place that applies the switch, and every model entry point calls it: the Driver model, `chatgpt()` models, Capability models such as `title()`, and the workspace fallback. Under the switch:

- A model ID or `{ id, apiKey }` keeps its ID and goes to the API of its prefix: `openai/*` to OpenAI Responses, `anthropic/*` to Anthropic Messages, others to Chat Completions. ViteHub does not read `apiKey` or `AI_GATEWAY_API_KEY`.
- A `languageModel(gateway, id, { api })` model keeps its model API, and a `chatgpt()` model uses Responses. ViteHub reads the route from the `aiGatewayLanguageModel` symbol of the model and resolves no gateway credential and no ChatGPT grant.
- Any other model object fails with `AGENT_MODELS_EMULATE_MODEL_UNSUPPORTED`, and an ask Driver fails with `AGENT_MODELS_EMULATE_ASK_UNSUPPORTED`.
- A production build or `NODE_ENV=production` fails with `AGENT_MODELS_EMULATE_IN_PRODUCTION`, and a value other than `emulate` fails with `AGENT_MODELS_INVALID`.
- Inspection metadata and the Invocation configuration record show `gateway: "emulate"` for the model.
- The AI SDK adapter drops hosted provider tools, such as `openai.web_search` from `webSearch({ mode: "model" })`, because the emulator rejects them. It filters the tools of every call, so hosted tools from Capabilities, `runAgent(..., { tools })`, and `prepareCall` never reach the emulator. For each dropped tool it records an `agent.diagnostic.warning` observation with `diagnostic.code: "AGENT_MODELS_EMULATE_PROVIDER_TOOL_DROPPED"`, `tool.id`, and `tool.name`. A tool choice that only a dropped tool can satisfy becomes `"auto"` and records `AGENT_MODELS_EMULATE_TOOL_CHOICE_RELAXED`.
- When the latest user message names a function tool of the call as a whole word, the emulated model forces that tool (`toolChoice: { type: "tool" }`), so the emulator calls it with arguments that it builds from the tool input schema, and answers `Received the result of <tool>.` on the next step. The tool named first wins. It acts only when the call sets no tool choice or `"auto"`, and a matching rule still answers first (`withNamedToolChoice()` in `src/internal/agent-emulation.ts`). It applies to `VITEHUB_MODELS=emulate`, `emulateModels()`, and the dev fallback.
- `vitehub agent emulator [--json]` (`src/internal/agent-emulator-cli.ts`) prints the URL, the rules with their left `times` budget, and the recent calls with the matched rule id, from upstream `/_ai/rules` and `/_ai/calls`. It reads `VITEHUB_EMULATE_URL`, else the `emulator.url` field of the Agent Dev Loop discovery response. No emulator fails with `AGENT_EMULATOR_NOT_RUNNING`. With `VITEHUB_EMULATE_URL` or `--url`, or outside a project, the `vitehub` binary runs it before any project config loads. Otherwise the project loads, so the configured Vite `root` and `agent.cli: false` apply.
- `vitehub agent get` prints the emulator URL. `createAgentStatusReader()` does not call `agent.status()`, so it reads no credentials. It returns `readiness: "ready"` with `emulated: { url }` only for a model Driver with a model ID and for Codex without Capability tools or a Sandbox. A Driver that an Invocation rejects, such as Jev questions or Claude Code, is `unavailable` with that diagnostic `code`, and so is any Agent when `NODE_ENV` is `production`. A Driver that the definition cannot judge, such as `run` or `"external"`, is `unknown`.

Provider Drivers check the switch at the start of `runProvider()` in `src/provider-agent.ts`, before they read `driver.credentials`, `driver.env`, or a gateway:

- A Codex Driver without tools uses the `emulate()` gateway instead of `driver.gateway` and `driver.credentials`. `src/internal/codex-emulation.ts` adds the Codex overrides after the caller launch arguments, so they win: web search and MCP servers off, `--disable` for `multi_agent`, `multi_agent_v2`, `goals`, `apps`, and `plugins` (Codex applies `--disable` over `--enable` in any order), the project untrusted, and a `model_catalog_json` file with one hidden placeholder model. Codex sends a freeform `apply_patch` tool (`"type": "custom"`) for the models of its own catalog, such as `gpt-5.5`, and the emulator rejects it. A model that the catalog does not list gets the generic Codex settings, which send only function tools, and the request keeps the model ID. Codex runs with a new Codex Home in the temporary root of the Invocation, which `driver.launch` gets in `requiredEnvironment`, and the thread is not resumed. The emulator URL comes only from the `VITEHUB_EMULATE_URL` host variable. `inspectAgentProvider()` returns early with the switch on, so the readiness check of an Invocation probes no provider and reads no credential.
- A Codex Driver with tools fails with `AGENT_MODELS_EMULATE_CODEX_TOOLS_UNSUPPORTED`, because Codex sends MCP tools as a `namespace` tool. A Codex Driver with a `sandbox` fails with `AGENT_MODELS_EMULATE_SANDBOX_UNSUPPORTED`. A Claude Code Driver fails with `AGENT_MODELS_EMULATE_CLAUDE_CODE_UNSUPPORTED`, because the emulator rejects the `system` turns of Claude Code.
- The Invocation configuration record shows `gateway: "emulate"` for the Codex model.

`VITEHUB_TEST_REAL_CODEX=1 vp test run test/emulate-codex.test.ts` runs real Codex against the emulator. Install `@openai/codex@0.169.0` in this package or put that `codex` on `PATH` first. See [Run on the AI emulator](https://vitehub.dev/docs/agents/agent-drivers#run-on-the-ai-emulator).

`vitehub({ agent: { models: { emulate: true | seed } } })` starts the emulator in `vite dev`. `src/internal/model-emulation-dev.ts` owns it: the plugin in `src/vite.ts` calls `startAiEmulator()` from `src/internal/ai-emulator.ts`, the same starter as `emulateModels()`, sets `VITEHUB_MODELS=emulate` and `VITEHUB_EMULATE_URL`, and logs the URL once. It also writes both as Wrangler vars when Nitro uses the `miniflare` dev runner, because that runner does not pass `process.env` to the Worker. The plugin wraps `createEnvironment` of each environment, so the emulator starts only when Vite creates a dev server, before the Nitro runner starts, and each server releases its share when it closes its environments, also on a `server.restart()` that reuses an inline plugin. The last server stops it and restores the variables. An app is a Vite root: a restart with a new seed calls `reseed()`, which replaces the rules and the seed of `POST /_ai/reset`, and a dev server of another app with another setting fails with `AGENT_EMULATOR_DEV_APPS_CONFLICT`, because the routing is process-wide. Builds, `vite preview`, config-only loads, and CLI discovery (also `vitehub env`) do not start it, and the plugin loads `@emulators/*` only on that path, so a build has no emulator import. Missing packages fail with `AGENT_EMULATOR_PACKAGES_MISSING`, and a rejected seed with `AGENT_EMULATOR_RULES_INVALID`.

## Emulated models in tests

`emulateModels(seed?)` from `@vite-hub/agent/test/emulate-models` starts the upstream AI emulator on a free loopback port. Model requests get answers from scripted rules, with no AI key. It sets `VITEHUB_EMULATE_URL` and `VITEHUB_MODELS=emulate` until it closes, then restores both values, so every model Driver Agent reaches it with no change to its model, as [Run on the AI emulator](#run-on-the-ai-emulator) describes. Only one scope can run in a test worker at a time.

```ts fragment
await using ai = await emulateModels({
  rules: [{ id: "hello", match: { textContains: "Hello" }, reply: [{ type: "text", text: "Hi." }] }],
})
const [error, result] = await runAgent(agent, { prompt: "Hello" })
const calls = await ai.calls() // calls[0].matched.id === "hello"
```

The seed is the upstream `AiSeedConfig` of `@emulators/ai`, and `strict` defaults to `true`: a request that no rule matches fails with HTTP 400, and the error cause contains the missing rule as YAML. `rules()`, `setRules(rules)`, `calls()`, and `reset()` call the emulator's `/_ai/rules`, `/_ai/calls`, and `/_ai/reset` routes. ViteHub keeps no copy of the calls. `setRules()` keeps the other seed settings. `close()` and `await using` stop the emulator.

`@emulators/core` and `@emulators/ai` are optional peer dependencies, pinned to `0.14.0`. Without them, `emulateModels()` throws `AGENT_EMULATOR_PACKAGES_MISSING`. The separate `@vite-hub/agent/test` entry does not need either package. A rule that the emulator rejects throws `AGENT_EMULATOR_RULES_INVALID`, and a call after `close()` throws `AGENT_EMULATOR_CLOSED`. See [Test an Agent](https://vitehub.dev/docs/agents/testing#run-the-model-driver-without-an-ai-key).

## Structured data and interception

Set `defineAgent({ data })` to a Standard Schema to validate `input.data` before Capabilities, hooks, and the Driver run. Invalid data fails the Invocation. Call sites use the schema input type; hooks and `intercept` receive the schema output type. Model and provider Drivers do not read `data`, so pass model text in `prompt` or `messages`.

Set `defineAgent({ intercept })` to finish an Invocation before the Driver runs. Return `undefined` to continue, or a value to use as the Invocation output. `runAgent()` types `result.output` as the union of the `intercept` return type and the `driver.output` schema output. `agent:finish` hooks receive the intercepted value, and the finish trace event records `agent.intercepted: true`. See [Agent Definitions](https://vitehub.dev/docs/agents/agent-definitions#finish-before-the-driver).

## Custom Capability tools

Custom Capability tools infer their handler input from inline Standard Schema validators. Schema transforms and optional outputs keep their types. A mismatched handler is a type error. Raw JSON Schema needs an explicit handler input type. Use `defineCapability<Config>()({...})` when you set the runtime config type. See the [custom Capability guide](https://vitehub.dev/docs/agents/capabilities/custom).

Tools can declare `title`, a short past-tense label such as `Searched meals`, and `icon`, an Iconify name such as `i-lucide-utensils`. Tool events use `title` when the driver gives none. `inspectAgentTools()` records them as `label` and `icon`, and metadata-only journals keep both. The model does not receive them. Built-in `db`, `kv`, and `blob` tools and Workspace `materialize_sources` declare both.

## Coding provider drivers

To run Codex on a user's ChatGPT plan, set `driver: codexDriver({ gateway: chatgpt() })` with `chatgpt` from `@vite-hub/gateways`. Define a ChatGPT Connection and sign in through `vitehub connections connect chatgpt`. Connections owns refresh. A runtime-owned loopback relay keeps the ChatGPT token in memory and adds it to upstream requests; Codex receives only an Invocation-scoped relay key. This is separate from first-party `codex login` and `auth.json`. See [ChatGPT plan usage](../../docs/content/docs/connections/chatgpt.md) for setup, eligibility, VM transfer and expiry recovery. ChatGPT Invocations use a fresh Codex Home and replay conversation history on follow-up turns; they do not retain native provider sessions or inherit MCP servers, hooks or project configuration. Codex's internal helpers use the host search path; command tools separately retain caller search paths and managed Chromium settings with the relay key cleared. A model-backed Driver uses the same grant without Codex, on every host including Cloudflare Workers: `driver: { model: "gpt-5.5", gateway: chatgpt() }`. It sends `store: false`, streamed `POST /v1/responses` requests and adds the token only to them.

Use `driver: codexDriver()` or `driver: claudeCodeDriver()` for the defaults, including approval-required provider actions. The factory options expose shared model, environment, instruction, permission, output, and capacity options, plus Codex credential and reasoning options. Only these factories import the provider runtime, so an app that does not call one does not bundle it. A string such as `driver: "codex"` or a plain `{ kind: "codex" }` object fails with `AGENT_R0490` or `AGENT_R0492`.

Set `driver.gateway` to route Codex or Claude Code model requests through an [AI gateway](../../docs/content/docs/gateways/index.md) from `@vite-hub/gateways`, such as `cliproxy()`, `litellm()`, `openrouter()`, or `vercel()`. Each preset reads its URL and key from optional Server Env, such as `CLIPROXY_URL` and `CLIPROXY_API_KEY`. ViteHub writes the Codex model provider configuration or the Claude Code `ANTHROPIC_*` variables, and passes the key and headers in the provider environment. Ambient variables such as `CLIPROXY_API_KEY` or `OPENAI_API_KEY` are not forwarded. See [Agent Drivers](../../docs/content/docs/agents/agent-drivers.md#route-model-requests-through-a-gateway).

The Agent reads the Codex `auth.json` from a Server Env secret:

```ts
// vite.config.ts
import { env } from "@vite-hub/env/vite";
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    vitehub({
      agent: true,
      workspace: true,
      env: {
        server: {
          codexAuthJson: env({ secret: true, source: env.source("CODEX_AUTH_JSON") }),
        },
      },
    }),
  ],
});
```

```ts
// server/agents/codex/agent.ts
import { codexDriver, defineAgent } from "@vite-hub/agent";
import { file } from "@vite-hub/workspace";
import { loadServerEnv } from "@vite-hub/env";

export default defineAgent({
  driver: codexDriver({
    credentialProfile: "support",
    credentials: async ({ abortSignal }) => (await loadServerEnv(undefined, { signal: abortSignal })).codexAuthJson,
    instructions: "Review the exact pull request head before changing code.",
    model: "gpt-5.5",
    permissions: "ask",
    reasoningEffort: "high",
    reasoningSummary: "detailed",
  }),
  workspace: {
    mode: "write",
    sources: {
      guide: file("AGENTS.md"),
    },
  },
});
```

`credentials` accepts Codex `auth.json` as a string, a sealed Server Env value, or an invocation-time resolver. ViteHub never puts it in the provider environment. It writes the value to a `0600` file under a `0700` ViteHub-owned Codex Home and forces file-based Codex credential storage. Provisioned credentials require a POSIX host; ViteHub rejects them on Windows because these file modes cannot guarantee owner-only access there. A named `credentialProfile` keeps that writable Home at `.vitehub/data/codex/<credentialProfile>`, so Codex token refreshes survive process restarts when that directory uses durable storage. ViteHub serializes Codex runtime access to the profile, preserves a refreshed file while the resolver returns the same seed, and replaces it on the next invocation when the source rotates. Without `credentialProfile`, each invocation receives an isolated temporary Home that ViteHub removes after the Codex runtime stops.

Set `isolated: true` for evals that must not depend on the host user's Codex settings. Local runs get a private `HOME` and Codex Home and are not supported on Windows. System and project settings can still apply. Codex turns off plugins, remote plugins, apps, browser use, computer use, image generation, and its bundled Skills. Use `permissions: "allow-edits-unattended"` so approvals do not wait, and set a `timeout` on the run.

The resolver remains the external source of truth, but ViteHub does not write Codex refreshes back to it. A persisted profile is a complete Codex Home, including auth, configuration, session state, and logs, so treat the whole volume as sensitive. Give each Kubernetes replica its own persistent volume; profiles do not coordinate a shared multi-writer volume across processes or pods. Agent inspection reports only that a credential source is configured and never resolves, checks, or prints it.

Provider Drivers require a local Node.js host; Cloudflare Agents and Deno fail explicitly. Set `sandbox` on the Agent Definition to run the provider inside an [`@vite-hub/sandbox`](../sandbox/README.md) session with its checkout, environment, Home files, and requirements resolved per invocation (ViteHub adds the provider command and writes Driver instructions and Skills into Sandbox Home). The Sandbox runtime must forward process input, and Capability tools require shared network access with ViteHub. `sandbox` rejects model and custom `run` Drivers, `driver.launch`, `driver.credentials`, `driver.credentialProfile`, and `workspace` at define time; sandbox invocations do not resume sessions, fail on Windows, and fail if closing the Sandbox fails.

Set `driver.cwd` (path or resolver) to run the provider in an app-owned checkout: ViteHub materializes Workspace Sources without starting a Workspace session, copying files, creating a Git baseline, writing changes back, or removing the directory (title and progress summary runs ignore `cwd`). Cloudflare Worker builds exclude the provider runtime via `workerd`/`worker` conditions and fail with `AGENT_B0019` if a Worker includes a provider Driver.

Provider Workspaces also require POSIX and fail on Windows. ViteHub materializes an Agent Workspace into a temporary working directory, applies Workspace Scope, writes `AGENTS.md` (Codex) or a prompt file (Claude Code), and commits successful write-mode changes under Workspace rules. Sessions resume by thread while the process stays up; set `sessionStorePath` to persist provider cursors in SQLite across restarts (requires `credentialProfile` when using `credentials`). Dedicate each file to one provider Agent Definition on one persistent process; it does not coordinate concurrent thread ownership across workers. All normalized events stay behind the ViteHub Agent Invocation contract.
When all selected Workspace Sources materialize successfully before the provider session starts, ViteHub appends source evidence for each ready GitHub Source with an immutable commit revision. Direct, inferred shorthand, and resolved GitHub Sources are supported. If session startup must retry materialization, ViteHub omits source evidence because the mounted revision may change. The evidence gives the canonical repository URL, commit revision, configured source root, and Workspace mount so the provider can cite the mounted files without rediscovering their origin. ViteHub omits mutable or unavailable revisions, custom Sources, invalid repository metadata, and Source credentials.

Process hosts can call `failInterruptedAgentInvocations(store, { recover })` at startup. `recover` must identify records owned by the stopped process host. Exclude durable Workflows and other provider-owned work because their active records may not hold a store claim while suspended. Recovery first respects an existing claim, waits up to `recoveryTimeoutMs`, and asks `recover` again before taking over the stopped host's claim. The timeout defaults to `claimLeaseMs`.

Journaled Invocations require a successful cancellation-state read before execution starts. A missing record, failed read, or timed-out read rejects the Invocation. A custom `run` Driver also requires durable dispatch-state metadata before it starts. Observation and terminal-write failures do not replace the Driver result.

Hosts can persist external delivery evidence with `await invocations.appendObservation(invocationId, event, { id: deliveryId })`. The stable observation ID makes retries idempotent. The store assigns the sequence atomically, including for completed, failed, or cancelled Invocations, without changing lifecycle state or taking the running Agent's claim. The configured content policy still applies. Appends return the persisted record, return `undefined` when the Invocation does not exist, and throw if storage fails or the observation capacity prevents an append. Retain the same ID when retrying an ambiguous storage failure. Use one store instance per SQLite connection so its write queue serializes concurrent append calls.

`permissions` accepts `"ask"`, `"allow-edits"`, `"allow-edits-unattended"`, or `"allow-all"` and defaults to `"ask"`. `"allow-edits-unattended"` keeps the provider edit mode and denies native permission escalation without prompting. Host-bound MCP tools keep their separate authorization. Set `"allow-all"` explicitly when provider actions should run without approval. Approval decisions use the existing Agent message approval part, and structured provider questions accept a `data-agent-input` part with `{ requestId, answers }` through invocation input mode `"respond"`. Provider-backed invocations accept live input through invocation input mode `"steer"` when the provider adds the input to its active turn. Model-backed invocations accept it too, and send it as a user message at the next model step. Put Agent-owned Skills under `server/agents/<name>/skills/`; use `skills()` for Workspace-backed or external Source Skills. A Provider Driver writes the colocated `instructions.md` into its working directory or Sandbox Home for each Invocation. ViteHub does not store Agent-owned Skills or instructions as Workspace Sources for a Provider Driver, so an owned Workspace does not materialize them on every Invocation.

A Provider Driver never writes Skills into its working directory. For each Invocation, it writes Agent-owned Skills to one private folder outside the checkout. It also links the Workspace Skills that the provider cannot read in its working directory: Skills under another provider's skill root, and Skills of the outer Workspace root when the provider runs in a nested pull request checkout. Codex loads the folder as an extra skill root. Claude Code reads it through `--add-dir`. The folder is removed when the Invocation ends. In a Sandbox, the Driver writes these Skills to the one Home skill root that the provider reads: `.agents/skills` for Codex, `.claude/skills` for Claude Code. With `launch`, the provider host must see the temporary directory of the ViteHub host (`os.tmpdir()`) at the same path, because the folder is there.

> [!WARNING]
> Skills do not appear at `<cwd>/.agents/skills`, `<cwd>/.codex/skills`, or `<cwd>/.claude/skills`, and the Driver does not copy a Skill between those roots. A pull request checkout keeps only its own files. Do not read Skill files from the checkout in prompts or launch wrappers. Codex needs `skills/extraRoots/set` in `codex app-server`. Codex 0.153.4 and 0.167.0 support it.

## Invocation budgets

Set `budget` on `defineAgent()` when every Invocation should share token or cost limits:

```ts
import { defineAgent } from '@vite-hub/agent'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  budget: {
    tokens: { total: 80_000, output: 12_000 },
    usd: '0.10',
    mode: 'observe',
  },
})
```

Use `budget()` from `@vite-hub/agent/capabilities` when the policy belongs in a reusable Capability list. `observe` is the default and records limits and exceedance in the `budget` finish extension. `mode: 'enforce'` fails the Invocation with `AGENT_BUDGET_EXCEEDED` after normalized usage is available. See the [Budget guide](https://vitehub.dev/docs/agents/capabilities/budget) for the full options and finish extension shape.

The `output` token limit is passed to AI SDK model calls as `maxOutputTokens` when the provider supports it. USD uses provider-reported cost or a Models.dev estimate, so the check is post-call telemetry and does not reserve spend before a request.

`budget.capacity` controls process-local admission and takes precedence over `driver.capacity`. A capacity-only top-level budget does not install the budget Capability or token and USD checks. The Capability form accepts token and USD limits; use Driver capacity or process capacity for host admission.

## Driver capacity

Set `driver.capacity` when one Agent Definition must bound concurrent Driver work inside a process:

```ts fragment
export default defineAgent({
  driver: {
    capacity: {
      concurrency: 2,
      queue: {
        maxPending: 20,
        timeout: 300_000,
      },
    },
    run: async context => handleAgentRun(context),
  },
})
```

Queued invocations start in FIFO order. An invocation is rejected immediately when the queue is full, rejected when its queue timeout expires, and removed from the queue when its abort signal fires. Capacity remains occupied until streamed Driver output finishes or is cancelled, so returning a stream does not allow the next invocation to start early. Agent inspection metadata and `vitehub agent get` expose the configured limits plus the process's current active and pending counts. A literal capacity config is local to one Agent Definition in one process; use provider-level or application-level coordination when capacity must span processes.

For a self-hosted Node process, `createProcessAgentCapacity()` adjusts new admissions from host CPU and memory pressure while keeping `concurrency` as a hard maximum. It does not cap I/O-heavy work to the host CPU count. When capacity reaches zero, work stays in the same FIFO queue and resumes automatically after pressure recovers. Active invocations are never preempted.

```ts
// server/agent-capacity.ts
import { createProcessAgentCapacity } from "@vite-hub/agent/process"

export const agentCapacity = createProcessAgentCapacity({
  concurrency: 6,
  queue: { maxPending: 100, timeout: 30 * 60_000 },
})
```

Import the same `agentCapacity` object into each Agent Definition that should share one process-local budget. Linux hosts use cgroup v2 memory limits and events, host `MemAvailable`, and the greater of host and cgroup CPU or memory pressure when available; other hosts use Node's available-memory signal without CPU-pressure admission. Sampling failures or samples exceeding `sampleTimeoutMs` (one second by default) use `fallbackConcurrency`, which defaults to one. Custom samplers should pass `context.signal` to abortable I/O. The sampler reserves `memory.perInvocationBytes` of additional growth for each active invocation before admitting new work. This is conservative because current usage is already deducted from available memory. Admission pauses above `cpu.pausePressure` or `memory.pausePressure` and resumes when pressure falls to `resumePressure` above the lowest pressure of the last 10 minutes, never higher than `pausePressure`. Until samples cover 10 minutes, including after a sampling gap of 10 minutes or more, admission uses `resumePressure` alone. Admission does not enforce worker limits or stop active work. Tune `memory.perInvocationBytes`, `memory.reserveBytes` for the host, `memory.serviceReserveBytes` for the process or cgroup (1 GiB by default), and the CPU or memory pressure thresholds when workload measurements justify different admission behavior.

The portable `@vite-hub/agent/server` entry exports `failInterruptedAgentInvocations()`, `readAgentInvocationWorkload()`, and `summarizeAgentInvocationWorkload()` for process-start recovery and health reporting. `readAgentInvocationWorkload()` combines the latest 100 invocation summaries with every active invocation. Its `total` counts that de-duplicated union, not all historical invocations. Recovery follows every store page and acquires each invocation's lease before failing it. Invocation journals renew their lease until they finish, so work owned by a live host remains active. These are host primitives. The application still owns credential storage, admission policy, scheduling, recovery timing, and deployment lifecycle.

On a persistent server, ViteHub drains Agent work on `SIGTERM` and `SIGINT`, then exits. The application writes no shutdown code. The generated webhook queue plugin registers two drains with the shared [ViteHub shutdown](../runtime/README.md): `agent.chat` for inline Chat invocations and `agent.webhook-queues` for the webhook queues. Process hosts and other packages register their own drains, and all drains run in parallel with one budget from `VITEHUB_SHUTDOWN_DRAIN_MS`. `vitehub({ agent: { shutdown: { drainMs } } })` sets the default for that variable, and the variable wins when it is set. The default is 0, which interrupts the work at once. Set `agent.shutdown: false` to not drain inline Chat invocations. The Chat drain does not run in development, during prerender, or on ephemeral hosts. HTTP stays up during the drains. Then the server closes HTTP, Nitro runs its `close` hooks for up to 10 seconds, and the process exits once. `process.__vitehubShutdown` shows the registered drains and their results. Give the host a termination grace period longer than the drain budget plus 25 seconds: 15 seconds for interrupted Chat invocations to post their notice and 10 seconds for the close hooks. The Chat drain waits up to the budget for inline Chat invocations to finish. It then aborts the rest with a `HOST_RESTARTED` error, which replaces the thinking placeholder with a restart notice. Each inline Chat invocation stores its inbound message in Chat state under `vitehub:interrupted-chat` until it finishes. When the webhook route resumes with `recoverInterruptedBefore`, it posts the notice for each stored message that did not complete and that no live run claims in the Invocation journal, and runs the message once more with a note that asks the Agent to check for work that the first attempt already did. Recovery requires State with atomic lease-fenced cache mutations (`mutateWithLock`). The host claims the retry for 30 seconds and renews the claim while Chat accepts the message. If the host stops before dispatch, a restart or sweep can take over at expiry. A host that starts during the lease checks again at expiry even without a sweep. A message that was already retried is not retried again; the thread gets "Please send your message again." The queue drain resolves when every stopping webhook queue has settled. A stopping queue waits up to `VITEHUB_SHUTDOWN_DRAIN_MS` for active deliveries before it aborts them, and the persisted queue replays aborted deliveries after the restart. Workflow-backed Agents do not use this path. A Workflow-backed turn that stops during its Driver fails when the provider retries it, and the Driver does not run again.

`defineAgent({ invocations })` accepts the journal that `defineAgentInvocations()` returns, `"database"`, `"memory"`, `false`, and `{ store, ...options }`. Without `invocations`, the Agent records in the app-wide journal that the ViteHub server installs, and `getAgentInvocations()` returns that journal. `false` records no journal. `vite-hub/agent` re-exports this package unchanged. See [Agent Invocations](../../docs/content/docs/agents/invocations.md#store-invocation-history).

`defineAgentInvocations({ observations, store })` configures retained observation count, content string length, encoded byte budget, and finish drain time. Defaults retain up to 32,768 observations, 65,536 UTF-16 code units of content strings, and a one-second drain, with a 16 MiB aggregate storage limit. Explicit limits support longer traces without removing bounds; records keep those limits across restarts. See [Agent Invocations](../../docs/content/docs/agents/invocations.md) for the limits and privacy policy.

`defineAgentInvocations({ enforcement, store })` selects how journal storage failures affect a run. The default `"best-effort"` starts a run when the store does not confirm the execution claim, the `running` state, or the first cancellation check within one second. The journal retries in the background and logs one warning for the Invocation. A claim that the store reports for another owner, or a cancellation request that it returns, still stops the run. `"strict"` does not start the run until the store confirms these operations. Channel replay, including a Workflow worker that receives a replay claim, is always strict because the journal claim is its duplicate protection. Live webhook deliveries prevent duplicates through the State Adapter, not the journal. See [Choose how storage failures affect a run](../../docs/content/docs/agents/invocations.md#choose-how-storage-failures-affect-a-run).

`redact(observation)` rewrites or drops (`undefined`) each observation before storage, including late and appended evidence. `redactError(error)` rewrites the error of a failed record. `agent:finish` and `agent:error` events expose the record's `traceId` as `event.invocation.traceId` after journal creation confirms its identity. The field is omitted while creation is unresolved.

Capability setup and close callbacks emit `agent.capability.<phase>` timing events through the invocation trace. They include capability ID, measured duration, outcome, and available correlation IDs, without callback payloads or thrown messages. See [Agent Invocations](../../docs/content/docs/agents/invocations.md#observe-the-outcome) for the event contract.

`title()` accepts message input or a plain `prompt`, selecting the prepared user message matching `run.messageId` (or the latest prepared user message). Its default prompt follows T3 Code's subject-and-outcome rules, requests `{ "title": "..." }`, and caps titles at 39 characters. Explicit title Drivers use the configured fallback on failure or timeout. For journaled runs, title generation runs alongside the main answer and cleanup awaits it within its timeout; each journaled invocation generates its own title even when Channel thread-title delivery already succeeded. Metadata journals retain title text only when `metadataContent` includes `vitehub.session.title`.

For model-backed drivers, put free-form guidance for configured Sources, Capabilities, and Skills in `driver.instructions` or a deterministic imported instruction file. Tool descriptions and schemas stay with the tools as structured contracts.

## CLI inspection

With Agent on, start the Vite Development Server and run `vitehub agent get <name>`.
The command reads the resolved Agent Definition metadata without invoking the Agent Driver, so use it to verify the selected Driver, tools, Workspace files and Sources, instructions, Agent Invoker Profiles, warnings, and metadata status before debugging model output.
Pass `--json` for the structured inspection contract.

## Capabilities

- A `webChat()` Channel exposes the Agent through the conventional `/_vitehub/agents/[agent]/chat` dispatcher. Use `webChat({ route: false })` when an Agent should not answer it, or `chat()` when an app-owned trigger needs Chat History and `chat.message` behavior without Channel-owned route exposure; see the [First Agent guide](https://vitehub.dev/docs/getting-started/first-agent).
- `ignored(reason)` from `vite-hub/channels` answers a webhook that a Channel trigger does not handle with HTTP 200 `{ accepted: false, ok: true, reason }`. No Invocation starts. See [Ignore a webhook](https://vitehub.dev/docs/agents/triggers#ignore-a-webhook).
- `retryLater(reason)` answers HTTP 503 and `rejected(reason)` answers HTTP 400, both with `{ accepted: false, ok: false, reason }`. The sender and the webhook queue retry `retryLater()`; a `rejected()` delivery is not retried. No Invocation starts. See [Ignore a webhook](https://vitehub.dev/docs/agents/triggers#ignore-a-webhook).
- `instructions` on `defineChannel()` from `vite-hub/channels`, on `channelAdapter(kind, options)`, and on built-in adapters such as `github()` and `teams()`, adds trusted Markdown after the Agent instructions for each Invocation that the Channel starts. Agent inspection lists it. See [Add instructions to one Channel](https://vitehub.dev/docs/channels/agent-channels#add-instructions-to-one-channel).
- `driver` on `defineChannel()`, on `channelAdapter(kind, options)`, and on built-in adapters such as `teams()` runs the Invocations that the Channel starts with that Driver, for example `teams({ driver: claudeCodeDriver({ model: 'claude-opus-5-5' }) })`. It follows the `extends` rule: a Driver of another kind replaces the Agent Driver and keeps its `instructions`, and a Driver of the same kind merges into it. Each Driver has its own capacity, and health and inspection list each one. A Claude Code Channel Driver needs `@anthropic-ai/claude-agent-sdk` in the app. See [Run one Channel with its own Driver](https://vitehub.dev/docs/channels/agent-channels#run-one-channel-with-its-own-driver).
- `channelAdapter(kind, { message })` declares the methods that `agent:finish` and `agent:error` hooks call through `event.message`, typed from the Agent's `channels`. Set `dryRun: true` in the Invocation input to record write methods in the trace instead of calling the provider; see [Act on the Channel message in hooks](https://vitehub.dev/docs/channels/hooks#act-on-the-channel-message-in-hooks).
- Built-in GitHub `webhook` and `dev` Triggers supply `{ repository, pullRequest, run, trigger }` as Channel message data. Custom `message.data` schemas must accept this pull request context.
- `workspaceShell()` runs scoped shell/file work through [`@vite-hub/shell`](../shell/README.md).
- `webSearch()` searches and reads the web with [Brave](https://brave.com/search/api/), [Exa](https://docs.exa.ai/), [Jina](https://jina.ai/en-US/reader/), [SearXNG](https://docs.searxng.org/dev/search_api.html), [SerpApi](https://serpapi.com/search-api), [SerpBase](https://serpbase.dev/docs), or [Tavily](https://docs.tavily.com/).
- `openapi()` turns an allowed OpenAPI `operationId` subset into bounded HTTP tools, or into a generated Capability CLI when `cli` is set.
- `transcribe()` uses the [AI SDK transcription API](https://ai-sdk.dev/v7/docs/reference/ai-sdk-core/transcribe).
- `createTranscription()` composes remote asynchronous submission and completion through a provider-neutral driver; `elevenLabsScribe()` is the built-in Scribe v2 adapter.
- `mcp()` connects tools from [Model Context Protocol](https://modelcontextprotocol.io/) servers through `@ai-sdk/mcp`. A server that fails, including an HTTP error such as an expired credential or a Connection that cannot authorize, is skipped and recorded in `vitehub.mcp.warnings` in the Invocation input context, with a `kind`: `credential` for HTTP 401, `UnauthorizedError`, `CONNECTIONS_NEEDS_RECONNECT`, and `CONNECTIONS_NOT_CONNECTED`, `permission` for HTTP 403, and `availability` for the rest. Inspection shows `Needs reconnecting`, `Access denied`, or `Unavailable` with the status or Connection code, and each skipped server writes one `mcp.server.left_out` JSON line to `console.warn`. Read them with `getMcpWarnings(input)`. Set `unavailableNotice: true` to append a notice to the final chat reply: a reconnect notice for credential failures, permissions advice for HTTP 403, and a "temporarily unavailable" notice for availability failures. Configuration, cancellation, protocol, and integrity failures remain fatal. Executor failures remain fatal. A server entry can name a `connection`. Without `transport.url`, it connects to the provider's `mcp` endpoint. `optional: true` skips the server, without a notice, while the Connection was never connected or was revoked; a Connection that needs reconnecting still gets the reconnect notice, and `tools` limits the exposed tools. `channels: ["productlane"]` connects the server only for Invocations that those Channels start; other Invocations leave it out without a warning or notice. A server's `skill://` Skills are installed in the Invocation's Workspace at `.agents/skills/<name>/` for that Invocation only; the Agent's own Skill of the same name wins, and `skills: false` turns this off. In an Agent that `extends` another, a child `mcp()` merges its servers into the parent's by name; `inherit: false` replaces them. Outside an Invocation, `callMcpTool(server, name, args, { retries })` from `@vite-hub/agent/mcp` calls one tool on the same server entry and returns `[error, value]`. A `connection` entry runs as the `server` actor.
- `kv()`, `blob()`, `db()`, and `email()` expose [`@vite-hub/kv`](../kv/README.md), [`@vite-hub/blob`](../blob/README.md), [`@vite-hub/database`](../database/README.md), and [`@vite-hub/email`](../email/README.md).
- `channelDelivery({ channel, options })` adds one `send_message` tool that sends through a Channel client from `useChannel()` to an application-selected recipient. Its name must be unique among Capability tools. It limits calls with `maxCalls` (default `1`) and can fail the Invocation with `required: true` when the Agent never sends. `options` can be a function of the Capability context that resolves once per Invocation, before the Driver runs and also in a dry run; a throw fails the Invocation with `CHANNEL_DELIVERY_OPTIONS`. `onDelivered(message, receipt, context)` runs after each successful or dry-run send with a `ChannelDeliveryReceipt` (`{ deliveryId, dryRun, text }`). When it throws, the delivery still counts, the model still receives the receipt, and the Invocation fails with `CHANNEL_DELIVERY_HOOK_FAILED` when it finishes.
- `sandbox()` runs allowlisted executables through the configured Sandbox primitive. See [`@vite-hub/sandbox`](../sandbox/README.md).
- `usage()` requests provider usage metadata, estimates missing cost from Models.dev, and exposes the normalized Agent Usage Record through its typed Finish Extension. Its `metadata.pricing` flag is false when `pricing: false` disables estimation.
- `skills()`, `access()`, `memory()`, and `fetch()` cover prompt skills, workspace scope, durable notes, and HTTP reads.
- Chat Channels (Slack, Discord, Telegram, Teams, and other Chat SDK adapters) require `access({ chat: { resolve } })` if the Agent or the active Channel uses a Capability that writes, uses Connections, or writes to the Workspace. Explicit admission is also required when a resolver can select that authority only at Invocation time. If the Agent resolves its Capabilities per Invocation, put `access({ chat })` first in the Channel's `capabilities` list. When required chat access is missing, the delivery reason is `no-chat-access` and the server warns with `AGENT_CHANNELS_REFUSE_ALL_AUTHORS`. If the rule returns `false`, the reason is `unauthorized`. The build warns with the same code for statically recognized configurations. Web chat routes and trigger Channels keep their own admission. See [Chat admission](../../docs/content/docs/agents/capabilities/access.md#chat-admission).
- `page()` lets the Agent work the person's open page through ui-sdk's agent bridge: `page_snapshot`, `page_query`, and `page_act`. Only `page_act` can open tabs or sections. The page connects with `connectPage(createAgent(), { join: connectRealtimeRoom })` from `vite-hub/agent/page` and passes it to `useChat(agent, { page })`, which names the page in the `x-vitehub-page` header. Each call goes over a Realtime room to that tab (`capabilities.realtime`, `agentRealtime` from `@vite-hub/realtime/agent`, which ViteHub passes when the app has Realtime). A run without a page gets no page tools; a page that is gone answers `{ ok: false, code, error }`. The bridge's own `allow` decides each step, and every change reaches the page with `source: "agent"`. See [Page](https://vitehub.dev/docs/agents/capabilities/page).

```ts fragment
import { openapi } from "@vite-hub/agent/capabilities";

// The application sets this Invocation context value for each tenant.
declare global {
  interface ViteHubAgentInvocationContextValues {
    billing: { tenantId: string; token: string };
  }
}

export const billing = openapi({
  spec: "https://api.example.com/openapi.json",
  cli: {
    name: "billing",
    description: "Inspect live billing API data.",
  },
  operations: ["billingListCustomers", "billingGetInvoice", "billingCreateTicket"],
  hooks: {
    request: {
      provides: {
        body: ["tenantId"],
      },
      handler({ context, request }) {
        request.body = {
          ...(request.body as Record<string, unknown> | undefined),
          tenantId: context.get("billing")?.tenantId,
        };
        request.headers.set(
          "authorization",
          `Bearer ${context.get("billing")?.token}`,
        );
      },
    },
  },
  transformResponse: (response, { operation }) => ({
    operationId: operation.id,
    response,
  }),
});
```

`spec` can be a callback when the OpenAPI document comes from the current Agent Invocation context. Request servers come from OpenAPI `servers`; use `server` only as an override escape hatch when the spec has no usable server.
When `cli` is set, the operation tools are replaced by one CLI-named tool. ViteHub generates one subcommand per allowed operation, using the OpenAPI operation summary or description for command guidance.
`operations` can also be a record of names to `operationId`s, such as `{ "invoice": "billing_get_invoice_invoices__id__get" }`. Each name becomes the tool name and the CLI command name. ViteHub reads only the selected operations, so other operations in the spec can have any `operationId`.
Capability `cli` can be a static command tree or an invocation resolver that returns `undefined` when the CLI should not be available. Generated command trees stay behind adapter-owned options such as `openapi({ cli })`, whose resolver may return `false` or `undefined` for the current invocation.

## Channel task Agents

A trigger task can use an Agent Definition or a resolver such as
`agent: () => import('../agents/triage')`. The resolver returns the definition or
its default-export module. ViteHub resolves it before binding task callbacks and
stores the resolved Agent name in queued deliveries. Use a lazy import when the
target Agent lists the Channel. Keep static imports of the owning Agent out of
the Channel and its helpers. ViteHub reports cycles through local imports at build time.

## Channel Env

Built-in Channels read credentials from `env.server.<channel>.<field>`. They read the host variable names only when Server Env does not declare the field. `discoverAgentChannelEnv({ rootDir, serverDirs })` from `@vite-hub/agent/vite` finds built-in Channel factory calls in Agent files and returns the fields to declare, with their host names, `secret` flag, and `required` flag. `vitehub({ agent })` passes the result to Server Env before Env builds the registry; application declarations win field by field. Explicit Channel options always win over Env.

To give a built-in Channel Env, add its factory name and fields to `builtInChannelEnv` in `src/channel-env.ts`, then read each field with `channelEnvValue(channel, field, context)` when the option is omitted. Set `requiredUnless` to the option keys that make a field unnecessary; other fields stay optional. See the [Channel Env guide](https://vitehub.dev/docs/channels/agent-channels#channel-env) for the current names.

## Error diagnostics

ViteHub-owned Agent configuration, build, and runtime defects use stable
Nostics codes. Application tools can also throw diagnostics created with
`defineDiagnostics()` from `nostics`. Add `nostics` as a direct dependency when
using it in your application.

AI SDK model tool results, Codex and Claude Code MCP tool responses, tool-step
reports, and CLI error output include diagnostic codes and fixes. They omit
causes and stacks. Keep diagnostic messages and metadata suitable for the model.
The AI SDK adapter preserves the original diagnostic as the cause of an Error
whose message includes the repair guidance.

Public HTTP errors keep the `ViteHubError` mapping. An unrecognized diagnostic
maps to the generic `INTERNAL` response. Approval and cancellation behavior does
not change.

A UI message stream error for a diagnostic with a fix starts with its code, for
example `AGENT_R1016: The ChatGPT Connection cannot provide plan access (sign-in).`,
so a chat client can show the fix. Diagnostics that wrap another layer's message
keep that message. A stream that fails after it starts ends with one `error`
frame and `data: [DONE]`, so every host ends the response.

See [Errors and diagnostics](https://vitehub.dev/docs/reference/errors-diagnostics)
for the code format and an application catalog example.

## UI that an Agent sends

An Agent can answer with UI: an approval card, a table, a plan, or a form, instead of text. It writes a [json-render](https://json-render.dev) spec, and `@vite-hub/agent/ui` is the contract for what it may send. In the C4 first-try evals, models wrote json-render correctly in 72 of 72 tries and A2UI in 57 of 72, so json-render is the wire format. The guide is [Agent UI](https://vitehub.dev/docs/ui/agent-ui).

The catalog holds layout and display components only: Stack, Text, Heading, KeyValue, Divider, Card, Button, Link, Image, Badge, Table, Tabs, and Form. A spec does not draw inputs. To ask for values, a `Form` names a form of `@vite-hub/forms`, and the form schema gives the fields, the same schema that the web form, the MCP elicitation, and the chat modal use.

| Surface | Where the spec renders | Components |
| --- | --- | --- |
| `web`, `mcp` | A Vue or Nuxt page, an MCP App | All |
| `chatCard` | A card in Slack, Teams, Discord, or Telegram | No Badge, Tabs, or Form: a card has no inputs |
| `chatModal` | A chat modal, such as a Slack modal | Stack, Text, Heading, KeyValue, and Form |

Install the peers only when you use it:

```sh
pnpm add @vite-hub/forms zod @json-render/core @json-render/vue
```

On the server, put the prompt in the Agent's instructions, check each spec, and check the values that a Form sends:

```ts
import { defineForm } from "@vite-hub/forms"
import { type CatalogSpec, catalogPrompt, checkSpecForm, defineCatalog, specFromText, viteHubCatalogEntries } from "@vite-hub/agent/ui"
import * as v from "valibot"

const invite = defineForm({ schema: v.object({ email: v.pipe(v.string(), v.email()), role: v.picklist(["admin", "member"]) }) })
export const catalog = defineCatalog(viteHubCatalogEntries, { forms: { invite } })

export const instructions = `You help the team.\n\n${catalogPrompt({ surface: "web", catalog })}`

// `answer` is the text of the model's reply: JSON patch lines, with text and code fences around them in the inline mode.
export function readSpec(answer: string) {
  // Each diagnostic has a stable code, such as AGENT_UI_COMPONENT_NOT_ON_SURFACE for a Form in a chat card. Send them back to the model.
  const result = specFromText(answer, { surface: "web", catalog })
  return result.valid ? { spec: result.spec } : { error: result.diagnostics }
}

// A Form sends { "action": "event", "params": { "name": "invite.send", "context": { "values": { "$state": "/invite" } } } }.
export const readInvite = (spec: CatalogSpec, values: unknown) => checkSpecForm(spec, "invite", values, { catalog })
```

`catalogPrompt()` is json-render's own prompt for the catalog, the prompt that the evals measured, with the fields of each form that the surface can draw. The model answers with JSON patches, one on each line. `specFromText()` builds the spec from these lines, skips the other lines, and checks the spec with `validateSpec()`. An answer without patches gives `AGENT_UI_SPEC_NOT_FOUND`, and a patch that cannot apply gives `AGENT_UI_PATCH_INVALID`. To check a spec that you already have as an object, call `validateSpec()`. Buttons and Forms tell the Agent what the person did with one action, `event`, which sends a name and a context. Action bindings are standalone; `onSuccess` and `onError` continuations are rejected.

In a Vue page, render a spec with `@json-render/vue` and the default components of `@vite-hub/agent/ui/vue`. They use `@ui-sdk/vue` for Button and Tabs, and draw one native control for each field of a Form:

```vue
<script setup lang="ts">
import { JSONUIProvider, Renderer } from "@json-render/vue"
import { catalogComponents, defineCatalogRegistry } from "@vite-hub/agent/ui/vue"
import type { CatalogSpec } from "@vite-hub/agent/ui"
import { catalog } from "./catalog"

const props = defineProps<{ spec: CatalogSpec, send: (event: { name: string, context?: object }) => void }>()
const registry = defineCatalogRegistry(catalog, catalogComponents)
</script>

<template>
  <JSONUIProvider :registry :initial-state="props.spec.state" :handlers="{ event: props.send }">
    <Renderer :spec="props.spec" :registry />
  </JSONUIProvider>
</template>
```

## Chat replies

`slack()`, `discord()`, `teams()` and `telegram()` live in `@vite-hub/channels` and come from `vite-hub/channels/adapters`. They are no longer exported from `vite-hub/agent/channels`. Agent adds its options to them, such as `message`, `triggers`, `history` and `instructions`, and turns each one into an Agent Channel when `defineAgent({ channels })` or `defineChannel({ adapter })` uses it. Their callbacks get the context of the default Agent runtime config, so they take no runtime config type argument.

`vite-hub/agent/channels` exports only Agent code: `webChat()`, `channelAdapter()`, `defineChannelTrigger()`, the pull request triggers, the Agent Channel mappers such as `agentChatChannel()`, `agentGmailChannel()` and `agentForgeChannel()`, and the delivery effect types. `vite-hub/channels/adapters` exports only Channels code and does not load Agent. The generated Agent code imports `createWebhookRequest`, `webhookQueueShutdown`, `installChannelKV` and `installChannelServerEnv` from `@vite-hub/channels`, so `@vite-hub/agent/server/internal` and `@vite-hub/agent/server/registry` no longer export them.

`teams()` builds its Chat SDK adapter from `env.server.teams` (`TEAMS_APP_ID`, `TEAMS_APP_PASSWORD`, `TEAMS_APP_TENANT_ID`, and the optional `TEAMS_API_URL`) and needs `@chat-adapter/teams`. `adapter` options such as `{ userName }` take precedence over Env; an adapter or factory is used as given.

`gmail()`, `gmailLabelPalette`, `gmailEnvNames`, `createGmailOAuthClient` and the Gmail types also live in `@vite-hub/channels` and come from `vite-hub/channels/adapters`. Agent adds `capabilities`, `driver`, `dryRun`, `instructions` and `prompt` to `gmail()`, and turns the value into an Agent Channel with the mailbox sync, the push and poll triggers, the message methods and `history`. `pollGmailChannel()`, `syncGmailChannel()`, `gmailChannelStatus()` and `gmailClient()` come from `vite-hub/agent/channels` and take the `gmail()` value. Gmail API errors use the `CHANNEL_GMAIL_*` codes of Channels.

`github()`, `gitlab()`, `forgejo()` and their option types `GitHubChannelOptions`, `ForgeChannelOptions` and `ForgejoChannelOptions` also live in `@vite-hub/channels` and come from `vite-hub/channels/adapters`. Channels owns the brand, the capabilities, the `@vite-hub/forge` loader and the webhook sync of `vitehub channels sync`. Agent adds `pullRequest`, `app`, `activity`, `triggers`, `message` and the other Agent options, and turns the value into an Agent Channel with the triggers, effects, activity and forge access. `agentForgeChannel(value)` from `vite-hub/agent/channels` returns that Agent Channel. Sync errors use the `CHANNEL_FORGE_*` codes of Channels.

`teams()`, `slack({ adapter })`, `discord()`, and `telegram()` also send, as the adapter of a `defineChannel()` from `vite-hub/channels` or inline in `defineAgent({ channels })`, with one contract: `useChannel(name).send(message, { recipient, thread?: { key, root? }, idempotencyKey? })` (`ChatSendOptions`). The message (`ChatMessage`) is Markdown text, or a Chat SDK message that goes to the adapter as is, such as `{ card, fallbackText }`. `recipient` is a Chat SDK thread ID, or `{ user: '<id>' }` (the same as `user:<id>`) for a direct message. `useChannel(name)` finds an inline Agent Channel when no `server/channels` file has the name. The Agent plugin reads the inline Channel keys without running the Agent and writes them to `.vitehub/types/agents.d.ts`, so `useChannel('slack')` type checks with `ChatSendOptions`. `thread` keeps every send with one key under one channel root message; Teams and Slack support it, and Discord and Telegram throw a `TypeError`. `idempotencyKey` returns the stored receipt instead of posting again. The receipt has the message `id` and the `recipient` that holds it: `useChannel(name).message(id, { recipient })` then edits (`update`), deletes (`delete`), or reacts to (`react`) the message. A message that the platform no longer has counts as deleted. Teams, Discord, and Telegram build their Chat SDK adapter for sends from Server Env; Slack needs your adapter. Roots and receipts live in `@vite-hub/kv` under the channel name, such as `teams:`. Sends with the same key serialize within one process only.

A `discord()` Channel with an `on.mention` handler gets the Daemon `discord-gateway/<channel>` from `@vite-hub/daemon`. It keeps the Discord Gateway open with `DISCORD_BOT_TOKEN`, resumes the session with its ID and sequence after a drop, and sends each message that mentions the bot to `useChannel(name).receive()`, so the handler runs once per message and a Queue retries it when it throws. The node Discord Gateway listener skips the Agent of that Channel. See [Keep the Discord Gateway open](../../docs/content/docs/channels/server-api.md#keep-the-discord-gateway-open).

To notify users of a result, post it as new and delete the temporary message with `message(id, { recipient }).delete()`. Set `thread.root` on the first send so the temporary message is a reply.

`teams()` requests descriptive Markdown source links. Chat SDK reply delivery replaces unresolved native web citations with `[source link unavailable]`, including in streams. Codex app-server does not expose a citation-ID-to-URL map; ViteHub preserves explicit source links and does not guess URLs for native IDs.

Non-streaming chat replies answer the triggering message as a native reply when the Chat SDK adapter supports it, such as Telegram `reply_parameters`. Natively streamed replies, retries after a host restart, and adapters without native replies post a new thread message.

Set `messages.allowSilentReply: true` together with `messages.loading` to give the Agent a `skip_reply` tool. A call finishes the Invocation without the final reply, removes the loading message, and records a skipped `chat.final-reply` delivery effect with the reason. Error replies and messages that the Agent already sent are still delivered.

Each chat message has a delivery record with a status. The webhook answer is `acknowledged`, because Chat handles the message after it. A message that starts no work ends `rejected` with a `reason`: `not-addressed`, `bot-author`, `no-chat-access`, `unauthorized`, `empty`, `filtered`, an `edit-*` reason, or `unhandled`. `vitehub channels deliveries [agent] <channel>` lists them with the Invocation that each one started or steered. A follow-up that tries to steer an inline run adds an `agent.input.steer` observation to that run, with `input.steer.outcome` (`accepted`, `deferred`, or `failed`) and `input.steer.reason`.

Chat Channels ignore messages from bot authors before `messages.filter` and record them as rejected deliveries with the reason `bot-author`. Set `messages.allowBots: true` on an Agent or a built-in Channel to admit other bots. The Agent's own messages are always ignored.

With inline `messages.concurrency: "steer"`, only the same invoker steers the active Agent Invocation. Set `messages.steerFromParticipants: true` to let an admitted message from another human in the same thread steer it too. The Invocation keeps the first invoker. Durable Workflow delivery still queues messages from other invokers separately. Drivers steer with text: the message header and reply lines, then the message. A message that cannot steer, such as one with an image or a file attachment, runs as its own Invocation after the active one, and its Channel delivery record shows one `steer.deferred` event with the active `runId` and a `reason`.

Set `messages.replyToSubscribedThreads: true` on an Agent or a built-in Channel to answer human replies without an @mention in subscribed threads. The default is `false`. Mentions subscribe the conversation. Programmatically created bot threads must be subscribed through the same Agent chat state before replies can be admitted. Unmentioned messages in other threads and messages from other bots remain ignored. `messages.filter` receives `deliveryKind: "subscribed"` for these replies. Provider permissions must still allow the bot to receive channel messages.

## Forms in chat

`forms({ expense })` from `@vite-hub/agent/capabilities` gives the Agent one `ask_<name>` tool for each form. A form is a `defineForm()` result from `@vite-hub/forms` (install it), or a flat Standard Schema object. Pass `{ form, title }` to set the title.

In an inline Slack turn, the tool adds a card with a **Fill in <title>** button. The click opens a modal. ViteHub shows invalid values as errors under their inputs. The first valid answer that passes Channel access and message filters marks the card complete and starts the next turn with the checked values as JSON. The form expires after 24 hours. Use shared Chat State across server processes to preserve the modal context and accept only one answer. Other Channels, durable Workflow turns, and runs outside a Channel get `{ status: "unavailable", fields }`, so the Agent asks in its reply. `forms()` throws `AGENT_FORMS_INVALID` for an invalid form or name. See [Agent Channels](../../docs/content/docs/channels/attachments-and-forms.md#ask-a-person-to-fill-in-a-form).

## Chat state

Chat History and the Concurrent Invocation Guard need an Agent State Provider when they should survive a process restart. The default `driver: "auto"` uses Cloudflare state on Cloudflare, and local SQLite at `.vitehub/data/agent-state.sqlite` in the project during Vite development. A Node build without a Postgres default Database uses that path relative to the running server's working directory. The file is on one host, so a Node build with that default runs as one instance.

Nitro's `miniflare` dev runner runs the server in workerd, which cannot open that file. Conversations stay in memory, and queued Channel tasks and triggers are off unless you set `agent.providers.state.url` to a libSQL server URL. A `file:` URL that the app sets fails there with `AGENT_STATE_FILE_URL_UNSUPPORTED`.

A `vite-hub` build for the Node host whose Database named `default` runs on Postgres keeps Agent State in that Database, as the Invocation journal does. The store creates its `vitehub_agent_state_*` tables on first use, and every server that uses the Database shares the State. `VITEHUB_AGENT_STATE_URL` at boot still selects libSQL when no State URL is configured. An explicit State URL or a driver other than `auto` overrides the Postgres default. Setting `dataDir` supplies a local `agent-state.sqlite` unless you configure another State store.

Vercel, Netlify, and `agent.runtime: "deno"` output require `VITEHUB_AGENT_STATE_URL` or an explicit State driver because ViteHub cannot infer a durable filesystem there. A Vercel or Netlify build warns if State needs a URL and `VITEHUB_AGENT_STATE_URL` is not visible to the build. This does not check the deployed function's environment. If the function also lacks the URL, State fails with `AGENT_R0893`. On Netlify, set the variable in the Functions scope for the target deploy context.

```ts
// vite.config.ts
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({
    agent: {
      providers: {
        state: {
          driver: "sqlite",
          url: process.env.VITEHUB_AGENT_STATE_URL,
        },
      },
    },
  })],
});
```

`driver: "sqlite"` uses the built-in libSQL-compatible state backend, so `file:` URLs work for local or explicitly persistent Node deployments and hosted libSQL URLs work remotely. Cloudflare, Vercel, and Netlify production output rejects `file:` Agent state before it can write to an ephemeral filesystem.

The drivers are `auto`, `sqlite`, `libsql`, `cloudflare`, and `memory`. Only `auto`, `sqlite`, and `libsql` read `url`, `authToken`, `journalMode`, and `tablePrefix`. Any other driver or key fails the build with `AGENT_B0005`.

For hosted libSQL, declare the auth token with `env()`. ViteHub reads it at runtime and does not write it into the server bundle. `VITEHUB_AGENT_STATE_AUTH_TOKEN` wins when it is set.

```ts
import { env } from "@vite-hub/env"
import { vitehub } from "vite-hub"

vitehub({
  agent: {
    providers: {
      state: {
        driver: "libsql",
        url: "libsql://agent-state.turso.io",
        authToken: env({ secret: true, source: env.source("TURSO_AUTH_TOKEN") }),
      },
    },
  },
})
```

When several Node instances serve one app, use a Postgres default Database or a remote libSQL server, such as Turso or `sqld`, as the shared Agent State store. A `file:` URL keeps State on one host. Agent State writes and checks every expiry (cache, locks, lists, the Chat queue and webhook leases) on the database clock, so instances whose host clocks differ agree when an entry expires.

A Node build automatically selects Postgres State with a Postgres default Database. `VITEHUB_AGENT_STATE_URL` at boot selects libSQL instead. A State URL or non-`auto` driver overrides the default. Setting `dataDir` supplies a local `agent-state.sqlite` unless you configure another State store.

`@vite-hub/agent/state/postgres` has the Postgres store. `createDatabaseAgentState({ database? })` uses a ViteHub Database on Postgres, `default` when you omit it. A Database on another dialect fails with `AGENT_STATE_DATABASE_NOT_POSTGRES`. `createPostgresAgentState({ client })` takes a postgres.js client, a node-postgres Pool, or PGlite. Another client fails with `AGENT_STATE_POSTGRES_DRIVER_UNSUPPORTED`. Both stores keep the tables and behavior of the SQLite store. Every write transaction first takes a Postgres transaction advisory lock for the table prefix, so a lock or a queue claim has one winner across servers. The `tablePrefix` can have at most 33 characters, because Postgres cuts longer names.

Code that keeps its own tables in Agent State calls `state.extension(name)`. It returns `{ dialect, tablePrefix, execute, transaction }`. `dialect` is `"sqlite"` or `"postgresql"`, and the owner writes its SQL for each dialect: `?` parameters on SQLite, `$1` parameters on Postgres. On Postgres, State folds table prefixes to lowercase. A parameter that is not a string, number, boolean, bigint, or null fails with `AGENT_STATE_POSTGRES_VALUE_UNSUPPORTED`. The Babysitter keeps its pull request inbox in SQLite. On Postgres State it keeps the inbox in `inbox.sqlite` in its data directory, on the server that holds the process host.

If the runtime role cannot create tables in Postgres, first connect with a provisioning role to create the Agent State tables. For process-host forwarding, also open the intake once with that role to create its extension table. The runtime role then needs schema `USAGE` and read/write grants on the provisioned tables, but not schema `CREATE`.

Built-in persistent `file:` connections use SQLite WAL so queue commits can complete while another connection retains a read snapshot. WAL requires a local filesystem with shared-memory support. For NFS, EFS, or another network-backed volume, set `agent.providers.state.journalMode: "delete"` to use rollback journaling. The low-level `createLibsqlAgentState()` accepts the same `journalMode` option. Keep the database and its journal files on the same persistent volume. Supplied clients and remote connections keep their own connection policy. Agent State operations on the same local file share an in-process queue across adapters, including equivalent encoded or relative file URLs. Adapters with one supplied client share a queue by client identity. Owned in-memory clients serialize their own operations without blocking independent memory databases. Owned clients using `file::memory:?cache=shared` share one database queue, including equivalent encoded and mixed-case scheme URLs. This coordination does not replace SQLite locks across processes or coordinate SQL issued directly outside Agent State.

Queued webhook deliveries in this state survive a restart. A persistent Nitro server resumes them when it starts, without an inbound request. Before resuming the queue, the server fails interrupted inline Invocations in the route's journal, including those from unnamed or undiscovered Agents. A persisted delivery that reruns an Invocation under the same run ID, a live claim, or durable Workflow ownership keeps the Invocation active. Older Invocations without a recorded execution mode are recovered only by their matching inline route. Vercel and Netlify output resumes the queue on the first webhook request and does not recover invocations. With a ViteHub Database, each Node instance then sweeps the journal every 15 seconds while it holds the Lease `agent-recovery:<agent>`, and fails the invocations that no live run claims, such as those of a crashed instance. When a failed invocation is an inline Chat turn in the Agent state of that instance, the sweep runs the message once more, as a process that starts does. `VITEHUB_INSTANCE_ID` names the instance in Leases and journal claims. See [Recover interrupted Invocations](../../docs/content/docs/agents/invocation-storage.md#recover-interrupted-invocations).

A Channel trigger result with `webhook.deliveryId` runs under that ID: an unset `run.runId` defaults to the delivery ID and an unset `run.channelId` to the Channel.
`defineChannelTrigger({ durableState: true, invoke })` types `context.channelState` as present (`AgentDurableChannelTriggerContext`). The trigger throws `AGENT_R1005` before `invoke` runs when the Channel's State is not bound. The webhook route and the webhook queue bind it. See [Start several Invocations from one webhook](../../docs/content/docs/channels/hooks.md#start-several-invocations-from-one-webhook).

A Channel trigger result with `webhook.deliveryId` runs under that ID: an unset `run.runId` defaults to the delivery ID and an unset `run.channelId` to the Channel. When a webhook route runs the trigger, an unset `webhook.deliveryId` defaults to the SHA-256 (hex) of the raw request body, so an identical retried body is the same delivery. See [Identify a webhook delivery](../../docs/content/docs/agents/triggers.md#identify-a-webhook-delivery).

`webhook.response` is the `Response` sent for an accepted, queued, steered, or duplicate delivery, after admission, instead of the JSON receipt. Busy and error answers keep their own. The queue never stores it. See [Answer the provider](../../docs/content/docs/agents/triggers.md#answer-the-provider).

`webhook.serialize: key` is `{ concurrencyKey: key, concurrencyLimit: 1 }`. A result that sets it next to `concurrencyKey` or `concurrencyLimit` throws a `TypeError`. See [Run deliveries one at a time per key](../../docs/content/docs/agents/triggers.md#run-deliveries-one-at-a-time-per-key).

`webhook.debounce: { key, delayMs }` delays a queued delivery by `delayMs`. A later delivery with the same key replaces a queued one that has not started, and its wait starts again. The replaced delivery records a `superseded` Channel delivery event. See [Debounce webhook deliveries](../../docs/content/docs/agents/triggers.md#debounce-webhook-deliveries).

`context.channelState.transaction(key, run, { ttlMs?, waitMs? })` locks one Channel State key while `run` decides, and commits its write with the queue admission of the returned invocation, in one transaction on SQLite and libSQL State. See [Decide and write Channel State in one step](../../docs/content/docs/channels/hooks.md#decide-and-write-channel-state-in-one-step).
A trigger can declare `prepare` and named `tasks`, and `invoke` selects a task with `task: name`. With `busy: "steer"`, queued Invocations run `prepare` on each attempt; input sent to an active Invocation skips it. Steering cannot select a named task. A task runs another Agent (`agent`) or a plain `run` function. The queue stores the task key, the task Agent's name and the accepted JSON input before `prepare`, then runs `prepare` and the task on every attempt. A restart resolves the stored task from the current definition without calling `invoke` again. A task's `prepare` replaces the trigger's. When the delivery has a run ID, `prepare` and `run` receive `invocation: { id, consoleUrl? }` for the Invocation that the input starts. A handled `Response` from `prepare` or `run` settles the delivery (2xx and 4xx) or retries it (5xx). See [Prepare accepted work and run tasks](../../docs/content/docs/agents/triggers.md#prepare-accepted-work-and-run-tasks).
`context.dispatch(items, { trigger, queue: true })` admits each item to the webhook queue like its own webhook delivery. An item with `order: { key, version }` is skipped as `stale` unless `version` is greater than the last version admitted for `key` through that trigger. `context.pull({ key, initialCursor, fetch, trigger, signal? })` drains a provider's change log through queued dispatch and saves the cursor only after every item of a page is admitted. `context.channelState.transaction(key, run, { ttlMs?, waitMs? })` locks one Channel State key while `run` decides, and commits its write with the queue admission of the returned invocation, in one transaction on SQLite and libSQL State. See [Pull a provider's change log](../../docs/content/docs/channels/hooks.md#pull-a-providers-change-log) and [Decide and write Channel State in one step](../../docs/content/docs/channels/hooks.md#decide-and-write-channel-state-in-one-step).

A queued delivery gets three execution attempts. When the queue stops retrying it, after the last failed attempt or after the delivery used all its execution leases, ViteHub dispatches the Trigger's `failed` callback at most once with `{ attempts, deliveryId, error, publicError, input?, invocation?, run? }`. An error from `failed` is logged and does not change the delivery outcome. Pending notifications survive restart with built-in state providers; a process exit after the durable notification claim leaves an uncertain outcome that is not replayed automatically. See [Report a failed webhook delivery](../../docs/content/docs/agents/triggers.md#report-a-failed-webhook-delivery).

You can also wire the adapter manually when `chat({ state })` should own the state provider:

```ts
import { chat } from "@vite-hub/agent/capabilities"
import { createLibsqlAgentState } from "@vite-hub/agent/state";

chat({
  state: () =>
    createLibsqlAgentState({
      url: process.env.VITEHUB_AGENT_STATE_URL!,
    }),
});
```

This is not the Database Capability. It is Agent-owned runtime state for chat behavior.

## Built on

Vite discovers Agent files and generates runtime state for the active server host. Route-enabled Channels contribute host routes. Model execution uses [AI SDK](https://ai-sdk.dev/docs); Provider Tools stay Capability-scoped instead of becoming one global Agent config.

Learn more at [vitehub.dev](https://vitehub.dev).

## Invocation summaries

`defineAgentInvocations()` returns `getSummary(id)` for metadata reads without observations. Every store must implement this method. Use `get(id)` for the full record or `get(id, { observationNames: ["agent.invocation.finish"] })` to read only observations with those exact names. An empty list returns no observations. Pass `afterSequence` to read only observations with a greater `sequence`, such as `get(id, { afterSequence: lastSequence })` from a reader that follows a running Invocation. A value that is not a non-negative integer fails with `AGENT_R1039`. The built-in SQL stores filter observation payloads inside the database. Custom stores can apply the same options to avoid loading unrelated payloads; the Invocations wrapper also filters their returned records. Both methods return `undefined` when the Invocation does not exist.

A store that connects on first use can implement `open()`. The journal calls it once before its first operation and waits up to 10 seconds, outside `storeTimeoutMs`. Concurrent callers share the underlying open, even after a wait times out. Only a rejected open is retried. `createLibsqlAgentInvocationStore()` implements it with its table setup.

## Imported sessions

`@vite-hub/agent/sessions` reads Codex (`readCodexSession()`) and Claude Code (`readClaudeCodeSession()`) session files into a provider-neutral `AgentSession`: prompt, steps, usage, model, and status. Steps are messages with a `commentary`, `reasoning`, or `final` phase, and tool calls with input, output, exit code, duration, and file changes as unified diff hunks. Commands use the Console's `command_execution` shape and file edits its `fileChange` shape. `importAgentSession(store, session, { agentName, runId })` writes the session to an Agent Invocation store as a finished Invocation with the session's own timestamps and the id `agentInvocationId(runId, agentName)`. A second import of the same run replaces the record. `agentSessionInvocation()` returns the record without writing it.

`readProviderRuntimeSession()` reads event logs for each provider Driver, including Gemini CLI, OpenCode, and other ACP agents. Set `driver.sessionLog` to a fresh path for each Invocation. Runtime logs do not include the original prompt, and unfinished turns import as failed. See [Import a session that ran elsewhere](../../docs/content/docs/agents/invocations.md#import-a-session-that-ran-elsewhere).

## Invocation cancel

`invocations.cancel(id)` records `cancelRequestedAt` on a pending or running Invocation and returns an `AgentInvocationCancelResult`. A run in the same process aborts its Invocation abort signal at once. The `requested` outcome confirms a recorded or locally sent request, not that execution stopped. If the journal record is missing but a local run received the request, the result still reports `requested` with `delivery: "local"` and any Driver warning. Before setup, active runs check the flag. With `enforcement: "strict"`, a rejected or missing read, or a check that exceeds `storeTimeoutMs`, fails startup with `AGENT_R0973`; in best-effort mode the run starts and reads the flag again at the next poll. After startup, active runs read the flag every 10 seconds, including after a lost lease stops claim renewal. Orphaned records remain pending or running until an execution owner recovers and observes the request. Cancellation does not take over expired leases or recover orphaned work. Read the final journal status to confirm cancellation. Model-backed and provider-backed Drivers stop on cancel. Cancellation before Driver dispatch stops startup without a warning. `cancelWarningPending` and its `cancelWarningOwnerId` are persisted when a custom Driver record is created and identifies dispatch that is not yet verified; warning writes retry after dispatch. A remote caller waits up to five seconds to verify a pending state, then throws `AGENT_R0974` if verification fails, while keeping the recorded request. A custom `run` Driver that has started receives the aborted signal but ViteHub cannot stop it, so the result reports `notEnforcedBy: "run"` and the record stays `running`. A terminal journal does not prove every stale local Driver stopped; cancelling it still signals local runs and returns durable or local `notEnforcedBy` warnings without changing the terminal record. Durable warnings describe Driver enforcement and do not prove work is still active. Custom stores keep the new fields through `applyAgentInvocationStoreUpdate()`. `vitehub agent invocations cancel <id>` sends the same request into the Nitro runtime of a Vite + Nitro Development Server, so it reaches the application's own journal and abort handles. Nuxt and plain Vite return `501`. With `--url https://app.example.com`, the command sends the request to the Console route of the deployment instead, signed with `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`. See [Agent Invocations](../../docs/content/docs/agents/invocations.md#cancel-an-invocation).

If a provider turn is cancelled or fails, the terminal observation keeps the last measured token counts in `usage.record` and marks them with `usage.partial: true`. Usage reports count this snapshot once. Missing measurements stay unknown, and overlapping snapshots do not contribute a cost estimate. A fatal provider cleanup error records `agent.provider.cleanup.error` separately, with `provider.turn.completed` indicating whether the turn finished before cleanup failed.

## GitHub pull request Workspaces

GitHub pull request Channels use `pullRequest.workspace.mount` for a custom repository mount. Without a mount, the checkout uses the repository name, such as `api` for `acme/api`. A repository named `.agents` uses `.agents-checkout` to leave room for the built-in Skill. The checkout replaces a Source that declares the same repository and scope at that mount. `workspace: true` uses the Workspace root. Set `workspace: false` to disable the contribution. When the pull request cannot be loaded, a delivery with the Workspace fails with `AGENT_R0370` and the GitHub error. Only deliveries already admitted to the webhook queue retry automatically. An initial metadata failure needs redelivery, or startup replay when the durable webhook inbox is enabled; GitHub does not automatically redeliver failed webhooks. Without the Workspace, the pull request details are best effort and the error goes in `pullRequest.metadata.unavailable`.

With the Workspace, the Channel adds the `vitehub-resolving-merge-conflicts` Skill at `.agents/skills/vitehub-resolving-merge-conflicts/SKILL.md`, and the pull request prompt names it for merge and rebase conflicts. Without the Workspace, the prompt gives the steps inline.

Provider Drivers get the mount as a real Git checkout of the exact head SHA, with `origin`, the fetched base branch, and a local head branch that tracks the pull request branch. A declared GitHub Source of the same repository and `root` at the same mount is replaced for the Invocation, also when it sets `include` or `ignore`, because the checkout has every file. A different repository or `root` fails with an error that names the Source. Checkout setup rejects a head branch without an explicit head repository, including pull requests from deleted forks.

The github(), gitlab(), and forgejo() Channels and the `forge()` Capability talk to the Forge through `@vite-hub/forge`, an optional peer that they load on their first Forge request. Install it with `pnpm add @vite-hub/forge`. `vite-hub` fails the build with that command when an Agent uses one of them without it, and an Agent without them does not bundle it.

An Agent with one github() Channel that sets `app` gets forge access from that Channel. The Channel resolves a token for each repository: the `app.token` callback when it is set, otherwise an App installation token from `useForge()` with the `app` options or Server Env (`VITEHUB_GITHUB_APP_ID`, `VITEHUB_GITHUB_PRIVATE_KEY`, and the optional [installations](https://vitehub.dev/docs/forge/configure#installations)), with `VITEHUB_GITHUB_TOKEN` as the fallback. The installation of the webhook delivery or `app.installationId` comes first. Every Invocation of the Agent gets this access, including streamed runs. The pull request checkout, `git()`, and the `forge()` Capability use it. Provider Drivers receive `GH_TOKEN`, `GITHUB_TOKEN`, and Git credentials before `driver.env`. The run keeps that token, so the Channel asks for one that stays valid for at least 55 minutes; an App installation token that expires sooner is minted again. A custom `app.token` callback receives this as `minLifetime` in milliseconds. When the Channel sets `app.identity`, Provider Drivers and `git()` also receive `GIT_AUTHOR_NAME` and `GIT_COMMITTER_NAME` from its `login`, and `GIT_AUTHOR_EMAIL` and `GIT_COMMITTER_EMAIL` from its `email`, so commits work without `user.name` and `user.email`. `app.identity` can also be a function that resolves it. `createGitHubHost().channel()` returns `{ token, identity }` from `app.token`, so the commit author and activity comment owner use the same credentials as the token. A custom `app.token` callback can return this object instead of a string to override the App identity for that token. Identity in `driver.env` takes precedence. The Git credentials come from `forgeGitCredentials()` and `forgeGitAuthHeader()` in `@vite-hub/forge`. They are in `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`, scoped to the pull request base and head repositories, and never in process arguments. A run without a pull request, such as a Teams or chat run, gets Git credentials for the repositories of the Agent's GitHub Workspace Sources, so it can clone them. A Source repository that the forge access cannot reach is left out. An Agent without GitHub Sources gets no credentials in such a run. To use a host-managed credential, set `github({ app: { token } })`.

Channels with `history: { collection, key, thread?, invocationItem? }` export Collection items through `vitehub channels history`. Use repeatable `--query key=value`, optional `--thread`, and `--invocations` for retained runs and unformatted deliveries. Live and replayed triggers annotate the item key and thread. `channelDelivery` records dry-run writes without sending. Declared `webhooks.path` values receive the same authenticated requests as built-in webhook routes. `webhooks.aliases` adds more paths. A Channel module in `server/channels`, such as `server/channels/tickets/index.ts`, that default-exports `defineChannel()` with a `webhook()` or `stripe()` adapter serves `/_vitehub/channels/<name>` and the adapter's literal `path` without an Agent Definition; its trigger selects the Agent with a task. `defineAgent({ channels: ['slack'] })` lists Channels of `server/channels` by name; ViteHub registers each listed module before the Agent module runs, and the Agent then serves the Channel's routes. See [Give a Channel its own route](../../docs/content/docs/channels/webhooks.md#give-a-channel-its-own-route). `webhooks.stateScope` replaces the `webhook:<agent>:<origin>:<registration>:` scope of the webhook State and queue. Set it to the old scope to keep accepted deliveries, cursors, and Channel State when a Channel moves to another owner. Give each registration its own scope; ViteHub does not check this. See [Keep webhook State when a Channel moves](../../docs/content/docs/channels/webhooks.md#keep-webhook-state-when-a-channel-moves). See the [Channel history guide](../../docs/content/docs/channels/replay.md#replay-channel-history).

For GitHub Channels, `activity: true` links pull request webhook activity to its ViteHub Console invocation when `vitehub({ publicUrl })` is set. `activity: { publicUrl }` overrides the origin for one Channel. Without a public URL, the application supplies its own links. See the [GitHub Channel guide](../../docs/content/docs/agents/pull-request-triggers.md#publish-agent-activity-without-opening-a-chat).

`pullRequest.ci` sets how a pull request run treats hosted CI after it pushes. With `"report"`, the default, the prompt tells the Agent to run local checks, push, report pending hosted checks, and finish without waiting. With `"wait"`, the prompt tells the Agent to wait for hosted CI and fix failures until all checks pass. GitLab and Forgejo Channels accept the same option. See [Hosted CI](../../docs/content/docs/agents/github-pull-requests.md#hosted-ci).

`pullRequest.reconcile.concurrencyLimit` sets the maximum concurrent reconciled webhook deliveries per repository and pull request. It defaults to `1`; set a positive integer such as `4` to run up to four deliveries for one PR together. Other PRs have separate limits. See the [GitHub Channel guide](../../docs/content/docs/agents/github-pull-requests.md#reconcile-github-pull-requests).

`githubPullRequestTrigger({ events, filter?, reviewStates?, mentions?, noFindingsReviews?, debounceMs?, invoke })` from `vite-hub/agent/channels` is a Channel trigger for the `triggers` of a github() Channel with `pullRequest` set. It matches comment and review deliveries like a `reconcile.triggers` entry, after those entries. The webhook queue runs `invoke(context, event)` once per `x-github-delivery`, after `debounceMs`, in the pull request's queue slots. `event` has the event name, `deliveryId`, `actor`, `body`, `url`, `reviewState`, `pullRequest` (with `headSha`, read from GitHub for comment deliveries), and the GitHub `payload`. `ignored(reason)` or another `Response` finishes the delivery without an Invocation; `{ input }` starts a reconcile run with `input.prompt` as the request. The queue stores the delivery before the answer, so a restart keeps it; a failed or interrupted `invoke` runs again, up to three attempts. The Channel delivery record shows `trigger.started`, then `trigger.completed` (`outcome`, `status`, `reason`) or `trigger.failed` (`error`), each with the `trigger` name. A terminal `completed` or `rejected` event keeps the `reason` of a handled answer, such as `ignored(reason)`. See [Run code on pull request comments and reviews](../../docs/content/docs/agents/pull-request-triggers.md#run-code-on-pull-request-comments-and-reviews).

Server code starts the trigger on one pull request with `sendChannelTrigger('github', name, { pullRequest: { repository, number }, id?, body? })` from `vite-hub/channels`. The run takes the pull request's queue slot, and `invoke` gets `event: 'server'` with the send's `body`.

`pullRequest.reconcile.headMoves` sets what happens to reconcile runs when an account that is not a bot pushes to the pull request branch. `"notify"` (default) starts a queued run on the new head with a notice in its prompt; a running run continues. `"cancel"` drops queued runs and cancels a running run in the same server process. A `closed` event always drops queued runs and cancels running runs. The Channel watches these `pull_request` events even with `reconcile.events: []`. See [When the branch moves or the pull request closes](../../docs/content/docs/agents/github-pull-requests.md#when-the-branch-moves-or-the-pull-request-closes).

## Default invocation journal

The private `@vite-hub/agent/internal/default-invocations` entry exports `createDefaultAgentInvocations({ projectRoot?, databaseUrl?, d1?, database?, observations?, retention? })`. It is the journal that `vite-hub` installs for Agents that set no journal, with the Console on or off. It keeps prompts, messages, results, and tool input and output (`configuration: "content"` with `defaultAgentInvocationsMetadataContent`). With no other store selected, the implicit SQLite fallback is `.vitehub/data/agent-invocations.sqlite`. The fallback and explicit relative `file:` URLs resolve from `projectRoot`, or from `process.cwd()` if you omit it. In a ViteHub Node production build, only the implicit fallback switches to the server's working directory; explicit relative journal URLs still use `projectRoot`. With `d1: { binding, env }` it uses the D1 store, which rejects `retention.maxSize`. With `database: { name, store }` it uses that Database store, which also rejects `retention.maxSize` (`AGENT_R1027`); `vite-hub` passes the Postgres `default` Database in a Node production build. On a Worker without D1 or a remote URL it keeps records in memory. The runtime env var `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` wins over `databaseUrl`, `d1`, and `database`, and `VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN` authenticates a libSQL endpoint. The libSQL journal keeps every terminal record unless `retention` sets a limit. `resolveDefaultAgentInvocationsLocation()` reports where records go without touching the file system. `defaultAgentInvocationsDatabase(invocations)` returns `{ driver, open }` for the libSQL client or the D1 binding of the current request, after the journal created its tables, and `undefined` for a Database journal. `vitehub agent invocations` reads the same default file.

On Node, the default journal goes next to a configured `file:` Agent State unless the journal has its own URL. `vitehub agent invocations` can infer this location from a literal Node config. If it cannot, pass the path from the boot Durability report with `--database`.

A `file:` URL selected on a Cloudflare Worker throws `AGENT_R1029`, including an override through `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL`. Set a remote libSQL URL, or remove the file URL to use the host default journal.

The private `@vite-hub/agent/internal/default-invocations-core` entry exports the same journal without the libSQL client. Pass `libsql: () => import("@vite-hub/agent/internal/default-invocations-libsql")` to open SQLite or libSQL. Without it, a journal that selects SQLite or libSQL throws `AGENT_R1036`. `vite-hub` passes it in every build except a Cloudflare production build without `agent.invocations.databaseUrl`, so a Worker that stores the journal in D1 or memory does not ship libSQL.

## Postgres invocation storage

`@vite-hub/agent/invocations/postgres` exports `postgresAgentInvocationTables({ tablePrefix? })`, the Drizzle tables of the journal on a Postgres Database, and `agentInvocationsPostgresSchema`, the same tables with the default `vitehub_agent_` prefix. A Postgres `tablePrefix` has at most 25 lowercase letters, digits, and underscores, and does not start with a digit; another prefix fails with `AGENT_R0910`. `createDatabaseAgentInvocationStore()` uses these tables when the Database runs on Postgres, with postgres.js, node-postgres, or PGlite. Another Postgres client fails with `AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED`. The store does not create the tables; the Database migrations do. A missing table fails with `AGENT_INVOCATION_POSTGRES_TABLES_MISSING`. Claims expire by the database clock, and each update locks its record row in a transaction. See [Store invocations in a Postgres Database](../../docs/content/docs/agents/invocation-storage.md#store-invocations-in-a-postgres-database).

## D1 invocation storage

`@vite-hub/agent/invocations` exports `createD1AgentInvocationStore({ database })`. Pass a D1 binding or a resolver that returns the current request binding. The store creates its table with idempotent `d1AgentInvocationSchema()` statements on first use of each binding in an isolate. Set `migrate: false` to apply those statements through your own D1 migration tool instead.


D1 batches and conditional writes preserve concurrent journal updates across Workers. Claims use the database clock. Terminal records use the same 30-day and 10,000-record retention defaults as the libSQL store. Both adapters apply the record count on about 1 in `ceil(maxRecords / 100)` creates and terminal transitions, because that limit reads about `maxRecords` rows. The count can exceed the limit by about 1% between runs. Pending and running records are retained. Retention takes an `AgentRetentionPolicy`: `maxAge` is a duration such as `'14d'` or a number of milliseconds, `maxRecords` is a count, and `maxSize` is a size such as `'500MB'`, a number of bytes, or a percent of the volume such as `'30%'`. `false` disables a limit. Only the SQLite store supports `maxSize`, for a local file; it deletes the oldest terminal records until the live data of the file fits. The D1 store rejects it. `invocations.delete(id)` and `invocations.prune({ olderThanMs, dryRun })` remove terminal records on demand in both adapters; `vitehub agent invocations delete|prune` does the same for a SQLite or libSQL journal. `vitehub agent invocations compact` rebuilds a local SQLite journal file with `VACUUM` and sets `auto_vacuum = INCREMENTAL`, so a file created before that mode shrinks to its live data. An update rejects after 32 concurrent write conflicts. Use the journal's `redact` hook to remove sensitive values before any store receives them.

`agentInvocationRerunInput(record)` returns the recorded prompt and Invoker Profile ID of a terminal record when the journal kept the complete prompt and selected profile ID. Pending and running records return `available: false` with the reason `invocation-not-terminal`. Otherwise it returns `available: false` with the reason: `input-not-captured`, `replay-metadata-unavailable`, `input-has-invoker`, `input-has-data`, `input-has-options`, `input-has-context`, `input-has-run-metadata`, `input-has-timeout`, `input-has-abort-signal`, `input-has-dry-run`, `input-prompt-changed`, `input-has-messages`, `input-redacted`, or `input-truncated`. Records without the current replay schema and invocations with a direct invoker or actor identity cannot be replayed. A resolver-derived Invoker without a selected Invoker Profile also returns `input-has-invoker`. A selected profile is resolved again when the new Invocation starts. Structured input, call options, extra context, runtime run metadata, timeouts, cancellation signals, dry-run mode, singular message inputs, and prompts changed by input preparation are not replayed. Redaction of the prompt, input-presence flags, or selected Invoker Profile disables replay. The Console uses it for its rerun action. `invocations.supportsDelete` reports whether the configured store implements deletion.

D1 caps retained observations at 1,000,000 UTF-8 bytes to fit its 2 MB row limit. The adapter checks the complete row, preserves lifecycle fields and appended evidence when it removes excess ordinary observations, and rejects a row that still cannot fit. The resolved observation budget is stored with each record.

See [Agent Invocations](../../docs/content/docs/agents/invocations.md) for binding setup, schema generation, and migration limits.

## Extend an Agent

Use `extends` to make one Agent Definition the default for another:

```ts [server/agents/bot-dev/agent.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import bot from '../bot/agent'

export default defineAgent({
  extends: bot,
  driver: { model: 'gpt-5.6-sol' },
  workspace: {
    store: { driver: 'local', root: '.vitehub/workspaces/bot-dev' },
  },
})
```

The child gets a fresh runtime from the parent's configuration. `name` is not inherited; discovery names each Agent from its own file. Configure separate persistent storage when the Agents must keep separate data. An explicitly shared store or adapter remains shared.

Child configuration overrides parent defaults. Channels, Sources, and Skills merge by key, replacing each matching definition as a whole. Hooks merge by name: when both layers define a hook, the parent's hook runs first, then the child's. Static Capabilities merge by `id`: the child replaces a matching Capability and appends new ones. A child Capability with an `extend(inherited)` hook combines with the matching parent Capability instead. A Capability resolver replaces the inherited list or resolver. Other arrays replace the parent array. A child `driver.launch` replaces the entire inherited launch command or resolver, including `onExit`. If the child omits `launch`, it inherits the parent launch. Changing a Driver kind or store driver replaces that configuration.

Four options compose with the parent, so the child does not restate it:

```ts [server/agents/bot-dev/agent.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import { mcp } from 'vite-hub/agent/capabilities'
import bot from '../bot/agent'

export default defineAgent({
  extends: bot,
  driver: {
    // Receives the parent's instruction document. A string replaces it.
    instructions: { extend: inherited => `${inherited}\n\n## Development\n\nYou run as bot-dev.` },
    // Receives the parent's list. An array replaces it.
    requirements: inherited => [...inherited, 'kubectl'],
  },
  // Adds a server to the parent's mcp() servers. `false` removes an inherited server.
  capabilities: [mcp({ servers: { portal: { connection: 'portal' } } })],
  // Sets the mode of every Source that does not set its own, including inherited Sources.
  workspace: { materialize: 'none' },
})
```

- `driver.instructions: { extend }` gets the parent's instructions as one string and returns the child's complete document. It can append text or edit the inherited text. Without a parent, it receives `''`. When the parent's instructions are static strings, ViteHub applies the function once. When they use a callback or a template, it applies the function for each Invocation, after the parent's document resolves. Template slots such as `{{{ context.customInstructions }}}` and `data.context.*` bindings in the returned document render as usual. A plain function is not an extension: it stays a per-Invocation callback that receives the Invocation context. A colocated `instructions.md` cannot extend the parent's document.
- `driver.requirements` can be a function of the inherited list. Without a parent, it receives `[]`.
- A child `mcp()` merges `servers`, `integrity`, and `toolOverrides` by server name into the parent's `mcp()` Capability. The child's entry for a server wins as a whole, and options that the child leaves unset, such as `unavailableNotice`, are inherited. Set `inherit: false` to replace the parent's `mcp()` Capability.
- `workspace.materialize` is the default [`materialize` mode](https://vitehub.dev/docs/workspace/configure) for every Source in `workspace.sources` that does not set its own. Sources that Capabilities contribute keep their own mode.
Child configuration overrides parent defaults. Channels, Sources, and Skills merge by key, replacing each matching definition as a whole. Hooks merge by name: when both layers define a hook, the parent's hook runs first, then the child's. Static Capabilities merge by `id`: the child replaces a matching Capability and appends new ones. A Capability resolver replaces the inherited list or resolver. Other arrays replace the parent array. A child `driver.launch` replaces the entire inherited launch command or resolver, including `onExit`. If the child omits `launch`, it inherits the parent launch. Changing a Driver kind or store driver replaces that configuration.

`extends` accepts one definition created by `defineAgent()` in the same package instance. It does not discover files in the parent's directory. Build on the parent's instructions with `driver.instructions: { extend }`, or import Markdown with `?raw` and assign a composed string to `driver.instructions`. References such as `@../bot/instructions.md` remain literal text. Share Skills through explicit Sources or a directory link.

A definition that is not discovered, such as one created in a Schedule, uses the colocated Skills of the discovered Agent it extends. It reads them when it runs, so module import order does not matter. Use `agentWithSkills()` to add Skills to such a definition without an Agent folder:

```ts [server/schedules/changelog.ts]
import { agentWithSkills, defineAgent } from 'vite-hub/agent'
import botDev from '../agents/bot-dev/agent'
import changelogSkill from './changelog-skill.md?raw'

const changelogAgent = agentWithSkills(
  defineAgent({ extends: botDev, name: 'changelog' }),
  { 'changelog-writing': changelogSkill },
)
```

Each key is a Skill name, and each value is its `SKILL.md` content. The result keeps the inherited Skills. A Skill with the same name replaces the inherited one.

A discovered child Agent with its own `skills/` folder also keeps the colocated Skills of its parent. A child Skill folder replaces the parent folder with the same name, including its references.

### Presets from a package

Export ordinary `defineAgent()` definitions from a preset package. Consumers import one and pass it as `extends`:

```ts fragment
import { defineAgent } from "@vite-hub/agent"
import { notetaker } from "@example/agents"

export default defineAgent({
  extends: notetaker,
  name: "meeting-notes",
  driver: { model: "gpt-5.6-sol" },
})
```

A preset is an ordinary parent: `extends` applies child overrides and creates a fresh runtime. Importing a preset does not register a global name or load other packages, and the preset name never becomes model instructions.

Preset packages must declare `@vite-hub/agent` as a peer dependency so their definitions share the application's package instance. Package authors must include instruction content and required assets explicitly; selecting a preset does not discover its package directory.

A preset can expose typed options with the same `defineAgent()` function:

```ts
import { codexDriver, defineAgent } from "@vite-hub/agent"

export const notetaker = defineAgent({
  options: { format: "concise" as "concise" | "detailed", labels: ["notes"] },
  configure: ({ format }) => defineAgent({
    driver: codexDriver({ instructions: `Write ${format} notes.` }),
  }),
})
```

Consumers select the definition and override only the options they need:

```ts fragment
const notes = defineAgent({
  extends: notetaker,
  options: { format: "detailed", labels: [] },
  driver: { model: "gpt-5.4" },
})

notes.options.format // "concise" | "detailed"
```

`options` must be a plain record and uses nested defaults. Built-in instance roots are rejected by the types. Custom class roots are rejected at runtime because TypeScript cannot distinguish their structure from plain records with callbacks. Child values replace parent values, including `false`, empty arrays, and callbacks. Arrays never concatenate. Nested values with required methods, including class instances, require complete replacements. Omitted or `undefined` values retain their defaults. Annotate optional fields and literal unions in the defaults to describe the accepted configuration. TypeScript checks options against the selected preset. If options come from untyped input, validate them in `configure`.

`configure` runs synchronously when defining or extending the Agent. Return a normal Agent Definition and keep this callback free of network calls and other side effects. The callback receives its own option copy. Copies of standard built-ins preserve their own property descriptors and nested values. Custom class instances and values such as `WeakMap`, `WeakSet`, and `Error` retain their identity across option copies. Detached buffers and their views retain identity. Resizable or growable buffers and their views also retain identity, preserving resize behavior and fixed-length or length-tracking views. Ordinary Agent overrides apply after the callback and remain in effect through further extensions. An inherited Agent name is cleared on each extension. A configured Agent exposes its resolved `options` for host setup and inspection; these values do not become model instructions automatically.

A folder Agent, such as `server/agents/review/agent.ts`, owns a Workspace only when the `defineAgent()` options that its file exports have a `workspace` key. Discovery reads this key without running the module. Write the key in the exported `defineAgent()` call or in a `const` that the call uses; discovery does not set up a Workspace for a key that it cannot read, such as one in options that a function returns. `workspace: 'shared'` and `workspace: { name: 'shared' }` use a shared Workspace, and `workspace: undefined` declares none. When a Capability, Channel, preset, parent, or `configure` callback adds a Workspace, such as `github({ pullRequest: true })`, also add `workspace: {}`. Without it, the Agent fails with `AGENT_R1037` when it loads. An Agent without a Workspace stays stateless.

Configured presets use the existing layer rules for capabilities, channels, and hooks. A child replaces a capability with the same ID or a channel with the same key. A hook with the same name runs after the preset's hook. Option callbacks are values and are also replaced, never invoked by merging.

Publish the exported definition on npm, import it, and pass it as `extends`. There is no second preset factory or global package loader.

### Build an Agent from another Agent in code

A package that derives a second Agent at runtime, such as the Babysitter worker in `@vite-hub/presets`, uses three functions from `@vite-hub/agent`:

- `agentSettings(agent)` returns the resolved settings of an Agent Definition, with its `extends` layers applied, in a new object. Nested values, such as `driver` or `channels`, still belong to the Agent: replace a field instead of changing it in place, then pass the result to `defineAgent()`.
- `withoutForgeAccess(channel)` returns a copy of a Channel without the GitHub access of `github({ app })`. Use it when the new Agent must not receive the host's GitHub token.
- `activeProviderSandbox(context)` returns the Sandbox that the provider Driver of the current Invocation runs in, or `undefined` when the Driver runs on the host. A Capability uses it to copy files between the host and that Sandbox.

```ts fragment
import { agentSettings, defineAgent, withoutForgeAccess } from '@vite-hub/agent'

const settings = agentSettings(base)
if (!settings) throw new TypeError('Expected an Agent Definition.')
const worker = defineAgent({
  ...settings,
  driver: { ...settings.driver, model: 'worker-model' },
  channels: { github: withoutForgeAccess(settings.channels!.github!) },
})
```

## Observability

Configure observability once with `vitehub({ observability })`. It exports invocation lifecycle events, request failures and diagnostics through evlog. Install `evlog` when you use it. `useObservability()` from `@vite-hub/agent/observability` returns the configured instance. Hosts without `vitehub()` call `installObservability()` from `@vite-hub/agent/observability/host`. `posthog()` from `@vite-hub/agent/observability/posthog` adds PostHog events, Error Tracking and the official evlog log drain through optional dependencies.

`createPapercutReporter()` from `@vite-hub/agent/capabilities` journals reports in persistent Agent Invocations before delivery and replays pending reports after restart. See [observability](../../docs/content/docs/agents/observability.md) for delivery, privacy and shutdown contracts.

GitHub Channels with `activity: true` keep one managed comment per pull request. The comment shows the current run state, including Queued before a session link is ready. A single table lists current and recent session links, status, relative start times, and completed durations. Task checkboxes and the newest available session's final answer appear below; all session answers are collapsed in newest-first order with one link and one paragraph per answer. Full transcripts stay in the linked sessions.

Schedulers can pass `activity.notice` to `publishAgentActivity()` to show a title, optional revision, summary and one optional collapsed detail in the managed comment. Set `notice.updateOnly` to update an existing comment without opening one. Repeating the same visible notice skips the edit.

### Process-owned agents

For a single Node process that discovers background work, `createProcessAgentHost`
from `@vite-hub/agent/process` combines capacity, invocation storage and
recovery, provider-session storage, and a draining reconciler. Its data directory
must belong exclusively to this host. It is not a distributed lease.

```ts fragment
export default await createProcessAgentHost({
  name: 'reviewer',
  dataDir: '.vitehub',
  providerCommand: 'codex',
  capacity: { concurrency: 4 },
  async run(reason, { track }, accepting) {
    const jobs = await discoverWork()
    if (accepting()) track(runJobs(jobs))
  },
})
```

Use the host's `capacity`, `invocations`, and `providerSessionStorePath` in the
Agent Definition. `host.deleteProviderSession(threadId)` deletes the stored
provider sessions of one run thread when no run continues it. `host.health()` reports provider availability and stale records.
`host.wake()` requests discovery after work completes. `host.start()` is idempotent;
`host.close()` stops admission and waits for tracked work.

The host can also live beside an Agent Definition as a named export. Keep the
Agent Definition as the module's default export and select the host in Vite:

```ts
import { processAgentHost } from "@vite-hub/agent/vite"

processAgentHost({ entry: './server/agents/babysitter/agent.ts', exportName: 'host' })
```

`exportName` defaults to `default`. Both startup/shutdown and the drain route use
the selected export; no separate host entry file is required.

For Nitro, add `processAgentHost({ entry: './server/host.ts' })` from
`@vite-hub/agent/vite` to the Vite plugins. The entry exports the host as default.
The plugin starts it with Nitro, registers `host.close()` with ViteHub shutdown,
and serves drain status at `/api/drain`, configurable with `drainRoute`. SIGUSR2
starts a drain. On SIGTERM and SIGINT, ViteHub closes the host with the other
shutdown drains while HTTP stays up, then lets the server close HTTP and exits once.
Use the runtime drain CLI before replacing the process.

### Host inspection routes

Keep host inspection configuration beside an Agent Definition. `agentHostRoutes`
from `vite-hub/agent/vite` generates GET/HEAD routes from named function exports:

```ts
import { agentHostRoutes } from "@vite-hub/agent/vite"

agentHostRoutes({
  entry: './server/agents/support/agent.ts',
  health: 'health',
  workspace: 'workspace',
})
```

The defaults are `/api/health` and
`/_vitehub/api/invocations/:id/workspace`. Each option also accepts
`{ exportName, route }`. Omit an option to omit its route. Workspace exports accept
`(invocationId, path?)` and return a Response.
The default Workspace route also serves Console RPC inspection, so retained GitHub
snapshots remain available after disposable checkouts are removed. A custom route
keeps its own URL and does not replace the default Console inspector.

These are opt-in host routes: the application owns access control, including any
middleware protecting Workspace content. They do not grant Console authorization.

Export `health = createAgentHealth({ name: 'Support', agent: () => agent })` from
`vite-hub/agent/server` for model, admission, invocation workload, and provider
status. Provider inspection uses the definition's credentials and launch target
(including SSH), sends no prompt, and shares Console's cached inspection logic.
Optional `process`, `github`, and `console` inputs add process recovery, GitHub
access and rate limit, and Console delivery diagnostics. `diagnostics(signal)` and
`workload()` add application-specific information. An informational warning can
set `affectsHealth: false`, so an expected rate limit wait does not degrade health.

Reports are cached for five seconds and concurrent reads share one sample.
`maxAgeMs` and `timeoutMs` configure caching and the default 15-second deadline.
A timeout returns a degraded report and prevents overlapping samples until the
original dependency settles. Dependency errors are not copied into public reports.
Health is an operational report and returns HTTP 200 even when degraded; keep
startup readiness and Kubernetes restart policy on their existing probes.

## Host lifecycle and transcript retention

The generated host code creates the Chat and webhook route handlers when the server starts, but the routes module and `chat` load on the first call of a handler. The declared webhook middleware resolves declared paths without them. With libSQL or SQLite Agent State, a persistent server resumes the webhook queues and warms the routes one second after it starts, or at once when a request loads the routes.

For a Nitro host, set `agent.preparation` in `vitehub()` to start Workspace preparation with the server and stop it on shutdown:

```ts fragment
agent: {
  preparation: {
    workspace: "support",
    requireNonEmpty: true,
    retryDelay: "10s",
  },
}
```

The generated `/_vitehub/ready` route supports GET and HEAD, returning 503 until preparation succeeds. `requireNonEmpty` rejects an empty prepared Workspace; it is opt-in. Set `route` to change the readiness path.

With libSQL or SQLite Agent State, the route also exists without `preparation`. At startup, the generated webhook queue plugin calls `handler.warm()` on every Agent's webhook handler. It builds the trigger registrations, resolves the webhook secrets, and connects and migrates webhook State with its queue backend ID, so the first delivery does not wait for this work. The route answers 503 `{ ready: false, status: "warming", agents }` until every Agent is warm, then 200 with `durationMs` for each Agent. A failed warm-up answers 503 with `status: "error"` and `error`, and is tried again every 5 seconds. The preparation route waits for the warm-up too. The process logs `scope: "vitehub.agent.ready"` once. Point a Kubernetes `readinessProbe` at the route. See [Report readiness after warm-up](../../docs/content/docs/agents/process-hosts.md#report-readiness-after-warm-up).

The Nitro plugin that `vitehub({ observability })` generates owns request IDs, drain and error hooks, reporter lifecycle, and shutdown flush. See the [observability guide](https://vitehub.dev/docs/agents/observability) for host drain reuse and background delivery.

Set `transcripts: { retention: "forever" }` in `createLibsqlAgentState()` to preserve Chat transcript rows before startup expiry cleanup and ignore future transcript TTLs. Other state still expires normally. This cannot recover rows already deleted.

Webhook `signature` selects how `secretHeader` is checked, with the names of Webhooks and Channels: unset compares the secret itself, `"bearer"` compares `Bearer <secret>` in constant time and reads `authorization` unless `secretHeader` names another header, `"github"` and `"stripe"` check those providers' formats, `{ type: "stripe", tolerance?: "5m" }` sets the Stripe timestamp age, `{ type: "hmac-sha256", prefix?, encoding?: "hex" | "base64", secretEncoding?: "utf8" | "base64" }` checks `prefix` followed by the HMAC-SHA256 of the raw body, and `{ verify }` runs a custom check. `"github"` is the HMAC signature with `prefix: "sha256="`. A `secretEncoding: "base64"` key that does not decode fails verification. `vitehub channels history` signs its requests with the same signature.

A webhook gets an answer within `ackTimeoutMs` of its arrival, 5000 ms by default. With durable webhook State, the route stores the verified request at `<scope>inbox:<delivery ID or body SHA-256>` before the trigger runs. When admission takes longer, for example while a trigger reads the provider's API, the route answers `202 { accepted: true, deferred: true, ok: true }` and admission continues in the background. The provider then does not get the trigger's own answer, such as `ignored()` or a `Response` that the trigger returns. The row is removed when admission settles. At startup, a persistent server sends each row that did not settle, or that ended in a 5xx, through the route again, with its signature checked again, for at most 3 admissions. Stopping the webhook queue waits up to `VITEHUB_SHUTDOWN_DRAIN_MS` for deferred admissions. Set `ackTimeoutMs: false` to wait for admission. Chat message webhooks always wait. Log events have `scope: "vitehub.channel.delivery"`: `admission.deferred`, `admission.completed`, `admission.failed`, `inbox.replaying`, `inbox.replayed`, and `inbox.dropped`. See [Answer slow webhooks early](../../docs/content/docs/channels/webhooks.md#answer-slow-webhooks-early).

Webhook `secret` is the name of the server variable that holds the secret, such as `secret: "GITHUB_WEBHOOK_SECRET"`, as in Webhooks and Channels. ViteHub reads it from `process.env`, the Cloudflare bindings, or `setEnv()` in tests, for each request. A string that is not a variable name fails with `AGENT_WEBHOOK_SECRET_NAME_INVALID`. `secret` also accepts `false`, a callback, or an object with its own `resolve` method that returns the secret. Resolver objects must define `resolve` directly, for example `{ resolve: () => readSecret() }`. A class can use a `resolve` field. Inherited methods, including class prototype methods, are rejected. Resolvers must return a string, a sealed Server Env secret (`{ unseal() }`), `false` to disable verification, or `undefined`. ViteHub unseals a sealed secret when it verifies the request. Other resolved values fail webhook verification. A `"bearer"` webhook whose `secret` resolves to no secret answers HTTP 500 with an error that names the Channel.

A webhook registration that sets no `secret`, `secretHeader`, or `signature` does not run its trigger: `channelAdapter()` throws `AGENT_R1044`, and the route answers 401. Set `secret: false` to accept unsigned requests on purpose. Chat message webhooks are verified by their Chat SDK adapter.

For an existing external webhook URL, Nitro hosts can route an alias directly to an Agent Channel:

```ts
import { vitehub } from "vite-hub"

vitehub({
  agent: {
    routes: {
      aliases: {
        "/api/github/webhook": { agent: "support", webhook: "github" },
      },
    },
  },
})
```

Aliases use the native webhook handler, retaining the request body and signature headers. The target Channel must be configured on that Agent. Static route collisions fail at build time. Deno and standalone Netlify output do not currently support aliases.

## Forge capability

`forge()` from `@vite-hub/agent/capabilities` gives an Agent repository tools for GitHub, GitLab and Forgejo. Read mode is the default. Write mode adds comments, labels, reviews and checks. Credentials come from Server Env. Repository access is bounded by `repositories` or the triggering pull request context. See [Forge](../../docs/content/docs/agents/capabilities/forge.md) for tools, approval and limits.

## Capability inspection

Capability definitions can declare `inspection: { label, view? }`. Lifecycle hooks publish serializable state with `await context.inspection.set(state)`. The state replaces the previous snapshot for that Capability and Invocation. Views use the typed, read-only JSON Render catalog in `AgentCapabilityInspectionView`; runtime code has no Vue dependency.

MCP records server discovery and tool provenance. Title records generation settings, progress, and its result. The Console's Capabilities tab reads these snapshots without invoking either capability. Other capabilities use the default tools/configuration view. Set the Invocation journal's `configuration` to `"content"` to retain inspection state and views independently of other trace content. Metadata-only capture keeps labels. Existing redaction and observation bounds apply.

See [custom capability inspection](https://vitehub.dev/docs/agents/capabilities/custom#contribute-an-inspection-view) for the catalog and a complete example.


### Instruction templates

An Agent can reserve one place for extending instructions. Define a template in
`driver.instructions` with exactly one `{{{ instructions }}}` marker outside code:

```ts
import { codexDriver, defineAgent } from "@vite-hub/agent"

const base = defineAgent({
  driver: codexDriver({
    instructions: {
      template: "Inspect the request.\n\n{{{ instructions }}}\n\nExplain the result.",
      content: "Use concise language.",
    },
  }),
})

const agent = defineAgent({
  extends: base,
  driver: { instructions: "Check migration safety." },
})
```

The extension replaces the slot content. It does not append instructions or add
headings. Omitted content uses the inherited default. Strings, arrays, and async
instruction resolvers work in both `template` and `content`. Markdown files can
be loaded through the existing instruction resolver or Markdown import path.

To discard the inherited template, use
`instructions: { mode: "replace", value: "A complete instruction document." }`.
A new `{ template, content }` object also replaces the inherited template.
Without a template, extending instructions replaces the inherited document. To add to
the inherited document instead, use `instructions: { extend: inherited => ... }`.

### Process hosts

A preset can attach a long-running Node host to an Agent Definition. Import
`withAgentProcessHost()` from `@vite-hub/agent/process` and return the
definition with a `create(context)` function. ViteHub calls it once per
discovered Agent on the Node server preset, with the Agent name, the definition,
an Agent State extension, and a private data directory.

The Vite plugin finds these Agents at build time from the package manifest. A
package lists each subpath that attaches a process host in `vitehub.agent.processHost`:

```json
{
  "vitehub": {
    "agent": {
      "processHost": ["./babysitter"]
    }
  }
}
```

An Agent module that imports a listed subpath directly or imports its preset
through a relative module gets the generated process host plugin. Unrelated
named exports and type-only imports do not count. `registerAgentProcessHostIntake()`
lets a running host receive verified webhook deliveries for its Agent.

With a ViteHub Database, the generated plugin runs each host on one server at a
time, under the Lease `agent-process-host:<agent>` from `useLeases()`. The Lease
lasts 25 seconds and each server checks it every 5 seconds, so another server
starts the host about 30 seconds after the holder stops. A server that waits
keeps webhook deliveries in Agent State, and the holder hands them to its
intake. `createAgentProcessHosts({ leases })` takes the Lease store. See
[Run one host across servers](../../docs/content/docs/agents/process-hosts.md#run-one-host-across-servers).
[`@vite-hub/presets`](../presets/README.md) uses these primitives for the Babysitter.

### Provider transport preparation

A `launch` resolver can return `prepare({ abortSignal })` with its command. ViteHub awaits this host callback before provider inspection or launch, outside the provider's status-probe deadline. Use it to wait for a transport such as a starting SSH sidecar. Honor `abortSignal` to stop I/O when the caller cancels. Existing command-only launchers need no callback.

### Leftover provider processes

A provider that runs on the host without a Sandbox can start commands that leave its process group, for example with `setsid` or a double fork. Every process of the invocation starts with the `VITEHUB_PROVIDER_PASS` environment variable. On Linux, when the invocation ends, ViteHub stops every process of the same user that still has this invocation's value. A command that clears its environment is not found. A Sandbox stops its own processes when it closes.

### Provider exit evidence

A `launch` resolver can return `onExit({ cwd, abortSignal })` with its command. ViteHub calls this host callback once after the provider and Workspace commands stop, before it restores generated files or deletes the working directory. Auxiliary runs, such as title generation, do not call it. Use it to read the final checkout HEAD and persist evidence in host-owned state. The callback also runs after a failed or cancelled turn when shutdown completes. Cancellation can return before this deferred cleanup finishes. Its signal has a separate teardown deadline; stop all I/O when it aborts. Callback errors fail cleanup without preventing directory removal.

The callback is skipped when provider shutdown fails or exceeds the cleanup deadline, and during provider inspection. Missing evidence must remain unknown. This callback does not verify model claims, grant push authority, or make closure state durable across host crashes. Validate the checkout in host code and persist the result before returning when durability is required.

### Child Agents in a Workflow

Inside a Workflow on OpenWorkflow or Cloudflare, call `await runAgentStep(step, "review", reviewer, { prompt })`. The parent stores the child's JSON output and text. Keep the step order stable. Name the child or pass a unique `version` for an anonymous Agent. Bump it when the same name refers to different behavior. Use JSON input. A change to the child, version, input or wait settings rejects a saved result. Start a new run for a changed step. A replay reuses a completed child. The default allows one attempt. Before the first attempt the parent saves a unique delivery key. Use `input.context.workflowIdempotencyKey` as the idempotency key for an external write. Add a distinct suffix for each write in the same child. A retry reuses this key even when the worker stopped before saving the result. The receiving service must deduplicate writes. Only pass results you can store in Workflow history.

Vercel compiles direct calls to `step.do()`. Use a literal step with `runAgent()` there and throw the returned error so the Workflow does not save it as a success.

Pass a fifth argument to bound child attempts. For example, `{ timeout: "2 minutes", retries: { limit: 2, delay: "5 seconds", backoff: "exponential" } }` allows three attempts in total. The Driver receives the attempt signal. Custom Drivers must stop when it aborts. Enable retries only for work that can safely repeat.

Use `{ delay: "2 days", waitForEvent: { type: "ready", timeout: "1 hour" } }` to sleep and then wait before starting the child. Either option can stand alone. The parent Workflow holds the wait and frees the worker. Send the event to the parent with `useWorkflow(name).sendEvent(id, { type: "ready", payload })`. The child receives the event in `input.context.workflowEvent`. Validate its payload before use. On event timeout, `runAgentStep` returns `null` and skips the child. The child's own timeout starts after the wait. Cancelling the input signal stops the local wait. Cancel the parent Workflow to stop a wait already stored on the host.

For a provider retry test, build and run an isolated Vite playground with KV and `VITEHUB_AGENT_RETRY_TEST=1`. Without it the hosted build leaves out the probe's Workflow and queue. Leave `VITEHUB_CLOUDFLARE_WORKFLOW_NAME` unset, because a Workflow name override needs a single Workflow. Set `VITEHUB_LIVE_<DRIVER>_PLAYGROUND` to its URL, using `CLOUDFLARE`, `OPENWORKFLOW`, `VERCEL`, or `NETLIFY`. Run `vp test test/live-provider-retry.test.ts` from the Agent package. The test deliberately fails the first delivery. Cloudflare and OpenWorkflow retry a Workflow step. Vercel and Netlify redeliver a queue message.

### Netlify Agent turns

Enable Queue with Netlify Async Workloads, set `agent.invocations: false` on the host and configure a shared Invocation store on each discovered Agent. Install `@vite-hub/workflow` for the turn runtime. Leave Workflow unset to use Async Workloads for background turns. An explicit Workflow provider takes precedence.

The queue delivers the turn and a delayed expiry check. The journal guards duplicate deliveries. Enable `stepLog` to continue supported model turns after an interruption. Agents with a local store run inline.

Set the same `VITEHUB_SECRET` on all queue producers and consumers before enabling queued Agent turns on Netlify or Vercel. Keep that key available until outstanding deliveries finish. New turns seal the input, attachments, request URL, runtime configuration and claim token together. Routing IDs and expiry metadata stay visible. Drain plaintext deliveries before upgrading. Workers reject unsealed messages, including expiry checks. Sealing increases message size, so allow room under the provider limit.

### Inspect a replay

Run `vitehub agent invocations get <id>` or open the Session details in Console. Events under `agent.replay.*` identify resumed turns, reused model replies, tool repairs, tool results, safe retries and blocked calls. A missing or incomplete log can stop recovery. The journal stores these events without inputs or outputs. Observation limits and redaction also apply to replay history.
