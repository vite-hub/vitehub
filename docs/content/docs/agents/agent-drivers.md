---
title: Agent Drivers
description: Run an Agent with an AI SDK model, Codex, Claude Code, Gemini CLI, OpenCode, another coding agent CLI, or your own function.
seo.title: "Agent Drivers: Codex, Claude Code, AI SDK"
navigation.order: 11
navigation.group: Define
icon: i-lucide-cpu
navigation.kind: Guide
---

A Driver is the part of an Agent that runs each Invocation (one request to the Agent). Every Agent selects one Driver. Pick the Driver that matches your task and hosting target.

| Driver | Config in `driver` | Hosts | Use it when |
| --- | --- | --- | --- |
| [Model-backed](#use-a-model-backed-driver) | `{ model }` | All hosts | ViteHub calls an AI SDK model and runs tools from your Capabilities. |
| [Custom run](#use-a-custom-run-driver) | `{ run }` | All hosts | Your own TypeScript function produces the result with no model loop. |
| [Ask](#use-an-ask-driver) | `{ ask }` | All hosts | A fast decision model answers a fixed set of typed questions. |
| [External](#use-an-external-driver) | `'external'` | Any host (imports only) | A tool outside your app runs the Agent, and your app keeps its definition and journal. |
| [Provider-backed](#use-a-provider-backed-driver) | `codexDriver()`, `claudeCodeDriver()`, or another [harness Driver](#harness-drivers) | Node.js only | A coding agent CLI runs its own loop, tools, approvals, and session. |

For complete production setup with routes, credentials, and deployment, read [Run the Claude Agent SDK in production](/docs/agents/claude-agent-sdk) and [Run the Codex SDK in production](/docs/agents/codex-sdk).

## Use a model-backed Driver

Use a model-backed Driver for support answers, classification, extraction, structured output, and bounded tool loops.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: 'Answer support requests from inspected evidence.',
    execution: {
      callSettings: { temperature: 0.2 },
      stepLimit: 8,
    },
  },
})
```

Model strings call AI Gateway with `AI_GATEWAY_API_KEY` from the host process or Cloudflare Server Env. Pass `{ id, apiKey }` to give one Agent its own key.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

const apiKey = process.env.SUPPORT_AI_GATEWAY_API_KEY
if (!apiKey) throw new Error('SUPPORT_AI_GATEWAY_API_KEY is required')

export default defineAgent({
  driver: {
    model: { id: 'zai/glm-5v-turbo', apiKey },
  },
})
```

`model` also accepts an AI SDK model instance or a callback that selects the model per Invocation. Use callbacks and instrumentation for routing and call settings, and put authorization in Access or a Capability policy.

### Model options

| Option | Purpose |
| --- | --- |
| `model` | Required model ID, `{ id, apiKey }`, AI SDK model, or callback. With `gateway`, pass a model ID. |
| `gateway` | `chatgpt()` runs the model on a [ChatGPT plan](/docs/connections/chatgpt#use-a-model-backed-driver). For another gateway, use `model: languageModel(gateway, id)`. |
| `instructions` | String, string array, or callback parts. Defaults to an adjacent `instructions.md` file when present. |
| `maxRetries` | Retry count for model calls. Do not also set `execution.callSettings.maxRetries`. |
| `execution.callSettings` | Provider and AI SDK call settings. |
| `execution.stepLimit` | Maximum tool-loop steps. Defaults to `20`. |
| `execution.instrumentation` | Wraps the model or overrides call settings per Invocation. |
| `execution.workspaceFallback` | Writes an answer from Workspace evidence when a run has tool results but no text. |

### Run on the AI emulator

Model-backed Agents can run with no AI key in development and tests. ViteHub routes each model request to the [AI emulator](/docs/gateways/configure#ai-emulator), which replies from rules that you define, without changing Agent files.

Install the two optional packages first.

```bash pm
pnpm add -D @emulators/core@0.14.0 @emulators/ai@0.14.0
```

Set `agent.models.emulate` to start the emulator automatically with `vite dev`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    agent: {
      models: {
        emulate: {
          rules: [{ id: 'greet', match: { textContains: 'hello' }, reply: [{ type: 'text', text: 'Hello from the seeded rule.' }] }],
        },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    agent: {
      models: {
        emulate: {
          rules: [{ id: 'greet', match: { textContains: 'hello' }, reply: [{ type: 'text', text: 'Hello from the seeded rule.' }] }],
        },
      },
    },
  })],
})
```
:::
::

`vite dev` prints the emulator URL once, and a model Agent such as `driver: { model: 'openai/gpt-5.1' }` in `server/agents/greeter.ts` replies from the matching rule.

```sh
[vitehub] AI emulator: http://127.0.0.1:35207. Agent models answer from its rules with no AI key (VITEHUB_MODELS=emulate). Open the URL to see the calls.
```

```sh
pnpm vitehub agent dev --agent greeter --prompt 'hello there'
Hello from the seeded rule.
```

To run the emulator manually instead, start it and set `VITEHUB_MODELS=emulate`.

```sh
npx emulate@0.14.0 start --service ai --port 4014
VITEHUB_MODELS=emulate vite dev
```

`VITEHUB_EMULATE_URL` overrides the default URL (`http://localhost:4014`). `emulate: true` uses the emulator's default replies, and a seed object accepts `rules`, `strict`, `timing`, `random`, and `models` (see the [rule reference](https://emulate.dev/docs/ai)).

Run `vitehub agent emulator` to inspect active rules, remaining budgets, and recent calls. Add `--json` to print the raw `/_ai/rules` and `/_ai/calls` responses with the URL.

```txt [Output]
AI emulator: http://127.0.0.1:45155
Strict: no, a request that no rule matches gets a default reply

Rules: 2
  ID       Left       Answer
  greet    2 of 3     reply
  weather  unlimited  reply

Calls: 3
  #  Time      Model           Format            Status  Rule
  1  11:45:04  openai/gpt-5.1  openai-responses  200     greet
  2  11:45:05  openai/gpt-5.1  openai-responses  200     weather
  3  11:45:06  openai/gpt-5.1  openai-responses  200     default (echo)
```

::details{summary="Emulator lifecycle, Driver support, tool limits, and error codes"}
- The plugin starts the emulator on a free loopback port, sets `VITEHUB_MODELS=emulate` and `VITEHUB_EMULATE_URL` in Server Env (and as Wrangler vars on the Cloudflare `miniflare` dev runner), and validates the seed at startup.
- Restarting `vite dev` keeps the same URL and replaces changed rules and the `POST /_ai/reset` seed. Stopping `vite dev` stops the emulator and restores both variables.
- Different apps sharing one Node.js dev process must use the same `emulate` setting, or fail with `AGENT_EMULATOR_DEV_APPS_CONFLICT`.
- `vite build`, `vite preview`, and config-only commands such as `vitehub env list` never start the emulator, and production builds contain no `@emulators/*` import.
- Missing packages fail with `AGENT_EMULATOR_PACKAGES_MISSING`, and invalid rules fail with `AGENT_EMULATOR_RULES_INVALID`. `emulateModels()` uses the same codes.
- Model IDs keep their ID and select their API by prefix. `openai/*` uses OpenAI Responses (needs `@ai-sdk/openai`), `anthropic/*` uses Anthropic Messages (needs `@ai-sdk/anthropic`), and other IDs use Chat Completions (needs `@ai-sdk/openai-compatible`). `languageModel(gateway, id, { api })` keeps its API, `chatgpt()` uses OpenAI Responses, and Capability models such as `title()` also route to the emulator.
- ViteHub reads no API key and no ChatGPT grant while `VITEHUB_MODELS=emulate` is active. Production builds or `NODE_ENV=production` fail with `AGENT_MODELS_EMULATE_IN_PRODUCTION`. Any value other than `emulate` fails with `AGENT_MODELS_INVALID`.
- Custom AI SDK provider models such as `createOpenAI()` fail with `AGENT_MODELS_EMULATE_MODEL_UNSUPPORTED`. Ask Drivers fail with `AGENT_MODELS_EMULATE_ASK_UNSUPPORTED`. ViteHub fails before reading credentials or calling a real provider.
- A Codex Driver with no Capability tools runs against the emulator with a fresh Codex Home per Invocation (including through `driver.launch`), so follow-up runs replay conversation history. Web search, multi-agent, goals, apps, plugins, and MCP servers stay off, and emulator overrides come after `providerSettings.launchArgs` and `VITEHUB_CODEX_LAUNCH_ARGS`. ViteHub supplies a model catalog without the model ID so Codex uses function tools and shell edits instead of its freeform `apply_patch` tool.
- A Codex Driver with Capability tools fails with `AGENT_MODELS_EMULATE_CODEX_TOOLS_UNSUPPORTED` because the emulator rejects `namespace` tools. A Codex Driver with `sandbox` fails with `AGENT_MODELS_EMULATE_SANDBOX_UNSUPPORTED`. Claude Code fails with `AGENT_MODELS_EMULATE_CLAUDE_CODE_UNSUPPORTED` because the emulator rejects its `system` turns.
- Hosted provider tools from Capabilities, `runAgent(..., { tools })`, or `prepareCall` are dropped because the emulator rejects them. `webSearch({ mode: 'model' })` drops `web_search` and logs `agent.diagnostic.warning` with `AGENT_MODELS_EMULATE_PROVIDER_TOOL_DROPPED`, while `webSearch({ mode: 'tool' })` keeps its tools. The same applies to `languageModel(emulate(), id)`.
- A tool choice that only a dropped tool could satisfy, such as `{ type: 'tool', toolName: 'web_search' }` or `'required'` with no remaining tools, relaxes to `'auto'` and logs `AGENT_MODELS_EMULATE_TOOL_CHOICE_RELAXED`.
- Agent inspection and Invocation records show `gateway: "emulate"`, and `vitehub agent get` shows the emulator URL. Provider status skips sign-in checks, reports `emulated: { url }` for supported Drivers, and reports the failure code for unsupported Drivers.
::

## Use a custom run Driver

Use `driver.run` when your own TypeScript code computes the result without a model loop.

```ts [server/agents/router.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: {
    run({ prompt, invoker }) {
      return { text: `Accepted ${invoker.id}: ${prompt ?? ''}` }
    },
  },
})
```

When a caller passes a string `prompt`, the callback receives it directly. Otherwise it receives the text of the prepared user message identified by `run.messageId`, or the latest prepared user message if that ID does not match. If the selected message has no text, `prompt` is `undefined`. The callback also receives prepared input, messages, tools, Workspace access, invocation context, and `invoker`. Your callback can call a model internally, and ViteHub treats that call and its usage as application-owned.

ViteHub cannot forcibly stop a `driver.run` callback. When an Invocation is cancelled, `input.abortSignal` aborts and cancellation reports `notEnforcedBy: 'run'`. Forward `input.abortSignal` to your I/O or throw `input.abortSignal.reason` to stop work. Model and provider Drivers stop automatically on cancel. See [Cancel an invocation](/docs/agents/invocations#cancel-an-invocation).

Read [Instructions](/docs/agents/instructions) for model-facing behavior and [Workspace context](/docs/agents/workspace-context) for files and writeback.

## Use an ask Driver

Use `driver.ask` when an Agent only needs to answer a fixed set of typed questions, such as a label, boolean check, or score. It runs no chat model, tools, or instructions. It sends questions to [TypeSafe Jev](https://typesafe.ai) through the `advocaat` client in fixed-order sequential batches when a single request is too large. For each question, the shared state, the question, and request overhead must fit under 30,000 bytes or the Invocation fails. An empty question map skips Jev.

Install the optional peer dependency first.

```sh
pnpm add advocaat
```

By default, `driver.ask` calls the [`typesafe()` AI gateway](/docs/gateways) with `TYPESAFE_API_KEY`. Set `gateway` to route through Vercel or Cloudflare AI Gateway instead.

```ts [server/agents/labeller.ts]
import { defineAgent } from 'vite-hub/agent'
import { ask } from 'vite-hub/gateways'
import { cloudflare } from 'vite-hub/gateways'

export default defineAgent({
  driver: {
    ask: { spam: ask.if('Is it spam?') },
    // Reads TYPESAFE_API_KEY, CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_AI_GATEWAY_ID.
    gateway: cloudflare(),
  },
})
```

Define questions with `ask` builders so `result.output` is inferred automatically with no extra schema or parsing.

```ts [server/agents/email-labeller.ts]
import { defineAgent } from 'vite-hub/agent'
import { ask } from 'vite-hub/gateways'

export default defineAgent({
  driver: {
    ask: {
      label: ask.choice('Which Gmail label fits this email?', {
        invoice: 'Bills, receipts, and payment requests.',
        none: 'No label clearly fits.',
      }),
      urgent: ask.if('Does the email need action today?'),
    },
  },
})
```

Call the Agent with `runAgent()` and read `result.output`.

```ts [server/lib/label-invoice.ts]
import { runAgent } from 'vite-hub/agent'
import labeller from '../agents/email-labeller'

export async function labelInvoice() {
  const [error, result] = await runAgent(labeller, { prompt: 'Invoice 42' })
  if (error) throw error
  const answers = result.output
  if (!answers) throw new Error('Expected labeller output')
  answers.label.choice // 'invoice' | 'none'
  answers.urgent // boolean
  return answers
}
```

Jev reads Invocation `data` when set, else `prompt`, else the latest user message. Pass a function to `driver.ask` to build questions per Invocation using the same context as `driver.run`. This example loads labels from Server Env.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      server: {
        labeller: { labels: env({ default: 'invoice,receipt,none' }) },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        labeller: { labels: env({ default: 'invoice,receipt,none' }) },
      },
    },
  })],
})
```
:::
::

```ts [server/agents/labeller.ts]
import { useServerEnv } from 'vite-hub/env'
import { defineAgent } from 'vite-hub/agent'
import { ask } from 'vite-hub/gateways'

