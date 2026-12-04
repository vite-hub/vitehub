---
title: Agent Drivers
description: Run an Agent with an AI SDK model, Codex, Claude Code, Gemini CLI, OpenCode, another coding agent CLI, or your own function.
seo.title: "Agent Drivers: Codex, Claude Code, AI SDK"
navigation.order: 11
navigation.group: Define and run
icon: i-lucide-cpu
navigation.kind: Guides
---

A Driver decides how one Invocation (one call to an Agent) runs. Pick the Driver that fits the work:

| Choose | Use it when |
| --- | --- |
| Model-backed | ViteHub runs a model and the tools from your Capabilities (reusable tool and policy pieces). |
| Provider-backed | A coding agent CLI, such as Codex, Claude Code, Gemini CLI, or OpenCode, runs its own loop, tools, approvals, and session. |
| Custom run | Your code does the work. |
| Ask | A fast decision model answers a fixed set of typed questions. |
| External | A process outside the app runs the Agent, and the app keeps its definition and journal. |

`codexDriver()`, `claudeCodeDriver()`, and the other [harness Drivers](#harness-drivers) from `vite-hub/agent` create provider-backed Drivers. Other Drivers use exactly one of `{ model }`, `{ run }`, or `{ ask }`, or the string `'external'`. For a full setup with a route, credentials, and deployment, read [Run the Claude Agent SDK in production](/docs/guides/claude-agent-sdk) and [Run the Codex SDK in production](/docs/guides/codex-sdk).

## Use a model-backed Driver

Use it for support answers, classification, extraction, structured output, and limited tool use.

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

Model strings run through AI Gateway, with `AI_GATEWAY_API_KEY` from the process or the Cloudflare Server Env. To give the Agent its own key, pass `{ id, apiKey }`:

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

`model` can also be an AI SDK model or a callback that picks the model per Invocation. Use callbacks and instrumentation for routing and call settings. Put authorization in Access or a Capability policy.

### Model options

| Option | Purpose |
| --- | --- |
| `model` | Required model id, `{ id, apiKey }`, AI SDK model, or callback. With `gateway`, a model id. |
| `gateway` | `chatgpt()` runs the model on the [ChatGPT plan](/docs/connections/chatgpt#use-a-model-backed-driver). For another gateway, set `model: languageModel(gateway, id)`. |
| `instructions` | String, string array, or callback parts. Defaults to the `instructions.md` file next to the Agent, if any. |
| `maxRetries` | Retry count for model calls. Do not also set `execution.callSettings.maxRetries`. |
| `execution.callSettings` | Provider and AI SDK call settings. |
| `execution.stepLimit` | Maximum tool-loop steps. Defaults to `20`. |
| `execution.instrumentation` | Wraps the model or overrides call settings per Invocation. |
| `execution.workspaceFallback` | Writes an answer from Workspace evidence when a run has tool results but no text. |

### Run on the AI emulator

Model-backed Agents can run with no AI key in dev and tests. ViteHub sends each model request to the [AI emulator](/docs/gateways/configure#ai-emulator), which answers from rules that you write. The Agent files do not change.

Set `agent.models.emulate` to start the emulator with `vite dev`. Install the two optional packages first:

```bash pm
pnpm add -D @emulators/core@0.14.0 @emulators/ai@0.14.0
```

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

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { nitro } from 'nitro/vite'

export default defineConfig({
  plugins: [
    vitehub({
      agent: {
        models: {
          emulate: {
            rules: [{ id: 'greet', match: { textContains: 'hello' }, reply: [{ type: 'text', text: 'Hello from the seeded rule.' }] }],
          },
        },
      },
    }),
    nitro(),
  ],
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

`vite dev` prints the emulator URL once, and an Agent with a model Driver, such as `driver: { model: 'openai/gpt-5.1' }` in `server/agents/greeter.ts`, answers from the rule:

```sh
[vitehub] AI emulator: http://127.0.0.1:35207. Agent models answer from its rules with no AI key (VITEHUB_MODELS=emulate). Open the URL to see the calls.
```

```sh
pnpm vitehub agent dev --agent greeter --prompt 'hello there'
Hello from the seeded rule.
```

- `emulate: true` uses the default answers of the emulator. A seed object sets `rules`, `strict`, `timing`, `random`, and `models`. The emulator checks the seed when `vite dev` starts. See the [rule reference](https://emulate.dev/docs/ai).
- The emulator listens on a free loopback port. The plugin sets `VITEHUB_MODELS=emulate` and `VITEHUB_EMULATE_URL` as Server Env. On the Cloudflare `miniflare` dev runner, it adds both as Wrangler vars.
- A dev server restart keeps the URL. When you change the rules, the restart replaces them and the seed that `POST /_ai/reset` restores. When the dev server stops, the emulator stops and both variables go back to their earlier values.
- Dev servers of different apps in one Node.js process share the variables, so they must use the same `emulate` setting. A second app with another setting fails with `AGENT_EMULATOR_DEV_APPS_CONFLICT`.
- `vite build`, `vite preview`, and commands that only load the config, such as `vitehub env list`, do not start the emulator, and a build has no `@emulators/*` import.
- Without the two packages, `vite dev` fails with `AGENT_EMULATOR_PACKAGES_MISSING`. A rule that the emulator rejects fails with `AGENT_EMULATOR_RULES_INVALID`. `emulateModels()` uses the same codes.

To run the emulator yourself, start it and set the switch:

```sh
npx emulate@0.14.0 start --service ai --port 4014
VITEHUB_MODELS=emulate vite dev
```

- `VITEHUB_EMULATE_URL` sets the emulator URL. The default is `http://localhost:4014`.
- A model ID keeps its ID. Its prefix selects the model API: `openai/*` uses OpenAI Responses, `anthropic/*` uses Anthropic Messages, and other IDs use Chat Completions. `openai/*` IDs need `@ai-sdk/openai`, `anthropic/*` IDs need `@ai-sdk/anthropic`, and other IDs need `@ai-sdk/openai-compatible`.
- A `languageModel(gateway, id, { api })` model keeps its model API. A `chatgpt()` model uses OpenAI Responses.
- Capability models, such as the `title()` model, go to the emulator too.
- ViteHub reads no key and no ChatGPT grant while the switch is on.
- A model from an AI SDK provider, such as `createOpenAI()`, fails with `AGENT_MODELS_EMULATE_MODEL_UNSUPPORTED`. An ask Driver fails with `AGENT_MODELS_EMULATE_ASK_UNSUPPORTED`. ViteHub does not send them to the real provider.
- In a production build, or when `NODE_ENV` is `production`, the switch fails with `AGENT_MODELS_EMULATE_IN_PRODUCTION`. A value other than `emulate` fails with `AGENT_MODELS_INVALID`.
- Agent inspection and Invocation records show `gateway: "emulate"` for the model.
- A Codex Driver without Capability tools runs Codex against the emulator. ViteHub reads no `driver.credentials`, no gateway key, and no ChatGPT grant. Codex gets a new Codex Home for each Invocation, also through a `driver.launch` wrapper, so the next Invocation replays the conversation. Web search, multi-agent, goals, apps, plugins, and MCP servers are off. Your launch arguments, from `providerSettings.launchArgs` or `T3CODE_CODEX_LAUNCH_ARGS` in `driver.env`, still apply, but the emulator settings come last and win, so `--enable multi_agent` stays off. Provider status reports no sign-in check, so a signed-out Codex or ChatGPT Connection does not stop the run.
- Codex keeps its model ID, such as `gpt-5.5`. For a model in its own catalog, Codex sends a freeform `apply_patch` tool, which the emulator rejects. ViteHub gives Codex a model catalog that does not list the model, so Codex sends only function tools. On the emulator, Codex has no `apply_patch` tool and edits files with shell commands.
- A Codex Driver with Capability tools fails with `AGENT_MODELS_EMULATE_CODEX_TOOLS_UNSUPPORTED`, because Codex sends the tools as one `namespace` tool, which the emulator rejects. A Codex Driver with a `sandbox` fails with `AGENT_MODELS_EMULATE_SANDBOX_UNSUPPORTED`, because the Sandbox cannot reach the emulator on your machine.
- A Claude Code Driver fails with `AGENT_MODELS_EMULATE_CLAUDE_CODE_UNSUPPORTED`, because the emulator rejects the `system` turns that Claude Code sends.
- In these failures, ViteHub fails before it reads a credential, and it does not start the provider.
- The emulator rejects hosted provider tools, so the model gets none of them, whether they come from a Capability, `runAgent(..., { tools })`, or `prepareCall`. `webSearch({ mode: 'model' })` adds no `web_search` tool, and the Invocation records an `agent.diagnostic.warning` observation with the code `AGENT_MODELS_EMULATE_PROVIDER_TOOL_DROPPED`. `webSearch({ mode: 'tool' })` keeps its tools. The same applies to a model from `languageModel(emulate(), id)`.
- A tool choice that only a dropped tool can satisfy, such as `{ type: 'tool', toolName: 'web_search' }`, or `'required'` with no other tool, becomes `'auto'`, and the Invocation records `AGENT_MODELS_EMULATE_TOOL_CHOICE_RELAXED`. The run continues as it does without the tool, so an Agent that you test on the emulator does not fail on a tool that the emulator cannot serve.
- `vitehub agent get` shows the emulator URL. Provider status reads no credentials. It shows `emulated: { url }` only for a Driver that runs on the emulator, and the code of the failure for a Driver that does not.

`vitehub agent emulator` shows the emulator rules, the budget that is left, and the recent calls with the rule that answered each one. `--json` prints the upstream `/_ai/rules` and `/_ai/calls` responses with the URL:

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

## Use a provider-backed Driver

To use a signed-in user's ChatGPT Plus or Pro plan, define a [ChatGPT Connection](/docs/connections/chatgpt) and set `driver: codexDriver({ gateway: chatgpt() })`, with `chatgpt` from `vite-hub/gateways`. The CLI handles sign-in. Connections handles registration and refresh. This flow never falls back to an API key. Codex needs a POSIX Node.js host. A model-backed Driver uses the same grant on every host, including Cloudflare Workers: `driver: { model: 'gpt-5.5', gateway: chatgpt() }`.

The built-in Drivers reuse T3 Code's Codex and Claude Code runtime. ViteHub owns Agents, Capabilities, Workspaces, Invocations, and lifecycle events. Install only the provider packages you use:

```sh
pnpm add @openai/codex@0.169.0
pnpm add @anthropic-ai/claude-agent-sdk@0.3.321
```

This section uses Codex and Claude Code. For Gemini CLI, OpenCode, Pi, and the other harnesses, read [Harness Drivers](#harness-drivers).

Declare the Codex credentials in Server Env:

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

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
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
  }), nitro()],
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

`credentials` accepts a Codex `auth.json` string, a sealed Server Env value, or a resolver that runs per Invocation. So a Kubernetes secret or an [Env provider](/docs/env/server-api#read-external-env-storage) can supply auth without startup files. ViteHub checks that the value is a JSON object and writes it as a `0600` file in a `0700` Codex Home, the directory where Codex keeps auth, config, sessions, and logs.

::warning
Written credentials need a POSIX host. ViteHub rejects them on Windows, where these file modes cannot guarantee owner-only access. The value never enters the provider environment or inspection output.
::

`credentialProfile` names one writable Home that Drivers in the process share, at `.vitehub/data/codex/<credentialProfile>`. Only one Codex process uses it at a time. Codex can refresh `auth.json` there. ViteHub fingerprints the last resolver value: it keeps the refreshed file while that value is unchanged, and replaces it on the next Invocation when the value rotates.

::warning
The profile is a full Codex Home. Treat its auth, config, sessions, and logs as sensitive. Only one ViteHub process may write a profile volume, so in Kubernetes give each replica its own persistent volume. ViteHub does not write refreshed credentials back to the Env provider.
::

Without `credentialProfile`, each Invocation gets a temporary Home that ViteHub removes when Codex stops.

### Run Codex in isolation for evals

By default, Codex runs in the host Codex Home (`CODEX_HOME`, or `~/.codex`), so the host user's config, sign-in, MCP servers, plugins, and Skills apply to the run. To run an eval without those user settings, set `isolated: true`:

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

- Each Invocation gets an empty `HOME` and an empty Codex Home in it, which ViteHub removes when Codex stops. Codex does not load the host user's Codex config or `~/.agents/skills` by default. System and project settings can still apply. With `credentials`, the credentials Home is the Codex Home.
- Codex turns off plugins, remote plugins, apps, browser use, computer use, image generation, and its bundled Skills.
- `driver.env.HOME`, `driver.env.CODEX_HOME`, and `providerSettings.homePath` still apply.
- Local isolated runs are not supported on Windows. Codex finds user Skills in the Windows account profile even when `HOME` is set.
- Sign in with `gateway` or `credentials`, because the host sign-in is not there.
- Use `permissions: 'allow-edits-unattended'`. The default `'ask'` waits for an approval that no one gives. In an unattended run, Codex calls Capability tools, including the tools of `mcp({ servers })`, without a prompt. A Capability policy that requires approval still asks.
- Pass `timeout` to `runAgent()` to stop a run that does not end. The Driver has no default timeout.

In a [Sandbox](#run-a-provider-driver-in-a-sandbox), the provider already has the Sandbox Home, so `isolated` only turns off the features.

### Host requirements

Provider Drivers need a local Node.js host whose process has the credentials.

- ViteHub finds an installed `@openai/codex` or `@anthropic-ai/claude-agent-sdk` without copy scripts.
- Self-hosted Node builds on macOS and Linux copy only the build host's native optional package, including the Linux libc variant, into `.output/server/node_modules`. Build on the host type you deploy to.
- Without the Codex package, ViteHub uses `codex` from `PATH`.
- Claude needs the Agent SDK. If its native package is missing at runtime, T3 falls back to the host `claude` command.
- ViteHub never downloads provider packages at build or startup.
- Provider Workspaces need a POSIX host.

Each Invocation gets a temporary working directory, any Workspace files, Codex instructions or a Claude prompt file, and Capability tools through a private loopback MCP server. Only successful write-mode runs commit, through the Workspace rules.

### Resume threads after a restart

Provider cursors resume a thread while the process runs. Set `sessionStorePath` to keep them in a local SQLite file across restarts.

- With `credentials`, you also need `credentialProfile`, because ViteHub removes a private Codex Home after each run.
- A relative path resolves from the process working directory.
- Use one file per provider Agent on one persistent host. The store does not stop two workers from using one thread.
- Chat cursors stay separate by origin, invoker, and Chat Session, so a new session cannot inherit an old one's context.
- If the provider cannot resume, for example after its session files were deleted, ViteHub sends the full history to a new thread and records `agent.provider.session.resume-failed`.
- ViteHub records the provider in the stored cursor. When a thread moves to another provider, for example after you set a [Channel `driver`](/docs/agents/channels#run-one-channel-with-its-own-driver), it starts a new session and sends the full history.

### Keep the session log

Every [harness Driver](#harness-drivers) writes an NDJSON event log: one `meta` line, then the runtime events it reads through the end of each turn. By default the log is removed with the Invocation's temporary directory. Set `sessionLog` to a file path or a per-Invocation resolver to keep it. ViteHub resolves the path once, creates its parent directory and a file with owner-only access if needed, and appends without changing existing file permissions. ViteHub does not delete a retained log.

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

The run result reports the path as `sessionLog`, so you can read the runtime event log after the Invocation ends. This log is not a native Codex or Claude Code session file:

```ts [server/lib/review.ts]
import { runAgent } from 'vite-hub/agent'
import review from '../agents/review/agent'

export async function reviewSessionLog() {
  const [error, result] = await runAgent(review, { prompt: 'Write hello.txt' })
  if (error) throw error
  return result.sessionLog
}
```

- A relative path resolves from the process working directory.
- The retained log includes Channel follow-up turns, but not title or progress summary runs.
- Use one file per Invocation. Two Invocations that share a path append to the same file.
- Pass the file contents to [`readAgentSession()`](/docs/agents/invocations#import-a-session-that-ran-elsewhere) to read the log as an Agent session.

### Set the environment and wrap the launch

Resolve `env` per Invocation for short-lived credentials. Use `launch` to start the provider through your own wrapper, such as a remote execution CLI:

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

ViteHub resolves `env` once, then calls `launch` with the environment, `command` (the executable to start), `providerCommand` (the original provider executable), the temporary working directory, and an abort signal. Build wrapper arguments from `command` and pick a provider runner from `providerCommand`. They are equal during Invocations. The wrapper gets its own arguments, then the provider arguments. ViteHub writes an owner-only temporary launcher outside the Workspace and removes it when the provider stops.

With `launch`, a set `PATH` in `env`, a `toolchain`, or the managed browser, Codex runs its shell commands without a login shell (`allow_login_shell=false`). A login profile, such as Debian's `/etc/profile`, sets `PATH` again and hides commands such as `apply_patch`.

When Codex runs unattended with Agent tools, it calls them through the `vitehub-invocation` MCP server. This is separate from the Console's `vitehub` MCP server. ViteHub sets `VITEHUB_MCP_BEARER_TOKEN` for each Invocation and lists it in `requiredEnvironment`. Do not set it in `env`. If `env` sets only the old `T3_MCP_BEARER_TOKEN` key, ViteHub reports `AGENT_MCP_BEARER_TOKEN_RENAMED`. Remove the old key and update any wrapper that forwards it by name. Wrappers that forward `requiredEnvironment` need no change.

Launch wrappers need a POSIX host. They change only process startup. Your app owns authorization, remote isolation, and wrapper credentials. Agent inspection shows whether `env` and `launch` are static or dynamic, without resolving them.

### Check the commands the provider needs

Set `requirements` to the commands the provider's shell needs, such as `['git', 'gh', 'unzip', 'apply_patch']`. `agent.status()` checks them where the Driver runs, with `command -v`, or `where.exe` for a local Windows Driver. Missing commands make the status `unavailable` and appear in `status.missingCommands` and `status.reason`. Invocations do not repeat the check.

With `launch`, requirements need a resolver. Status inspection resolves it once with `command: 'sh'`, and each provider probe checks the commands in that shell before it starts the provider, so no extra runner starts. A probe can run the launcher more than once. If the launcher does not report the check results, readiness stays unknown.

A resolver that routes by executable must read `providerCommand`, because `command` is `sh` during the check:

```ts fragment
launch: ({ command, providerCommand }) => ({
  args: ['exec', '--', command],
  command: selectRunnerForProvider(providerCommand),
})
```

### Route model requests through a gateway

Set `gateway` to send provider model requests through an LLM proxy. An [AI gateway](/docs/gateways) preset from `vite-hub/gateways` reads its URL and key from the environment:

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

[AI gateways](/docs/gateways) lists the presets, their variables, and `defineAiGateway()` for other endpoints. A gateway without a base URL for the Driver fails at definition time with `AGENT_R0976`.

ViteHub maps the gateway to each provider:

- Codex gets a generated `vitehub` model provider through `-c` overrides: `base_url`, `wire_api = "responses"`, `stream_max_retries = 10`, `env_key`, and `env_http_headers`. A gateway can answer 200 and then relay an upstream error, which only Codex can retry. 10 retries back off for about 3.5 minutes, against 6 seconds for the default 5. The key and headers go in `VITEHUB_GATEWAY_API_KEY` and `VITEHUB_GATEWAY_HEADER_<n>`, and launch arguments hold only the names. These overrides come after `providerSettings.launchArgs`, so they win.
- Claude Code gets `ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`, and the key in `ANTHROPIC_AUTH_TOKEN` (bearer) or `ANTHROPIC_API_KEY` (x-api-key), with the other one empty.
- OpenCode gets a `vitehub` provider in `OPENCODE_CONFIG_CONTENT`: the `@ai-sdk/openai-compatible` package, the route URL, and the model `vitehub/<model>`. The config refers to the key as `{env:VITEHUB_GATEWAY_API_KEY}`. OpenCode must start its own server, so `providerSettings.serverUrl` fails with `AGENT_OPENCODE_SERVER_GATEWAY_UNSUPPORTED`.
- Pi gets a private folder in `PI_CODING_AGENT_DIR` with a `0600` `models.json` that names a `vitehub` provider with `api: "openai-completions"` and the key as `$VITEHUB_GATEWAY_API_KEY`.
- Gemini CLI gets a private folder in `GEMINI_CLI_HOME` with a `0600` `.gemini/settings.json` that selects API-key authentication. The route URL goes in `GOOGLE_GEMINI_BASE_URL` and the key in `GEMINI_API_KEY`. ViteHub sets `GEMINI_API_KEY_AUTH_MECHANISM` to `x-goog-api-key` and puts extra headers in `GEMINI_CLI_CUSTOM_HEADERS`. A custom `x-goog-api-key` header or another header Gemini CLI cannot pass unchanged fails with `AGENT_R0976`.
- Kimi Code gets a private folder in `KIMI_CODE_HOME` with a `0600` `config.toml` that names a `vitehub` provider of type `openai`, the route URL, and the model `vitehub/<model>`. The gateway must use bearer authentication. The config reads the key from `VITEHUB_GATEWAY_API_KEY`. Headers go in `KIMI_CODE_CUSTOM_HEADERS`.
- Gemini CLI and Kimi Code never read a sign-in saved in the host Home, because ViteHub creates a fresh Home with the gateway configuration and selected Skills. ViteHub also adds the model to the session's custom models, so the harness accepts an ID that is not on its own list.
- Pi, Gemini CLI, and Kimi Code keep their sessions in this private folder, and ViteHub removes it after each Invocation. They do not resume a session, so ViteHub sends the conversation history on each Invocation.
- The other harnesses sign in to their own service, so a gateway on them fails with `AGENT_R0976`.

The gateway owns these variables. Setting one in `driver.env`, or `T3CODE_CODEX_LAUNCH_ARGS` for Codex, fails with `AGENT_R0979`. A gateway replaces `credentials` and `credentialProfile`, also those from `defineAgent({ extends })`. A `launch` wrapper gets the variable names in `requiredEnvironment`, so SSH runners forward them. Inspection shows the gateway name and `executionAuthority.credentials: "provisioned"`. `agent.status()` does not cache results for an Agent with a gateway.

ViteHub does not forward host variables such as `OPENAI_API_KEY`, `ANTHROPIC_BASE_URL`, or `CLIPROXY_API_KEY`. Pass them through a gateway or `driver.env`.

A gateway changes where requests go, not the protocol. It must accept OpenAI Responses requests from Codex, Anthropic Messages requests from Claude Code, Gemini API requests from Gemini CLI, and Chat Completions requests from OpenCode, Pi, and Kimi Code. `model` must be an ID it accepts. OpenCode, Pi, and Kimi Code select the model in the gateway configuration, so they need `model` with a gateway, or fail with `AGENT_R0976`. [AI gateways](/docs/gateways/agents#routes-for-each-harness) lists the route that each preset gives each harness.

::warning
The key and headers are in the provider environment, so the provider's commands can read them. Treat a gateway key as visible to the Agent. Use API keys: [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) do not permit routing a Claude subscription sign-in through a proxy.
::

### Run in an existing directory

Each Invocation gets a new temporary working directory by default. Set `cwd` to run in a directory that your app prepares, such as a throwaway checkout that is also the Workspace's local store root:

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: codexDriver({
    cwd: '/srv/review/checkout',
    permissions: 'allow-edits',
  }),
})
```

`cwd` takes an absolute or relative path, or a per-Invocation resolver. Relative paths resolve from the process working directory. If the result is not an existing directory, the Invocation fails with `AGENT_R0939` before the provider starts. A `launch` resolver gets it as `cwd`.

The directory is the working copy. ViteHub materializes Workspace Sources (outside file sets a Workspace mounts) but starts no Workspace session: no file copy, Git baseline, diff, write-back, or removal. It restores generated instruction files when the provider stops. Skills never go into the directory. In a Git repository root, Git ignores those files during the run, so provider commits skip them. Title and progress summary runs ignore `cwd`. Your app owns the directory's contents, cleanup, and isolation between concurrent Invocations. Inspection shows whether `cwd` is static or dynamic, without resolving it.

### Temporary files

Each Invocation on this host gets its own temporary directory in `TMPDIR`, `TMP`, and `TEMP` for the provider, its commands, and a `launch` wrapper. Test fixtures, tool caches, and the Node.js compile cache stay out of the shared host directory. ViteHub removes it when the Invocation ends, even after a failure, abort, or timeout, or a later Invocation removes it once the dead owner process is confirmed. Set `TMPDIR` in `env` to use another directory, which ViteHub does not remove. A Sandbox Invocation uses the Sandbox's temporary directory.

### Give the provider its Skills

The provider reads Skills from two places. It reads the Skills of its working directory natively: `.agents/skills` and `.codex/skills` for Codex, `.claude/skills` for Claude Code. ViteHub writes every other Skill to one private folder per Invocation, outside the working directory:

- Agent-owned Skills from `server/agents/<name>/skills/`.
- Workspace Skills under a skill root that the provider does not read, such as an `.agents/skills` Skill for Claude Code.
- Skills of the outer Workspace root when the provider runs in a nested pull request checkout.
- Skills inside mounted Sources, such as `portal/.agents/skills/customer-deploy` for a Source mounted at `portal`.

Codex loads the folder as an extra skill root through `skills/extraRoots/set`. Claude Code reads its `.claude/skills` through `--add-dir`. ViteHub skips Skill names that these two Drivers already read in their working directory. With a gateway, Gemini CLI and Kimi Code get the Skills in their private Home instead: `<GEMINI_CLI_HOME>/.gemini/skills` and `<KIMI_CODE_HOME>/skills`. They apply their own discovery and precedence rules for native workspace Skills. ViteHub keeps the private Home copy available even if a same-name workspace Skill exists on disk but the harness does not load it. The folder is next to the Invocation's temporary directory and is removed with it. A `launch` wrapper that starts the provider on another host must make the temporary directory of the ViteHub host (`os.tmpdir()`) available at the same path, as it does for the working directory. A Sandbox Invocation writes the same Skills to the provider's Home skill root instead.

When selecting the Skills it delivers, ViteHub takes the first folder for each name: first working-directory Skills from roots the provider does not read, then Agent-owned Skills, then the outer Workspace root, then the Sources in declaration order. An Agent-owned Skill replaces a Source Skill with the same name, with all its files.

A Source with `materialize: 'none'` still gives its Skills. ViteHub adds startup Sources named `__vitehubSourceSkills:<key>:<skill-root>` that fetch only the `.agents/skills`, `.codex/skills`, and `.claude/skills` folders of the Source and mount each at its Skill directory, so the Console file tree shows them under the Source's mount. A GitHub Source fetches only those paths. A Source whose type has no `subset()` method gives Skills only when it is materialized. Set `skills: false` on a Source binding to keep its Skills out:

```ts [server/agents/support/agent.ts] fragment
workspace: {
  materialize: 'none',
  sources: {
    portal: github({ repo: 'acme/portal' }),
    k8s: { source: github({ repo: 'acme/k8s' }), skills: false },
  },
},
```

> [!WARNING]
> Breaking change: earlier releases wrote Skills into the working directory and copied each Skill to `.agents/skills`, `.codex/skills`, and `.claude/skills`. A pull request checkout now keeps only its own files. Codex must support `skills/extraRoots/set` in `codex app-server`.

### Provision the project toolchain

Set `toolchain` when the project pins its own Node.js and package manager. It uses the same declaration as [`sandbox.toolchain`](/docs/agents/sandboxes#provision-nodejs-and-the-package-manager):

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: codexDriver({
    permissions: 'allow-all',
    toolchain: 'project',
  }),
})
```

After ViteHub prepares the pull request checkout, the Workspace, or `cwd`, it reads the pins there, installs them under `$XDG_CACHE_HOME/vitehub/toolchains`, and checks `node -v` and the package manager version. The toolchain `bin` directories come first in `PATH` for the provider, its commands, and Workspace commands. With a pull request mounted below the Workspace root, ViteHub reads that mount. A `launch` launcher gets the same `PATH`, so it must run on this host. Provider CLIs that start through `#!/usr/bin/env node`, such as the npm Codex package, also use the project's Node.js. Title and progress summary runs install no toolchain.

With `toolchain`, `status()` does not report `node`, `npm`, `npx`, `pnpm`, `pnpx`, `yarn`, or `yarnpkg` as missing, because the toolchain exists only after an Invocation prepares its checkout. With `sandbox`, use `sandbox.toolchain`. The Agent rejects `driver.toolchain` with `AGENT_R0972`.

### Provider options

Threads resume with the provider's opaque cursor. ViteHub turns provider output into Invocation events: text, reasoning, native and Capability tool activity, approvals, provider questions, usage, warnings, errors, and the final state.

| Option | Purpose |
| --- | --- |
| `credentialProfile` | Codex only. Stable Home name. Requires `credentials`. Stored under `.vitehub/data/codex/<credentialProfile>`. |
| `isolated` | Codex only. `true` gives each Invocation an empty `HOME` and Codex Home, and turns off plugins, apps, browser use, computer use, image generation, and bundled Skills. See [Run Codex in isolation for evals](#run-codex-in-isolation-for-evals). Defaults to `false`. |
| `credentials` | Codex only. `auth.json` string, sealed Server Env value, or per-Invocation resolver. Inspection shows that it is set, without resolving it. |
| `reasoningEffort` | Codex only. A non-empty effort the model supports, such as `"low"`, `"high"`, or `"xhigh"`. Requires `model`. |
| `reasoningSummary` | Codex only. `"auto"`, `"concise"`, `"detailed"`, or `"none"`. Requires `model`. |
| `workspaceWrite` | Codex only. `{ network?, packageCaches? }`, both `false` by default. With `"allow-edits"` or `"allow-edits-unattended"`, Codex runs commands in its `workspace-write` sandbox, which has no network and can write only inside the working directory. `network: true` allows network access, for example to install packages. `packageCaches: true` also allows writes to the package manager store and caches where the provider runs, in the host Home or the Sandbox Home: `npm_config_store_dir`, `npm_config_cache_dir`, `~/.local/share/pnpm`, `~/.cache/pnpm`, `~/.cache/node/corepack`, and `~/.npm`. Other permissions ignore it. |
| `model` | Optional provider model id. |
| `env` | Values or a per-Invocation resolver, resolved once. Otherwise the provider gets only host paths, locale, and user-directory variables, not app secrets. `TMPDIR`, `TMP`, and `TEMP` point to a [temporary directory for the Invocation](#temporary-files) unless `env` sets them. |
| `execution.attachments.maxBytes` | Positive image attachment budget per Invocation. Defaults to 25 MiB, shared by inline and lazy images. |
| `instructions` | Added to the colocated instructions. |
| `launch` | Provider command wrapper or per-Invocation resolver. Gets the executable, working directory, environment, and abort signal. |
| `cwd` | Existing directory or per-Invocation resolver. No Workspace session, write-back, or removal. See [Run in an existing directory](#run-in-an-existing-directory). |
| `permissions` | `"ask"`, `"allow-edits"`, `"allow-edits-unattended"`, or `"allow-all"`. Defaults to `"ask"`. `"allow-edits-unattended"` keeps edit mode and denies native escalation without a prompt. Host-bound MCP tools keep their own authorization. Only an explicit `"allow-all"` skips approval. |
| `providerSettings` | Advanced runtime settings. They override the installed Codex executable fallback. |
| `requirements` | Commands that `status()` checks, reported in `missingCommands`. In a child Agent, a function gets the inherited list: `inherited => [...inherited, 'kubectl']`. |
| `sessionLog` | File path or per-Invocation resolver for the provider runtime event log. ViteHub never deletes it, and the run result reports it. See [Keep the session log](#keep-the-session-log). |
| `sessionStorePath` | SQLite file for session cursors, so threads continue after a restart on the same persistent volume. |
| `toolchain` | `"project"` or `{ node, packageManager, fallbackNode }`. Installs the project's pinned Node.js and package manager. See [Provision the project toolchain](#provision-the-project-toolchain). |
| `output` | Structured output contract. |
| `capacity` | Static or adaptive concurrency and queue limits for this process. |

Provider Drivers fail explicitly with model-specific Provider Tool contributions, Cloudflare Agents, Deno, or Workspaces on Windows. Workspace-scoped Skills and Capability tools work.

## Harness Drivers

`vite-hub/agent` has one Driver for each harness that the provider runtime starts. Codex and Claude Code support every option on this page. The other harnesses run with fewer controls.

| Id | Driver | CLI | Install | Gateway route | Variables that the Driver sets | Live turn tested |
| --- | --- | --- | --- | --- | --- | --- |
| `codex` | `codexDriver()` | `codex` | `pnpm add @openai/codex@0.169.0` | `codex` (OpenAI Responses) | With a gateway: `T3CODE_CODEX_LAUNCH_ARGS`, `VITEHUB_GATEWAY_API_KEY`, `VITEHUB_GATEWAY_HEADER_<n>`. With `credentials`: `CODEX_HOME`. | Yes |
| `claude-code` | `claudeCodeDriver()` | `claude` | `pnpm add @anthropic-ai/claude-agent-sdk@0.3.321` | `claude-code` (Anthropic Messages) | With a gateway: `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY`, `ANTHROPIC_CUSTOM_HEADERS` | Yes |
| `gemini` | `geminiDriver()` | `gemini`, over ACP | From the ACP registry, or `npm install -g @google/gemini-cli` | `gemini` (Gemini API) | With a gateway: `GEMINI_CLI_HOME`, `GEMINI_API_KEY`, `GEMINI_API_KEY_AUTH_MECHANISM`, `GOOGLE_GEMINI_BASE_URL`, `GEMINI_CLI_CUSTOM_HEADERS` | Yes, `gemini-3.8-flash-high` through CLIProxyAPI |
| `antigravity` | `antigravityDriver()` | `agy` | The Antigravity CLI, signed in with Google | None, native sign-in | None | Recorded fixture |
| `opencode` | `opencodeDriver()` | `opencode` | `npm install -g opencode-ai` | `openai-compatible` (Chat Completions) | With a gateway: `OPENCODE_CONFIG_CONTENT`, `VITEHUB_GATEWAY_API_KEY`, `VITEHUB_GATEWAY_HEADER_<n>` | Yes, `claude-haiku-5-5` through CLIProxyAPI |
| `cursor` | `cursorDriver()` | Cursor SDK | `pnpm add @cursor/sdk` | None, `CURSOR_API_KEY` | None | No |
| `grok` | `grokDriver()` | `grok` | `npm install -g @xai-official/grok`, then `grok login` | None, native sign-in | None | No |
| `pi` | `piDriver()` | `pi` | `npm install -g @earendil-works/pi-coding-agent` | `openai-compatible` (Chat Completions) | With a gateway: `PI_CODING_AGENT_DIR`, `VITEHUB_GATEWAY_API_KEY`, `VITEHUB_GATEWAY_HEADER_<n>` | No |
| `kimi` | `kimiDriver()` | Kimi Code, `kimi acp` | From the ACP registry, or `npm install -g @moonshot-ai/kimi-code` | `openai-compatible` (Chat Completions) | With a gateway: `KIMI_CODE_HOME`, `VITEHUB_GATEWAY_API_KEY`, `KIMI_CODE_CUSTOM_HEADERS` | No |
| `kiro` | `kiroDriver()` | `kiro-cli` | The Kiro CLI, then `kiro-cli login` | None, native sign-in | None | No |
| `fx` | `fxDriver()` | `fx` | The fx CLI, then `fx login` | None, native sign-in | None | No |
| `muse` | `museDriver()` | `muse` | The muse CLI, then `muse login` | None, native sign-in | None | No |
| `acp` | `acpDriver({ agentId })` | Any agent in the ACP registry | From the ACP registry | None, native sign-in | None | No |

A live turn is one Invocation that writes a file and reads it back with a shell command. Every Driver also sets `TMPDIR`, `TMP`, and `TEMP` to the [temporary directory of the Invocation](#temporary-files).

All harnesses except Codex and Claude Code have these limits:

- ViteHub cannot enforce `permissions` in them, so they need `permissions: 'allow-all'`. Other values fail with `AGENT_R0470`. Set it only if you trust the harness to run native actions without ViteHub approval.
- They do not run in a [Sandbox](#run-a-provider-driver-in-a-sandbox). `sandbox` fails with `AGENT_R0955`.
- They do not take the Codex options `credentials`, `credentialProfile`, `isolated`, `reasoningEffort`, `reasoningSummary`, and `workspaceWrite`, which fail with `AGENT_R0477`.
- Only [Gemini CLI](#gemini-cli) and [Kimi Code](#kimi-code) with a gateway receive Agent-owned Skills, in their private Home. For the others, Agent-owned Skills fail with `AGENT_SKILL_DELIVERY_UNSUPPORTED`; install Skills in the harness's native Skills directory instead.
- Only Codex runs on the [AI emulator](#run-on-the-ai-emulator). With `VITEHUB_MODELS=emulate`, the others fail with `AGENT_MODELS_EMULATE_CLAUDE_CODE_UNSUPPORTED`, as Claude Code does.
- Self-hosted builds bundle only the Codex and Claude Code packages. Install the other CLIs on the host. ACP agents (Gemini CLI, Kimi Code, and `acpDriver()`) install from the ACP registry. Set `providerSettings.binaryPath` to run an installed copy.

Without a gateway, ViteHub passes the host's Home variable of the harness to it, so a sign-in on the host works: `CODEX_HOME`, `GEMINI_CLI_HOME`, `GEMINI_HOME` for Antigravity, `OPENCODE_CONFIG_DIR`, `CURSOR_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR`, `KIMI_CODE_HOME`, and `FX_HOME`. Put API keys in `driver.env`, because ViteHub does not forward other host variables.

### Codex

`codexDriver()` supports every option on this page. Read [Use a provider-backed Driver](#use-a-provider-backed-driver).

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: codexDriver({ model: 'gpt-5.5' }),
})
```

### Claude Code

`claudeCodeDriver()` supports every option on this page except the Codex options. It reads `.claude/skills` and `CLAUDE.md`.

```ts [server/agents/review/agent.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: claudeCodeDriver({ permissions: 'allow-edits' }),
})
```

### Gemini CLI

`geminiDriver()` runs the Gemini CLI over ACP. It reads `GEMINI.md` and `.gemini/skills`. With a gateway, it sends requests to the gateway's `gemini` route, which `cliproxy()`, `google()`, and `litellm()` serve. `model` is optional. Set it to an ID that the gateway serves.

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

`google()` reads `GEMINI_API_KEY` and sends requests to the Gemini API. With `driver.gateway`, ViteHub runs the CLI with `GEMINI_CLI_HOME` set to a private folder whose settings select Gemini API key authentication. Use the key for the configured gateway; a saved Google sign-in cannot authenticate to the proxy. The settings file holds no key. The key stays in the provider environment, as [Route model requests through a gateway](#route-model-requests-through-a-gateway) explains.

Without a gateway, set `GEMINI_API_KEY` in `driver.env` for Gemini API key authentication, or use the sign-in in the host's `GEMINI_CLI_HOME` for direct access.

### Antigravity

`antigravityDriver()` runs the Antigravity CLI, `agy`. Sign in with Google on the host, or set `providerSettings.authMethod` to `'gemini-api-key'` and `providerSettings.apiKey` to the key.

```ts [server/agents/review/agent.ts]
import { antigravityDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: antigravityDriver({ permissions: 'allow-all' }),
})
```

### OpenCode

`opencodeDriver()` runs OpenCode. With a gateway, set `model` to an ID that the gateway serves. ViteHub writes the provider configuration, as [Route model requests through a gateway](#route-model-requests-through-a-gateway) shows.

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

Without a gateway, OpenCode uses its own configuration and `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `OPENROUTER_API_KEY` from `driver.env`.

### Cursor

`cursorDriver()` runs the Cursor agent through `@cursor/sdk`. Install the SDK next to `vite-hub/agent`. `launch` fails with `AGENT_R0956`.

```ts [server/agents/review/agent.ts]
import { cursorDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: cursorDriver({
    env: { CURSOR_API_KEY: process.env.CURSOR_API_KEY },
    permissions: 'allow-all',
  }),
})
```

### Grok

`grokDriver()` runs the Grok CLI. Run `grok login` on the host, or set `XAI_API_KEY`.

```ts [server/agents/review/agent.ts]
import { defineAgent, grokDriver } from 'vite-hub/agent'

export default defineAgent({
  driver: grokDriver({
    env: { XAI_API_KEY: process.env.XAI_API_KEY },
    permissions: 'allow-all',
  }),
})
```

### Pi

`piDriver()` runs the Pi coding agent. With a gateway, set `model` to an ID that the gateway serves. Pi then does not resume its session, and ViteHub sends the conversation history on each Invocation.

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

`kimiDriver()` runs [Kimi Code](https://moonshotai.github.io/kimi-code/) over ACP, with `kimi acp`. With a gateway, it sends Chat Completions requests to the gateway's `openai-compatible` route and needs `model`, an ID that the gateway serves. Without `model`, it fails with `AGENT_R0976`.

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

`cliproxy()` and the other presets with an `openai-compatible` route and bearer authentication work the same way. ViteHub runs Kimi Code with `KIMI_CODE_HOME` set to a private folder whose `config.toml` names only the gateway provider and model, so Kimi Code never reads the host sign-in. The config reads the key from an environment variable and holds no key.

Without a gateway, run `kimi login` on the host. ViteHub passes the host's `KIMI_CODE_HOME` to Kimi Code.

### Kiro

`kiroDriver()` runs `kiro-cli`. Run `kiro-cli login` on the host, or set `KIRO_API_KEY`.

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

`fxDriver()` runs the fx CLI. Run `fx login` on the host. The Driver passes `FX_HOME` from the host.

```ts [server/agents/review/agent.ts]
import { defineAgent, fxDriver } from 'vite-hub/agent'

export default defineAgent({
  driver: fxDriver({ permissions: 'allow-all' }),
})
```

### Muse

`museDriver()` runs the muse CLI. Run `muse login` on the host, or set `META_API_KEY`.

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

`acpDriver({ agentId })` runs an agent from the Agent Client Protocol (ACP) registry. `agentId` is its registry ID, with lowercase letters, numbers, `.`, `_`, and `-`, or the Agent fails with `AGENT_R0492`. The agent signs in to its own service.

```ts [server/agents/review/agent.ts]
import { acpDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: acpDriver({ agentId: 'cline', permissions: 'allow-all' }),
})
```

## Run a provider Driver in a Sandbox

Set `sandbox` to start the provider in a [Sandbox](/docs/agents/sandboxes), an isolated command environment that supplies the working tree, private Home, environment, and boot checks per Invocation:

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

The runtime stays in the ViteHub process. Only the provider command runs in the Sandbox. ViteHub adds that command to the Sandbox requirements and writes instructions and Skills to the Sandbox Home. `driver.env` reaches the provider. The Driver rejects `launch`, `credentials`, and `credentialProfile`, and the Agent rejects `workspace`, so put credentials in the Sandbox. A Sandbox session lasts one Invocation, so threads do not resume.

### Cloudflare Workers

Provider Drivers start local processes, so they cannot run in a Cloudflare Worker. Deploy them to a Node.js host. Worker builds leave out the provider runtime and `@t3tools/provider-runtime` through the `workerd` and `worker` package conditions of `@vite-hub/agent`. Apps with only `{ model }`, `{ run }`, or `{ ask }` Drivers never bundle it.

Only the provider Driver factories, such as `codexDriver()` and `geminiDriver()`, import the runtime, so the build finds every provider Driver, also from a variable, preset, layer, or the `title()` and `progressSummary()` Capabilities. A Worker build that contains one fails with `AGENT_B0019`. In development, a Worker Invocation that selects one fails with `AGENT_R0928`.

## Adaptive process capacity

Self-hosted Node apps can admit work by current machine load instead of a fixed limit. Share one capacity object between the Agents that use the same host:

```ts [server/agent-capacity.ts]
import { createProcessAgentCapacity } from 'vite-hub/agent/process'

export const agentCapacity = createProcessAgentCapacity({
  concurrency: 6,
  queue: { maxPending: 100, timeout: 30 * 60_000 },
})
```

`concurrency` is the hard maximum. Under CPU or memory pressure, ViteHub admits fewer new Invocations. Active ones continue, the queue stays FIFO, and admission resumes after recovery. Linux uses cgroup v2 limits, memory events, and pressure stall information when available. Other hosts use Node's available-memory and parallelism signals. A failed sample, or one slower than `sampleTimeoutMs` (default one second), uses `fallbackConcurrency` (default one). `vitehub agent get` shows the current limit, hard maximum, queue depth, and sampling reason.

## Use a custom run Driver

Use `driver.run` when your code makes the result without a model loop.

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

An explicit string `prompt` wins. Otherwise, the callback gets the text of the prepared user message identified by `run.messageId`, or the latest prepared user message if that ID does not match a user message. If the selected message has no text, `prompt` is `undefined`. The callback also receives prepared input, messages, tools, Workspace access, invocation context, and the resolved Invoker as `invoker`. A custom run callback may call a model internally, but ViteHub treats that execution and usage as application-owned behavior.

ViteHub cannot stop this callback. On cancel, `input.abortSignal` aborts and the result shows `notEnforcedBy: 'run'`. Pass the signal to your I/O or throw `input.abortSignal.reason` to stop. Model and provider Drivers stop on cancel. See [Cancel an invocation](/docs/agents/invocations#cancel-an-invocation).

Read [Instructions](/docs/agents/instructions) for model-facing behavior and [Workspace context](/docs/agents/workspace-context) for files and writeback.

## Use an external Driver

Use `driver: 'external'` when Codex, Claude Code, or another tool runs the Agent outside the app, such as on a laptop or a CI runner. The app keeps the Agent's description, Workspace, and Invocation journal, so the Console shows the Agent and its imported runs.

```ts [server/agents/coding-agent.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  description: 'Codex or Claude Code, building Nuxt projects from a product spec.',
  workspace: 'meetups',
  driver: 'external',
})
```

Write the runs to the journal with [`importAgentSession()`](/docs/agents/invocations#import-a-session-that-ran-elsewhere). An external Agent has no runtime. `runAgent()`, `streamAgent()`, and `startAgentInvocation()` fail with `AGENT_EXTERNAL_DRIVER_RUN` before they write a record, and a `runtime` option fails with `AGENT_EXTERNAL_DRIVER_RUNTIME`. ViteHub makes no Workflow for it, so a Workflow can use the same name. A Workspace command such as `vitehub agent dev --agent coding-agent "!pnpm test"` does not start the Driver, so it still runs.

## Use an ask Driver

Use `driver.ask` when the Agent only answers a few typed questions, such as a label or a score. It runs no chat model, tools, or instructions. It sends the questions to [TypeSafe Jev](https://typesafe.ai) through the `advocaat` client, in fixed-order sequential batches when one request is too large. For each question, the shared state, the question, and request overhead must fit below 30,000 bytes, or the Invocation fails. An empty question map skips Jev.

Install the client, an optional peer dependency:

```sh
pnpm add advocaat
```

It asks through the [`typesafe()` AI gateway](/docs/gateways), which reads `TYPESAFE_API_KEY`. Set `gateway` to use Vercel or Cloudflare AI Gateway:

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

Build the questions with `ask`:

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

The answers are the Invocation output, and their type comes from the questions. `runAgent()` returns a tuple, so destructure it and read `result.output`:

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

No output schema or parsing is necessary.

Jev reads the Invocation `data` when a caller sets it, else the prompt text, else the latest user message. Pass a function to build the questions for each Invocation. It receives the same context as `driver.run`. This one reads the labels from Server Env:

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

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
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
  }), nitro()],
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

| Builder | Answer |
| --- | --- |
| `ask.choice(instructions, criteria)` | `{ choice, confidence, probabilities }`. `criteria` maps labels to descriptions, or lists 2 to 255 labels. |
| `ask.switch(instructions, criteria)` | The label only. |
| `ask.score(instructions, levels)` | `{ score, ratio, confidence, legend, probabilities }` for 2 to 10 ordered levels. |
| `ask.chance(instructions, criteria?)` | `{ chance }`, the probability of yes. |
| `ask.if(instructions, { threshold? })` | `true` when the probability of yes is above `threshold`, between `0` and `1`, default `0.5`. |

State, instructions, and criteria accept JSON. Root numbers and booleans become text for the `advocaat` Entry contract. Nested ones stay native. Score legends keep the level descriptions.

`driver.ask` accepts only `ask`, `capacity`, and `gateway`. A gateway that cannot answer Jev, such as `cliproxy()`, fails at definition time with `AGENT_R1013`. The gateway retries transient failures. A missing `advocaat` or a missing or rejected key fails the Invocation with a `GATEWAYS_` code. See [AI gateway errors](/docs/gateways/limits-and-errors#errors).

The Console and `vitehub agent get` show the Driver kind as `ask`.

Each question is a trace step, so the journal and Console show what Jev was asked and answered:

| Observation | Attributes |
| --- | --- |
| `agent.tool.start` | `tool.input`: the question sent to Jev |
| `agent.tool.finish` | `tool.output`: the answer. `ask.answer`: the label, score, chance, or boolean. `ask.probabilities`, `ask.confidence`, `ask.model`, `tool.durationMs` |
| `agent.tool.error` | `tool.error`, `error.status`, `error.requestId` for each question of a failed request |
| `agent.usage.recorded` | One per Jev request: `usage.model`, `usage.inputTokens`, `usage.outputTokens`, `usage.totalTokens`, `ask.durationMs` |

Each Jev request is one call (`model`, `provider`, `usage`) in the usage record. `event.invocation.usage` in `agent:finish` and `usage.record` on `agent.invocation.finish` sum the tokens and name the model when all requests share it. The Console cost table reads it, as for Codex. To price it, add [`usage({ pricing })`](/docs/agents/capabilities/usage) to the Agent.

`agent.tool.*` observations carry `tool.id` `ask:<key>`, `ask.key`, `ask.type`, `ask.batch.index`, `ask.batch.count`, and `ask.batch.size`. The shared state is `input.data` (or the prompt) on `agent.invocation.start`, and the answers are `result.output` on `agent.invocation.finish`. A metadata-only journal keeps `tool.input`, `tool.output`, `input.data`, and `result.output` only when `metadataContent` lists them, as the Console journal does. No credentials or request headers are recorded.

### Provider exit evidence

To save the final checkout HEAD in host-owned state, return `onExit({ cwd, abortSignal })` from a `launch` resolver. ViteHub calls it once after the provider and Workspace commands stop, before it restores generated files or deletes the working directory. Title generation and other auxiliary runs skip it. It also runs after a failed or cancelled turn once shutdown completes, and a cancel can return before that. Its signal has its own teardown deadline: stop all I/O when it aborts. A throw fails cleanup, but the directory is still removed.

ViteHub skips the callback when shutdown fails or passes the cleanup deadline, and during inspection. Treat missing evidence as unknown.

::warning
The callback does not verify model claims, grant push authority, or survive a host crash. For durability, validate the checkout in host code and save the result before returning.
::