export default defineAgent({
  driver: {
    ask: () => {
      const labels = useServerEnv().labeller.labels.split(',')
      return {
        label: ask.choice('Which label fits?', Object.fromEntries(labels.map(label => [label, null]))),
      }
    },
  },
})
```

### Question builders

| Builder | Answer |
| --- | --- |
| `ask.choice(instructions, criteria)` | `{ choice, confidence, probabilities }`. `criteria` maps labels to descriptions or lists 2 to 255 labels. |
| `ask.switch(instructions, criteria)` | Selected label string only. |
| `ask.score(instructions, levels)` | `{ score, ratio, confidence, legend, probabilities }` for 2 to 10 ordered levels. |
| `ask.chance(instructions, criteria?)` | `{ chance }`, the probability of yes. |
| `ask.if(instructions, { threshold? })` | `true` when the probability of yes is above `threshold` (between `0` and `1`, default `0.5`). |

State, instructions, and criteria accept JSON. Root numbers and booleans convert to text for the `advocaat` Entry contract while nested values stay native, and score legends keep level descriptions.

`driver.ask` accepts only `ask`, `capacity`, and `gateway`. A gateway that does not support Jev, such as `cliproxy()`, fails at definition time with `AGENT_R1013`. The gateway retries transient failures. A missing `advocaat` package or a missing or rejected key fails the Invocation with a `GATEWAYS_` error code. See [AI gateway errors](/docs/gateways/limits-and-errors#errors).

The Console and `vitehub agent get` report the Driver kind as `ask`.

::details{summary="Ask Driver trace observations and usage records"}
Each question is recorded as a trace step, carrying `tool.id` (`ask:<key>`), `ask.key`, `ask.type`, `ask.batch.index`, `ask.batch.count`, and `ask.batch.size`.

| Observation | Attributes |
| --- | --- |
| `agent.tool.start` | `tool.input` holds the question sent to Jev |
| `agent.tool.finish` | `tool.output` holds the answer, plus `ask.answer`, `ask.probabilities`, `ask.confidence`, `ask.model`, and `tool.durationMs` |
| `agent.tool.error` | `tool.error`, `error.status`, and `error.requestId` for each question in a failed request |
| `agent.usage.recorded` | One per Jev request with `usage.model`, `usage.inputTokens`, `usage.outputTokens`, `usage.totalTokens`, and `ask.durationMs` |

Each Jev request records one usage call (`model`, `provider`, `usage`). `event.invocation.usage` in `agent:finish` and `usage.record` on `agent.invocation.finish` sum tokens and name the model when all requests share it. Add [`usage({ pricing })`](/docs/agents/capabilities/usage) to compute cost in the Console table.

`agent.invocation.start` records the shared state in `input.data` (or the prompt), and `agent.invocation.finish` records answers in `result.output`. Metadata-only journals keep `tool.input`, `tool.output`, `input.data`, and `result.output` only when `metadataContent` lists them, as the Console journal does. No credentials or request headers are stored.
::

## Use an external Driver

Use `driver: 'external'` when Codex, Claude Code, or another tool runs outside your app, such as on a laptop or CI runner. Your app still owns the Agent's description, Workspace, and Invocation journal so the Console displays the Agent and its imported runs.

```ts [server/agents/coding-agent.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  description: 'Codex or Claude Code, building Nuxt projects from a product spec.',
  workspace: 'meetups',
  driver: 'external',
})
```

Import completed runs into the journal with [`importAgentSession()`](/docs/agents/invocations#import-a-session-that-ran-elsewhere). Because an external Agent has no runtime, `runAgent()`, `streamAgent()`, and `startAgentInvocation()` fail with `AGENT_EXTERNAL_DRIVER_RUN` before writing a record, and setting `runtime` fails with `AGENT_EXTERNAL_DRIVER_RUNTIME`. ViteHub creates no Workflow for it, so a Workflow can share its name. Workspace commands such as `vitehub agent dev --agent coding-agent "!pnpm test"` still run because they do not start the Driver.

## Use a provider-backed Driver

Provider-backed Drivers run a coding agent CLI such as Codex, Claude Code, Gemini CLI, or OpenCode through [ai-harnesses](https://github.com/onmax/ai-harnesses). ViteHub still owns Agents, Capabilities, Workspaces, Invocations, lifecycle events, and session cursor upgrades from SQLite.

Install only the provider packages your app uses.

```sh
pnpm add @openai/codex@0.169.0
pnpm add @anthropic-ai/claude-agent-sdk@0.3.326
```

This section covers Codex and Claude Code, which support every provider option below. For Gemini CLI, Antigravity, OpenCode, Pi, Kimi Code, Cursor, and other CLIs, see [Harness Drivers](#harness-drivers).

To use a signed-in user's ChatGPT Plus or Pro plan, configure a [ChatGPT Connection](/docs/connections/chatgpt) and set `driver: codexDriver({ gateway: chatgpt() })` with `chatgpt` from `vite-hub/gateways`. The CLI handles sign-in and Connections manages registration and refresh without falling back to an API key. Codex requires a POSIX Node.js host, while `driver: { model: 'gpt-5.5', gateway: chatgpt() }` uses the same grant on any host including Cloudflare Workers.

To pass a Codex `auth.json` secret from Server Env, declare the variable in your framework config and read it from `driver.credentials`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      server: {
        codexAuthJson: env({ secret: true, source: env.source('CODEX_AUTH_JSON') }),
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        codexAuthJson: env({ secret: true, source: env.source('CODEX_AUTH_JSON') }),
      },
    },
  })],
})
```
:::
::

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { loadServerEnv } from 'vite-hub/env'

export default defineAgent({
  driver: codexDriver({
    credentialProfile: 'review',
    credentials: async ({ abortSignal }) => (await loadServerEnv(undefined, { signal: abortSignal })).codexAuthJson,
    instructions: 'Review the exact pull request head before changing code.',
    model: 'gpt-5.5',
    permissions: 'ask',
    reasoningEffort: 'high',
    reasoningSummary: 'detailed',
  }),
  workspace: { mode: 'write' },
})
```

### Give Codex its credentials

`credentials` accepts a Codex `auth.json` string, a sealed Server Env value, or a per-Invocation resolver so Kubernetes secrets or an [Env provider](/docs/env/server-api#read-external-env-storage) can supply auth without startup files. ViteHub verifies that the value is a JSON object and writes it to a `0600` file inside a `0700` Codex Home directory.

::warning
Written credentials need a POSIX host. ViteHub rejects them on Windows, where these file modes cannot guarantee owner-only access. The value never enters the provider environment or inspection output.
::

`credentialProfile` names one persistent Codex Home at `.vitehub/data/codex/<credentialProfile>` that Drivers in the same process share one at a time. Codex can refresh `auth.json` there. ViteHub fingerprints the last resolver value, keeping the refreshed file while the seed stays the same and replacing it on the next Invocation when the source rotates. Without `credentialProfile`, each Invocation gets a temporary Home that ViteHub deletes when Codex stops.

::warning
The profile is a full Codex Home. Treat its auth, config, sessions, and logs as sensitive. Only one ViteHub process may write a profile volume, so in Kubernetes give each replica its own persistent volume. ViteHub does not write refreshed credentials back to the Env provider.
::

### Run Codex in isolation for evals

By default, Codex reads the host Codex Home (`CODEX_HOME` or `~/.codex`), inheriting the host user's config, sign-in, MCP servers, plugins, and Skills. Set `isolated: true` to run evals without host user settings.

```ts [server/agents/eval/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { cliproxy } from 'vite-hub/gateways'

export default defineAgent({
  driver: codexDriver({
    gateway: cliproxy(),
    isolated: true,
    model: 'gpt-5.5',
    permissions: 'allow-edits-unattended',
    reasoningEffort: 'high',
  }),
})
```

- Each Invocation gets an empty `HOME` and Codex Home that ViteHub deletes when Codex stops. Host Codex config and `~/.agents/skills` do not load by default, though system and project settings can still apply. With `credentials`, the credentials Home is the Codex Home.
- Plugins, remote plugins, apps, browser use, computer use, image generation, and bundled Skills are turned off. `driver.env.HOME`, `driver.env.CODEX_HOME`, and `providerSettings.homePath` still apply.
- Local isolated runs are not supported on Windows because Codex still reads user Skills from the Windows account profile.
- Authenticate with `gateway` or `credentials` because no host sign-in is present.
- Set `permissions: 'allow-edits-unattended'` so runs do not hang waiting for approval. In unattended mode, Codex calls Capability tools (including `mcp({ servers })`) without prompting unless a Capability policy requires approval.
- Pass `timeout` to `runAgent()` because the Driver has no default timeout.

In a [Sandbox](#run-a-provider-driver-in-a-sandbox), the provider already has a Sandbox Home, so `isolated` only disables those Codex features.

### Host requirements

Provider Drivers require a local Node.js host whose process has access to credentials.

- ViteHub resolves an installed `@openai/codex` or `@anthropic-ai/claude-agent-sdk` directly without copy scripts and never downloads provider packages at build or startup.
- Self-hosted Node builds on macOS and Linux copy only the build host's native optional package (including the Linux libc variant) into `.output/server/node_modules`, so build on the same host type you deploy to.
- Without the Codex package, ViteHub uses `codex` from `PATH`. Claude Code uses the Agent SDK binary or the host `claude` command.
- Provider Workspaces require a POSIX host.

Each Invocation runs in a temporary working directory with Workspace files, Codex instructions or a Claude prompt file, and Capability tools over a private loopback MCP server. Only successful write-mode runs commit changes through Workspace rules.

### Resume threads after a restart

Provider cursors resume threads in memory while the process stays up. Set `sessionStorePath` to store cursors in a local SQLite file across restarts.

- With `credentials`, also set `credentialProfile` because ViteHub deletes a temporary Codex Home after each run.
- Relative paths resolve from the process working directory. Use one file per provider Agent on one persistent host, because the store does not coordinate two workers on the same thread.
- Chat cursors stay isolated by origin, invoker, and Chat Session so a new session never inherits old context.
- The store saves the cursor of a turn when the turn starts. When the host stops during that turn, the [retry of the Chat message](/docs/agents/process-hosts#drain-agent-work-on-stop-signals) continues in the same provider thread, so the provider keeps the work it did before the stop. Any other message after a turn that did not end starts a new thread with the full history.
- If the provider cannot resume (for example, after its session files are deleted), ViteHub replays the full history into a new thread and records `agent.provider.session.resume-failed`.
- Cursors record the provider ID. Moving a thread to another provider, such as through a [Channel `driver`](/docs/channels/agent-channels#run-one-channel-with-its-own-driver), starts a new session with the full history.

### Keep the session log

Every [harness Driver](#harness-drivers) writes an NDJSON event log with one `meta` line followed by runtime events through the end of each turn. By default, ViteHub removes this log with the Invocation's temporary directory. Set `sessionLog` to a path or per-Invocation resolver to retain it. ViteHub resolves the path once, creates parent directories and an owner-only file when needed, appends without changing existing permissions, and never deletes a retained log.

```ts [server/agents/review/agent.ts]
import { defineAgent, opencodeDriver } from 'vite-hub/agent'
import { cliproxy } from 'vite-hub/gateways'

export default defineAgent({
  driver: opencodeDriver({
    gateway: cliproxy(),
    model: 'claude-haiku-5-5',
    permissions: 'allow-all',
    sessionLog: () => `.data/sessions/${crypto.randomUUID()}.ndjson`,
  }),
})
```

Read the retained path from `result.sessionLog` after the Invocation ends. This log is a provider runtime log, not a native Codex or Claude Code session file.

```ts [server/lib/review.ts]
import { runAgent } from 'vite-hub/agent'
import review from '../agents/review/agent'

export async function reviewSessionLog() {
  const [error, result] = await runAgent(review, { prompt: 'Write hello.txt' })
  if (error) throw error
  return result.sessionLog
}
```

- Relative paths resolve from the process working directory.
- Retained logs include Channel follow-up turns, and exclude title and progress summary runs.
- Use one unique file per Invocation so concurrent runs do not append to the same file.
- Pass the file text to [`readAgentSession()`](/docs/agents/invocations#import-a-session-that-ran-elsewhere) to import the log as an Agent session.

### Set the environment and wrap the launch

Use `env` for per-Invocation short-lived credentials, and use `launch` to start the provider through your own wrapper such as a remote execution CLI.

```ts [server/agents/review/agent.ts] fragment
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: codexDriver({
    env: async ({ abortSignal }) => ({
      SANDBOX_TOKEN: await issueSandboxToken({ signal: abortSignal }),
    }),
    launch: ({ command }) => ({
      args: ['exec', '--', command],
      command: 'sandboxctl',
    }),
    permissions: 'allow-all',
  }),
})
```

ViteHub resolves `env` once, then calls `launch` with the environment, `command` (the executable to start), `providerCommand` (the original provider executable), the working directory, and an abort signal. Build wrapper arguments from `command` and pick a runner from `providerCommand`. They are equal during Invocations. The wrapper receives its own arguments followed by the provider arguments. ViteHub creates an owner-only temporary launcher outside the Workspace and removes it when the provider stops.

With `launch`, a custom `PATH` in `env`, a `toolchain`, or the managed browser, Codex runs shell commands without a login shell (`allow_login_shell=false`) so login profiles like `/etc/profile` do not overwrite `PATH` and hide commands such as `apply_patch`.

When Codex runs unattended with Agent tools, it calls them through the `vitehub-invocation` MCP server (separate from the Console's `vitehub` MCP server). ViteHub generates `VITEHUB_MCP_BEARER_TOKEN` per Invocation and lists it in `requiredEnvironment`. Do not set it in `env`.

Launch wrappers require a POSIX host and only wrap process startup. Your app owns authorization, remote isolation, and wrapper credentials. Inspection shows whether `env` and `launch` are static or dynamic without resolving them.

### Provider exit evidence

Return `onExit({ cwd, abortSignal })` from a `launch` resolver when your host needs to inspect the final checkout (for example, to record `HEAD`) after the provider stops. ViteHub runs `onExit` once after the provider and Workspace commands exit, before restoring generated files or deleting the working directory. Title generation and other auxiliary runs skip it.

`onExit` also runs after a failed or cancelled turn once shutdown finishes, though a cancel call can return before shutdown completes. Stop all I/O when its `abortSignal` aborts at the teardown deadline. Throwing fails cleanup, while the temporary directory is still deleted. ViteHub skips `onExit` when shutdown fails, passes its deadline, or during inspection, so treat missing evidence as unknown.

::warning
The callback does not verify model claims, grant push authority, or survive a host crash. For durability, validate the checkout in host code and save the result before returning.
::

### Check the commands the provider needs

Set `requirements` to the shell commands the provider needs, such as `['git', 'gh', 'unzip', 'apply_patch']`. `agent.status()` checks them where the Driver runs using `command -v` (or `where.exe` on local Windows). Missing commands mark the status `unavailable` and appear in `status.missingCommands` and `status.reason`. Invocations do not repeat the check.

With `launch`, `requirements` needs a resolver. Status inspection calls it once with `command: 'sh'` and probes the commands inside that shell before starting the provider. A probe can invoke the launcher more than once, and readiness stays unknown if the launcher does not report check results.

Route by `providerCommand` in your resolver because `command` is `sh` during the readiness probe.

```ts fragment
launch: ({ command, providerCommand }) => ({
  args: ['exec', '--', command],
  command: selectRunnerForProvider(providerCommand),
})
```

### Route model requests through a gateway

Set `gateway` to route provider model requests through an LLM proxy. Presets from `vite-hub/gateways` read their URL and key from Server Env.

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { cliproxy } from 'vite-hub/gateways'

export default defineAgent({
  driver: codexDriver({
    model: 'gpt-5.5',
    // Reads CLIPROXY_URL and CLIPROXY_API_KEY.
    gateway: cliproxy(),
  }),
})
```

See [AI gateways](/docs/gateways) for every preset, its variables, and `defineAiGateway()`, and [routes for each harness](/docs/gateways/agents#routes-for-each-harness) for route mappings. A gateway missing a base URL for the selected Driver fails at definition time with `AGENT_R0976`.

A gateway changes the destination, not the wire protocol. `model` must be an ID the gateway accepts, and OpenCode, Pi, and Kimi Code require `model` with a gateway or fail with `AGENT_R0976`.

| Harness | Wire protocol | How ViteHub configures the gateway |
| --- | --- | --- |
| Codex | OpenAI Responses | Adds a `vitehub` provider via `-c` overrides (`base_url`, `wire_api = "responses"`, `stream_max_retries = 10` for ~3.5 minutes of backoff vs ~6 seconds at default 5, `env_key`, `env_http_headers`). Stores secrets in `VITEHUB_GATEWAY_API_KEY` and `VITEHUB_GATEWAY_HEADER_<n>` and overrides `providerSettings.launchArgs`. |
| Claude Code | Anthropic Messages | Sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`, and the key in `ANTHROPIC_AUTH_TOKEN` (bearer) or `ANTHROPIC_API_KEY` (x-api-key) while clearing the other. |
| OpenCode | Chat Completions | Writes a `vitehub` provider in `OPENCODE_CONFIG_CONTENT` using `@ai-sdk/openai-compatible`, the route URL, model `vitehub/<model>`, and `{env:VITEHUB_GATEWAY_API_KEY}`. Must run its own server, so `providerSettings.serverUrl` fails with `AGENT_OPENCODE_SERVER_GATEWAY_UNSUPPORTED`. |
| Pi | Chat Completions | Creates a private `PI_CODING_AGENT_DIR` with a `0600` `models.json` naming a `vitehub` provider (`api: "openai-completions"`) and `$VITEHUB_GATEWAY_API_KEY`. |
| Gemini CLI | Gemini API | Creates a private `GEMINI_CLI_HOME` with a `0600` `.gemini/settings.json` for API-key auth, sets `GOOGLE_GEMINI_BASE_URL`, `GEMINI_API_KEY`, `GEMINI_API_KEY_AUTH_MECHANISM=x-goog-api-key`, and `GEMINI_CLI_CUSTOM_HEADERS`. Custom `x-goog-api-key` or unsupported headers fail with `AGENT_R0976`. |
| Antigravity | Gemini API | Sets `GEMINI_API_KEY` and a private Home, forwarding `GEMINI_API_KEY` and optional `GOOGLE_GEMINI_BASE_URL` through `launch`. Custom headers fail with `AGENT_R0976`. |
| Kimi Code | Chat Completions | Creates a private `KIMI_CODE_HOME` with a `0600` `config.toml` for an `openai` `vitehub` provider, `vitehub/<model>`, `VITEHUB_GATEWAY_API_KEY` (bearer auth required), and `KIMI_CODE_CUSTOM_HEADERS`. |
| Other harnesses | Native sign-in | Gateways are unsupported and fail with `AGENT_R0976`. |

For Pi, Gemini CLI, Antigravity, and Kimi Code, ViteHub creates a fresh private Home with the gateway config and selected Skills so host sign-ins are never read, deletes that Home after each Invocation, and replays conversation history on follow-up turns. Gemini CLI receives the requested model and Kimi Code receives the configured alias.

The gateway owns all of these variables. Setting one in `driver.env` (or `VITEHUB_CODEX_LAUNCH_ARGS` for Codex) fails with `AGENT_R0979`. A gateway replaces `credentials` and `credentialProfile`, including inherited ones from `defineAgent({ extends })`. Launch wrappers receive the variable names in `requiredEnvironment` so SSH runners can forward them. Inspection shows the gateway name and `executionAuthority.credentials: "provisioned"`, and `agent.status()` skips caching when a gateway is set.

ViteHub never forwards host variables such as `OPENAI_API_KEY`, `ANTHROPIC_BASE_URL`, or `CLIPROXY_API_KEY`. Pass them through a gateway or `driver.env`.

::warning
The key and headers are in the provider environment, so the provider's commands can read them. Treat a gateway key as visible to the Agent. Use API keys. [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) do not permit routing a Claude subscription sign-in through a proxy.
::

### Run in an existing directory

Each Invocation gets a temporary working directory by default. Set `cwd` to run inside a directory prepared by your app, such as a throwaway checkout that also serves as the Workspace's local store root.

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: codexDriver({
    cwd: '/srv/review/checkout',
    permissions: 'allow-edits',
  }),
})
```

`cwd` accepts an absolute path, a relative path (resolved from the process working directory), or a per-Invocation resolver. If the directory does not exist, the Invocation fails with `AGENT_R0939` before the provider starts. A `launch` resolver receives it as `cwd`.

ViteHub materializes Workspace Sources into this directory without starting a Workspace session, so there is no file copy, Git baseline, diff, write-back, or directory removal. ViteHub restores generated instruction files when the provider stops, never writes Skills into the working directory, and tells Git to ignore generated instruction files during the run so provider commits skip them. Title and progress summary runs ignore `cwd`. Your app owns cleanup and isolation between concurrent Invocations. Inspection shows whether `cwd` is static or dynamic without resolving it.

### Temporary files

Each local Invocation gets its own temporary directory in `TMPDIR`, `TMP`, and `TEMP` for the provider, its commands, and any `launch` wrapper so fixtures, tool caches, and Node.js compile caches stay out of shared host storage. ViteHub removes it when the Invocation ends (including after failure, abort, or timeout), or a later Invocation cleans it up once the dead owner process is confirmed. Set `TMPDIR` in `env` to use your own directory, which ViteHub does not remove. Sandbox Invocations use the Sandbox's temporary directory.

### Give the provider its Skills

Providers load Skills from two places. First, they load native working-directory Skills (`.agents/skills` and `.codex/skills` for Codex, `.claude/skills` for Claude Code). Second, ViteHub writes all remaining Skills into one private folder per Invocation outside the working directory.

- Agent-owned Skills from `server/agents/<name>/skills/`
- Workspace Skills from roots the provider does not natively read, such as `.agents/skills` for Claude Code
- Outer Workspace root Skills when running in a nested pull request checkout
- Skills inside mounted Sources, such as `portal/.agents/skills/customer-deploy` for a Source mounted at `portal`

When names collide, ViteHub picks the first folder in this order.

1. Working-directory Skills from roots the provider does not natively read
2. Agent-owned Skills (replacing any same-name Source Skill with all its files)
3. Outer Workspace root Skills
4. Mounted Sources in declaration order

Codex loads the private folder through `skills/extraRoots/set` and Claude Code loads its `.claude/skills` through `--add-dir`, skipping Skill names already read from the working directory. With a gateway, Gemini CLI reads `<GEMINI_CLI_HOME>/.gemini/skills`, Antigravity reads `<HOME>/.gemini/config/skills`, and Kimi Code reads `<KIMI_CODE_HOME>/skills` inside their private Home, applying their own native workspace precedence while keeping the private Home copy available. The private folder sits beside the Invocation's temporary directory and is removed with it. A `launch` wrapper targeting another host must expose `os.tmpdir()` at the same path as the working directory. Sandbox Invocations write Skills into the provider's Home skill root instead.

A Source with `materialize: 'none'` still contributes Skills. ViteHub adds startup Sources named `__vitehubSourceSkills:<key>:<skill-root>` that fetch only `.agents/skills`, `.codex/skills`, and `.claude/skills` and mount them under the Source's mount so the Console file tree shows them. GitHub Sources fetch only those paths, while Source types without `subset()` contribute Skills only when materialized. Set `skills: false` on a Source binding to exclude its Skills.

```ts [server/agents/support/agent.ts] fragment
workspace: {
  materialize: 'none',
  sources: {
    portal: github({ repo: 'acme/portal' }),
    k8s: { source: github({ repo: 'acme/k8s' }), skills: false },
  },
},
```

### Provision the project toolchain

Set `toolchain` when the target repository pins its own Node.js and package manager. It uses the same declaration as [`sandbox.toolchain`](/docs/agents/sandboxes#provision-nodejs-and-the-package-manager).

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: codexDriver({
    permissions: 'allow-all',
    toolchain: 'project',
  }),
})
```

After preparing the pull request checkout, Workspace, or `cwd`, ViteHub reads the version pins there (reading the PR mount when mounted below the Workspace root), installs them under `$XDG_CACHE_HOME/vitehub/toolchains`, verifies `node -v` and the package manager version, and prepends their `bin` directories to `PATH` for the provider, Workspace commands, and any local `launch` wrapper. CLIs using `#!/usr/bin/env node` (such as npm Codex) use that Node.js too. Title and progress summary runs skip toolchain installation.

When `toolchain` is set, `status()` does not mark `node`, `npm`, `npx`, `pnpm`, `pnpx`, `yarn`, or `yarnpkg` as missing because the toolchain installs only after checkout preparation. Inside a Sandbox, use `sandbox.toolchain` instead because `driver.toolchain` fails with `AGENT_R0972`.

### Fall back to another Driver

`fallbackDriver(drivers, options?)` returns one Driver for a list of provider Drivers. Each Invocation runs on the first Driver. When that Driver fails before it produced any output or tool call, the Invocation runs on the next one:

```ts [server/agents/support/agent.ts]
import { claudeCodeDriver, codexDriver, defineAgent, fallbackDriver } from 'vite-hub/agent'
import { anthropic } from 'vite-hub/gateways'

export default defineAgent({
  driver: fallbackDriver([
    codexDriver({ model: 'gpt-6.3' }),
    claudeCodeDriver({ gateway: anthropic(), model: 'claude-opus-5-5' }),
  ], {
    onFallback: ({ error, from, to }) => console.warn(`No answer from ${from.kind}. Running ${to.kind}.`, error),
  }),
})
```

- The error of the last Driver surfaces. `onFallback` gets each earlier error.
- A Driver that already started the work does not hand the Invocation to the next Driver, because its work would run twice. Text, reasoning, a tool call, an approval, a question to the user, a plan, a file change, or steered input counts as started.
- An Invocation that the caller aborted or that reached its `timeout` does not run again. The `timeout` covers all the Drivers together.
- The Drivers can use different providers, gateways, and models. Each Driver keeps its own options, such as `env` and `permissions`.
- A Driver after the first one that sets no `instructions` uses the instructions of the first Driver. These include the colocated instructions and the ones a Channel adds.
- Only the first Driver keeps a provider session between turns. A later Driver starts a new session with the whole thread each time it runs.
- `capacity`, `output`, and provider inspection come from the first Driver.

### Provider options

ViteHub translates provider output into normalized Invocation events covering text, reasoning, native and Capability tools, approvals, provider questions, usage, warnings, errors, and final state.

| Option | Purpose |
| --- | --- |
| `credentialProfile` | Codex only. Persistent Home name at `.vitehub/data/codex/<credentialProfile>`. Requires `credentials`. |
| `isolated` | Codex only. Defaults to `false`. Gives each Invocation an empty `HOME` and Codex Home and disables plugins, apps, browser use, computer use, image generation, and bundled Skills. See [Run Codex in isolation for evals](#run-codex-in-isolation-for-evals). |
| `plugins` | Codex (requires `isolated: true`) and Claude Code. Keys from `agentPlugins({ plugins })` that the harness loads natively instead of ViteHub. See [Run plugins natively in Codex or Claude Code](/docs/agents/capabilities/plugins#run-plugins-natively-in-codex-or-claude-code). |
| `credentials` | Codex only. `auth.json` string, sealed Server Env value, or per-Invocation resolver. Inspection reports only whether it is set. |
| `reasoningEffort` | Codex and Claude Code. For Codex, an effort that the model supports, such as `"low"`, `"high"`, or `"xhigh"`. Requires `model`. For Claude Code, `"low"`, `"medium"`, `"high"`, `"xhigh"`, or `"max"`. It overrides `--effort` in `providerSettings.launchArgs`. |
| `reasoningSummary` | Codex only. `"auto"`, `"concise"`, `"detailed"`, or `"none"`. Requires `model`. |
| `workspaceWrite` | Codex only. `{ network?, packageCaches? }`, both `false` by default, active under `"allow-edits"` or `"allow-edits-unattended"`. `network: true` enables network access in Codex's `workspace-write` sandbox. `packageCaches: true` allows writes to package manager stores and caches (`npm_config_store_dir`, `npm_config_cache_dir`, `~/.local/share/pnpm`, `~/.cache/pnpm`, `~/.cache/node/corepack`, `~/.npm`). |
| `model` | Optional provider model ID. |
| `env` | Static values or a per-Invocation resolver called once. Without it, the provider receives only host paths, locale, and user-directory variables, not app secrets. `TMPDIR`, `TMP`, and `TEMP` point to the [Invocation temporary directory](#temporary-files) unless overridden. |
| `execution.attachments.maxBytes` | Positive attachment budget per Invocation. Defaults to 25 MiB across inline and lazy images and PDF files. |
| `instructions` | Appended to colocated instructions. |
| `launch` | Provider command wrapper or per-Invocation resolver receiving executable, working directory, environment, and abort signal. |
| `cwd` | Existing directory or per-Invocation resolver with no Workspace session, write-back, or cleanup. See [Run in an existing directory](#run-in-an-existing-directory). |
| `permissions` | `"ask"` (default), `"allow-edits"`, `"allow-edits-unattended"`, or `"allow-all"`. `"allow-edits-unattended"` keeps edit mode and denies native escalation without prompting. Host-bound MCP tools keep their own authorization, and only `"allow-all"` skips approvals. |
| `providerSettings` | Advanced runtime settings that override the installed Codex executable fallback. |
| `requirements` | Shell commands checked by `status()` and reported in `missingCommands`. In a child Agent, pass a function such as `inherited => [...inherited, 'kubectl']`. |
| `sessionLog` | File path or per-Invocation resolver for the NDJSON runtime event log. Never deleted by ViteHub and returned in the run result. See [Keep the session log](#keep-the-session-log). |
| `sessionStorePath` | SQLite path for session cursors so threads resume after a restart on the same persistent volume. |
| `toolchain` | `"project"` or `{ node, packageManager, fallbackNode }`. Installs pinned Node.js and package manager versions. See [Provision the project toolchain](#provision-the-project-toolchain). |
| `output` | Structured output contract. |
| `capacity` | Static or adaptive concurrency and queue limits for this process. |

Provider Drivers fail explicitly with model-specific Provider Tool contributions, Cloudflare Agents, Deno, or Workspaces on Windows. Workspace-scoped Skills and Capability tools work.

## Harness Drivers

`vite-hub/agent` exports one Driver factory for each supported coding harness. Codex and Claude Code support every option on this page, while the remaining harnesses have narrower controls.

| ID | Driver | CLI | Install | Gateway route | Variables set with gateway or credentials | Live turn tested |
| --- | --- | --- | --- | --- | --- | --- |
| `codex` | `codexDriver()` | `codex` | `pnpm add @openai/codex@0.169.0` | `codex` (OpenAI Responses) | `VITEHUB_CODEX_LAUNCH_ARGS`, `VITEHUB_GATEWAY_API_KEY`, `VITEHUB_GATEWAY_HEADER_<n>`, `CODEX_HOME` | Yes |
| `claude-code` | `claudeCodeDriver()` | `claude` | `pnpm add @anthropic-ai/claude-agent-sdk@0.3.326` | `claude-code` (Anthropic Messages) | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY`, `ANTHROPIC_CUSTOM_HEADERS` | Yes |
| `gemini` | `geminiDriver()` | `gemini` over ACP | ACP registry or `npm install -g @google/gemini-cli` | `gemini` (Gemini API) | `GEMINI_CLI_HOME`, `GEMINI_API_KEY`, `GEMINI_API_KEY_AUTH_MECHANISM`, `GOOGLE_GEMINI_BASE_URL`, `GEMINI_CLI_CUSTOM_HEADERS` | Yes, `gemini-3.8-flash-high` through CLIProxyAPI |
| `antigravity` | `antigravityDriver()` | `agy` | Antigravity CLI with Google sign-in or `google()` | `gemini` (Gemini API) | `GEMINI_API_KEY`, `HOME` (`USERPROFILE` on Windows), `GOOGLE_GEMINI_BASE_URL` | Recorded fixture |
| `opencode` | `opencodeDriver()` | `opencode` | `npm install -g opencode-ai` | `openai-compatible` (Chat Completions) | `OPENCODE_CONFIG_CONTENT`, `VITEHUB_GATEWAY_API_KEY`, `VITEHUB_GATEWAY_HEADER_<n>` | Yes, `claude-haiku-5-5` through CLIProxyAPI |
| `cursor` | `cursorDriver()` | Cursor SDK | `pnpm add @cursor/sdk` | None (`CURSOR_API_KEY`) | None | No |
| `pi` | `piDriver()` | `pi` | `npm install -g @earendil-works/pi-coding-agent` | `openai-compatible` (Chat Completions) | `PI_CODING_AGENT_DIR`, `VITEHUB_GATEWAY_API_KEY`, `VITEHUB_GATEWAY_HEADER_<n>` | No |
| `kimi` | `kimiDriver()` | `kimi acp` | ACP registry or `npm install -g @moonshot-ai/kimi-code` | `openai-compatible` (Chat Completions) | `KIMI_CODE_HOME`, `VITEHUB_GATEWAY_API_KEY`, `KIMI_CODE_CUSTOM_HEADERS` | No |
| `kiro` | `kiroDriver()` | `kiro-cli` | Kiro CLI, then `kiro-cli login` | None (native sign-in) | None | No |
| `fx` | `fxDriver()` | `fx` | fx CLI, then `fx login` | None (native sign-in) | None | No |
| `muse` | `museDriver()` | `muse` | muse CLI, then `muse login` | None (native sign-in) | None | No |
| `acp` | `acpDriver({ agentId })` | Any ACP registry agent | ACP registry | None (native sign-in) | None | No |

A live turn is an Invocation that writes a file and reads it back with a shell command. Every harness Driver also sets `TMPDIR`, `TMP`, and `TEMP` to the [Invocation temporary directory](#temporary-files).

Harnesses other than Codex and Claude Code share these limits.

- Require `permissions: 'allow-all'` because ViteHub cannot enforce approvals inside them. Other values fail with `AGENT_R0470`. Set this only when you trust the harness to run native actions without approval.
- Cannot run in a [Sandbox](#run-a-provider-driver-in-a-sandbox). Setting `sandbox` fails with `AGENT_R0955`.
- Reject `reasoningEffort` and the Codex-only options (`credentials`, `credentialProfile`, `isolated`, `reasoningSummary`, `workspaceWrite`) with `AGENT_R0477`.
- Only [Gemini CLI](#gemini-cli), [Antigravity](#antigravity), and [Kimi Code](#kimi-code) receive Agent-owned Skills in a private Home when configured with a gateway. For other harnesses, place Skills in their native Skills directory to avoid `AGENT_SKILL_DELIVERY_UNSUPPORTED`.
- Only Codex runs on the [AI emulator](#run-on-the-ai-emulator). Setting `VITEHUB_MODELS=emulate` on other harnesses fails with `AGENT_MODELS_EMULATE_CLAUDE_CODE_UNSUPPORTED`.
- Self-hosted builds bundle only the Codex and Claude Code packages. Install other CLIs on the host, or let ACP agents (Gemini CLI, Kimi Code, `acpDriver()`) install from the ACP registry. Use `providerSettings.binaryPath` to point to an installed binary.

Without a gateway, ViteHub forwards the harness's host Home variable (`CODEX_HOME`, `GEMINI_CLI_HOME`, `HOME` or `USERPROFILE` on Windows for Antigravity, `OPENCODE_CONFIG_DIR`, `CURSOR_CONFIG_DIR`, `PI_CODING_AGENT_DIR`, `KIMI_CODE_HOME`, `FX_HOME`) so a host sign-in works. Put API keys in `driver.env` because ViteHub does not forward other host variables.

### Codex

`codexDriver()` supports every provider option on this page. See [Use a provider-backed Driver](#use-a-provider-backed-driver).

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: codexDriver({ model: 'gpt-5.5' }),
})
```

### Claude Code

`claudeCodeDriver()` supports every provider option on this page except the Codex-only options. It reads `.claude/skills` and `CLAUDE.md`. A user message can have a PDF attachment, which Claude reads as a document. The other provider Drivers accept images only.

```ts [server/agents/review/agent.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: claudeCodeDriver({ permissions: 'allow-edits' }),
})
```

### Gemini CLI

`geminiDriver()` runs the Gemini CLI over ACP and reads `GEMINI.md` and `.gemini/skills`. With a gateway, it uses the gateway's `gemini` route (served by `cliproxy()`, `google()`, and `litellm()`). `model` is optional and must match an ID served by the gateway.

```ts [server/agents/review/agent.ts]
import { defineAgent, geminiDriver } from 'vite-hub/agent'
import { cliproxy } from 'vite-hub/gateways'

export default defineAgent({
  driver: geminiDriver({
    // Reads CLIPROXY_URL and CLIPROXY_API_KEY.
    gateway: cliproxy(),
    model: 'gemini-3.8-flash-high',
    permissions: 'allow-all',
  }),
})
```

`google()` reads `GEMINI_API_KEY` and calls the Gemini API directly. With `driver.gateway`, ViteHub runs the CLI in a private `GEMINI_CLI_HOME` configured for API-key auth (saved Google sign-ins cannot authenticate to a proxy). The settings file stores no key, and the key stays in the provider environment as explained in [Route model requests through a gateway](#route-model-requests-through-a-gateway).

Without a gateway, pass `GEMINI_API_KEY` in `driver.env` or use the host sign-in inside `GEMINI_CLI_HOME`.

### Antigravity

`antigravityDriver()` runs the Antigravity CLI (`agy`). Sign in with Google on the host, or pass `gateway: google()` (reads `GEMINI_API_KEY`) to authenticate with a Gemini API key.

Antigravity reads Workspace Skills from `.gemini/skills`, `.agents/skills`, and `.agent/skills`. With a gateway, ViteHub writes Agent-owned and inherited Skills to `.gemini/config/skills` in a private Home and passes that `.gemini` folder to `agy acp --gemini-dir`. An SSH runner must see the host temporary directory at the same path. Without a gateway, ViteHub leaves the host Home untouched and rejects Agent-owned Skills with `AGENT_SKILL_DELIVERY_UNSUPPORTED`.

```ts [server/agents/review/agent.ts]
import { antigravityDriver, defineAgent } from 'vite-hub/agent'
import { google } from 'vite-hub/gateways'

export default defineAgent({
  driver: antigravityDriver({
    gateway: google(),
    model: 'gemini-4-neon',
    permissions: 'allow-all',
  }),
})
```

### OpenCode

`opencodeDriver()` runs OpenCode. With a gateway, set `model` to an ID served by the gateway. ViteHub writes the provider configuration as shown in [Route model requests through a gateway](#route-model-requests-through-a-gateway).

```ts [server/agents/review/agent.ts]
import { defineAgent, opencodeDriver } from 'vite-hub/agent'
import { openrouter } from 'vite-hub/gateways'

export default defineAgent({
  driver: opencodeDriver({
    gateway: openrouter(),
    model: 'moonshotai/kimi-k3.1-pro',
    permissions: 'allow-all',
  }),
})
```

Without a gateway, OpenCode uses its own config with `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `OPENROUTER_API_KEY` from `driver.env`.

### Cursor

`cursorDriver()` runs the Cursor agent through `@cursor/sdk`. Install the SDK alongside `vite-hub/agent`. Using `launch` fails with `AGENT_R0956`.

```ts [server/agents/review/agent.ts]
import { cursorDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: cursorDriver({
    env: { CURSOR_API_KEY: process.env.CURSOR_API_KEY },
    permissions: 'allow-all',
  }),
})
```

### Pi

`piDriver()` runs the Pi coding agent. With a gateway, set `model` to an ID served by the gateway. Pi does not resume sessions with a gateway, so ViteHub replays conversation history on each Invocation.

```ts [server/agents/review/agent.ts]
import { defineAgent, piDriver } from 'vite-hub/agent'
import { deepseek } from 'vite-hub/gateways'

export default defineAgent({
  driver: piDriver({
    gateway: deepseek(),
    model: 'deepseek-v4-pro',
    permissions: 'allow-all',
  }),
})
```

### Kimi Code

`kimiDriver()` runs [Kimi Code](https://moonshotai.github.io/kimi-code/) over ACP (`kimi acp`). With a gateway, it sends Chat Completions requests to the `openai-compatible` route and requires `model` (omitting `model` fails with `AGENT_R0976`).

```ts [server/agents/review/agent.ts]
import { defineAgent, kimiDriver } from 'vite-hub/agent'
import { moonshot } from 'vite-hub/gateways'

export default defineAgent({
  driver: kimiDriver({
    // Reads MOONSHOT_API_KEY.
    gateway: moonshot(),
    model: 'kimi-k3.1-pro',
    permissions: 'allow-all',
  }),
})
```

`cliproxy()` and other presets with an `openai-compatible` route and bearer auth work the same way. ViteHub runs Kimi Code in a private `KIMI_CODE_HOME` whose `config.toml` lists only the gateway provider and model (reading the key from the environment) so host sign-ins are never used. Without a gateway, run `kimi login` on the host and ViteHub forwards `KIMI_CODE_HOME`.

### Kiro

`kiroDriver()` runs `kiro-cli`. Run `kiro-cli login` on the host or set `KIRO_API_KEY`.

```ts [server/agents/review/agent.ts]
import { defineAgent, kiroDriver } from 'vite-hub/agent'

export default defineAgent({
  driver: kiroDriver({
    env: { KIRO_API_KEY: process.env.KIRO_API_KEY },
    permissions: 'allow-all',
  }),
})
```

### FX

`fxDriver()` runs the fx CLI. Run `fx login` on the host, and the Driver forwards `FX_HOME`.

```ts [server/agents/review/agent.ts]
import { defineAgent, fxDriver } from 'vite-hub/agent'

export default defineAgent({
  driver: fxDriver({ permissions: 'allow-all' }),
})
```

### Muse

`museDriver()` runs the muse CLI. Run `muse login` on the host or set `META_API_KEY`.

```ts [server/agents/review/agent.ts]
import { defineAgent, museDriver } from 'vite-hub/agent'

export default defineAgent({
  driver: museDriver({
    env: { META_API_KEY: process.env.META_API_KEY },
    permissions: 'allow-all',
  }),
})
```

### Any ACP agent

`acpDriver({ agentId })` runs any agent from the Agent Client Protocol (ACP) registry. `agentId` must contain only lowercase letters, numbers, `.`, `_`, and `-`, or the Agent fails with `AGENT_R0492`. The agent signs in to its own service.

```ts [server/agents/review/agent.ts]
import { acpDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: acpDriver({ agentId: 'cline', permissions: 'allow-all' }),
})
```

## Run a provider Driver in a Sandbox

Set `sandbox` to run a provider command inside an isolated [Sandbox](/docs/agents/sandboxes) that provides the checkout, private Home, environment, and boot checks per Invocation.

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  sandbox: {
    runtime: 'trusted-host',
    requires: ['git'],
  },
  driver: codexDriver({ permissions: 'allow-all' }),
})
```

ViteHub's runtime stays in the host process, and only the provider command runs in the Sandbox. ViteHub adds the provider command to Sandbox requirements, writes instructions and Skills to the Sandbox Home, and passes `driver.env`. The Driver rejects `launch`, `credentials`, and `credentialProfile`, and the Agent rejects `workspace`, so provide credentials inside the Sandbox. Each Sandbox lasts one Invocation, so threads do not resume.

### Cloudflare Workers

Provider Drivers spawn local processes and cannot run on Cloudflare Workers, so deploy them to a Node.js host. Worker builds exclude the provider runtime and `ai-harnesses` through the `workerd` and `worker` package conditions of `@vite-hub/agent`. Apps using only `{ model }`, `{ run }`, or `{ ask }` Drivers never bundle it.

Only provider Driver factories such as `codexDriver()` and `geminiDriver()` import the runtime, so builds catch every provider Driver across variables, presets, layers, and `title()` or `progressSummary()` Capabilities. A Worker build with a provider Driver fails with `AGENT_B0019`, and a Worker Invocation in development fails with `AGENT_R0928`.

## Adaptive process capacity

Self-hosted Node apps can admit Invocations based on live machine load instead of a fixed limit. Share one capacity object across Agents running on the same host.

```ts [server/agent-capacity.ts]
import { createProcessAgentCapacity } from 'vite-hub/agent/process'

export const agentCapacity = createProcessAgentCapacity({
  concurrency: 6,
  queue: { maxPending: 100, timeout: 30 * 60_000 },
})
```

`concurrency` is the hard maximum. Under CPU or memory pressure, ViteHub admits fewer new Invocations while active runs continue, the queue stays FIFO, and admission recovers once pressure drops. Linux reads cgroup v2 limits, memory events, and pressure stall information when available. Other hosts use Node's available-memory and parallelism signals. A failed sample or one slower than `sampleTimeoutMs` (default 1 second) falls back to `fallbackConcurrency` (default 1). `vitehub agent get` displays the active limit, hard maximum, queue depth, and sampling reason.
