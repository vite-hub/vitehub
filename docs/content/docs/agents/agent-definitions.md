---
title: Agent Definitions
description: Declare how one Agent runs, what it can use, and how callers reach it.
navigation.order: 10
navigation.group: Define
icon: i-lucide-file-user
navigation.kind: Reference
---

An Agent Definition is one configuration object that describes an Agent. It picks an [Agent Driver](/docs/agents/agent-drivers), attaches Capabilities and Workspace files, and sets optional Channels, Invoker rules, hooks, and hosted execution.

ViteHub discovers definitions in `server/agents`. Both `server/agents/support.ts` and `server/agents/support/agent.ts` create an Agent named `support`. Every file under `server/agents` must export its Agent Definition as default. A file with no default export stops `vite dev` and the build with `AGENT_DEFINITION_EXPORT_MISSING`, so put helper files outside `server/agents`. CommonJS files can use `module.exports`.

## Define an Agent

This Agent answers a prompt with a model. Setting `runtime: false` keeps it inline in the request process even if the app enables Workflow.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  runtime: false,
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: 'Answer support questions. Say when you need more information.',
  },
})
```

Set up [model credentials](/docs/agents/agent-drivers#use-a-model-backed-driver) first, or start with [First Agent](/docs/getting-started/first-agent) for a run with no model and no API key. To run this model Agent in dev and tests with no AI key, see [Run Agents with no AI key](/docs/agents/no-ai-key).

### Choose a Driver

Every Agent Definition sets one `driver`. Pick the form that fits the task.

| Driver | Config in `driver` | Best for |
| --- | --- | --- |
| [Model-backed](/docs/agents/agent-drivers#use-a-model-backed-driver) | `{ model, instructions }` | Support replies, extraction, structured output, and Capability tools |
| [Custom run](/docs/agents/agent-drivers#use-a-custom-run-driver) | `{ run }` | Plain TypeScript logic with no model loop |
| [Ask](/docs/agents/agent-drivers#use-an-ask-driver) | `{ ask }` | Fast typed questions answered by TypeSafe Jev |
| [External](/docs/agents/agent-drivers#use-an-external-driver) | `'external'` | Runs created outside the app and imported into the journal |
| [Provider-backed](/docs/agents/agent-drivers#use-a-provider-backed-driver) | `codexDriver()` or `claudeCodeDriver()` | Coding agent CLIs with their own loop, tools, and approvals |

Provider Drivers default to `permissions: 'ask'`, so provider actions wait for approval until you change it. [Agent Drivers](/docs/agents/agent-drivers) covers every Driver and options such as `codexDriver({ model: 'gpt-5.5' })`.

Read [Run an Agent](/docs/agents/invocations#run-an-agent) to call this file from a route, or [Build a chat app](/docs/agents/build-a-chat-app) to connect it to a browser UI.

## Choose hosted execution

[Run an Agent](/docs/agents/invocations#run-an-agent) with `runAgent()` or `streamAgent()` to run it **inline** in the calling process. A restart interrupts that call, whatever you set in `runtime`.

For generated Agent routes and Channels, the app decides where each turn runs. Set `workflow: true` or add a Workflow Definition to enable [Workflow](/docs/workflow). Defining an Agent alone leaves Workflow off.

| App and Agent settings | Where the turn runs |
| --- | --- |
| Workflow is off | Inline in the request process |
| Workflow is on and the Agent sets `runtime: false` | Inline in the request process |
| Workflow is on and the Agent omits `runtime` | On the host's default Agent runtime |
| Workflow is on and the Agent sets `runtime: agentWorkflow('support')` | Under the named Workflow identity on supported hosts |

OpenWorkflow (the default on Node and Docker) and Cloudflare Workflows store durable turns. Vercel's default driver runs Agent turns inline. Other hosts may need an explicit Workflow `driver`. See [Workflow hosts](/docs/workflow/hosts) and [what happens when a turn stops](/docs/agents/invocations#scheduled-results-and-process-recovery).

## Add abilities and context

Capabilities decide which tools the Driver can call. Workspace context decides which files and Sources (mounted file sets, such as this project's Markdown) are available.

```ts [server/agents/support/agent.ts]
import { defineAgent } from 'vite-hub/agent'
import { workspaceShell } from 'vite-hub/agent/capabilities'
import { glob } from 'vite-hub/workspace'

export default defineAgent({
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: 'Answer from the docs Workspace. Say when the answer is absent.',
  },
  capabilities: [workspaceShell({ mode: 'read' })],
  workspace: {
    sourceRootDir: process.cwd(),
    sources: {
      docs: glob({ cwd: '.', include: ['docs/content/**/*.md'] }),
    },
  },
})
```

A Workspace alone gives model and custom Drivers no file access, so add a Capability such as `workspaceShell()`. Provider Drivers receive the Workspace directly as their working directory. Capabilities still control extra tools and Invocation behavior.

When a model calls a known tool with arguments that fail its schema, an AI SDK model Driver makes one output-only correction call. That call cannot pick another tool or run a provider-defined tool. Set `driver.execution.repairToolCall: false` to turn it off.

## Bound an Invocation budget

The top-level `budget` option limits tokens and cost for one Invocation (one run of the Agent). It adds the same `budget` Capability that you can place in `capabilities` and inspects the same way.

```ts [server/agents/review.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  budget: {
    tokens: { total: 80_000, output: 12_000 },
    usd: '0.10',
    mode: 'observe',
  },
})
```

The default `observe` mode records limits and any overrun in the `budget` finish extension. `mode: 'enforce'` fails an Invocation that exceeds a limit once normalized usage is available. See [Budget](/docs/agents/capabilities/budget) for provider support and how this differs from Driver capacity and host admission.

## Return structured output

Set `driver.output` when your code needs validated data instead of free text.

```ts [server/agents/triage.ts]
import * as v from 'valibot'
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: 'Classify the request and explain the next action.',
    output: {
      schema: v.object({
        priority: v.picklist(['low', 'normal', 'urgent']),
        nextAction: v.string(),
      }),
    },
  },
})
```

`runAgent()` returns the validated value as `result.output`. A schema failure fails the Invocation instead of returning unchecked text. A Workflow Run started by an Agent route keeps the validated value in its `result`.

An AI SDK model Driver retries invalid native structured output under three rules.

- It runs up to three attempts by default, with one initial call and two output-only correction calls. Set `driver.output.maxAttempts` to a positive integer to change the total, or `1` to turn corrections off.
- Corrections reuse the prepared model and provider route without replaying messages or exposing tools, so past tool effects cannot run twice. Tool results stay available as evidence within a size limit.
- Usage records include every attempt, with per-call usage, total tokens, and total cost when provider metadata or configured pricing supplies it.

Provider Drivers (`codex`, `claude-code`) and custom-run Drivers validate output once and reject `maxAttempts`, because retrying would repeat their work in a new session or call. Provider Drivers get the schema in their instructions. When the schema describes a JSON object, Claude Code also asks the model again in the same turn when the answer does not match. It checks the structure, and ViteHub checks the full schema after the turn.

## Accept structured data

Set `data` to a Standard Schema when callers pass structured values alongside or instead of model text. ViteHub validates `input.data` before Capabilities, hooks, `intercept`, and the Driver run. Invalid data fails the Invocation. `runAgent()` returns `AGENT_RUN_FAILED` with the validation error as `error.cause`, and the Driver does not run.

`data` does not replace `prompt` or `messages`. Model and provider Drivers do not read `data`, so pass model text in `prompt` or `messages`. A `prompt` also names Console sessions and gives the `title()` Capability its source text. Hooks, `intercept`, and custom-run Drivers receive the parsed value.

Call sites use the schema input type. Hooks and `intercept` get the schema output type. A custom-run Driver reads the parsed value from `input.data` as `unknown`. Schema transforms run once, before any of them.

Input hooks can change `data`, and ViteHub validates it again before the Driver runs. ViteHub detects in-place edits on arrays, plain records, `Date`, `RegExp`, `Map`, `Set`, `URL`, and `URLSearchParams`. Replace other class instances instead of mutating them, because ViteHub cannot snapshot them. Write modified values in the original schema input form, not as a transformed output.

## Finish before the Driver

Set `intercept` when your own code can finish some Invocations without calling the Driver. It receives the `agent:input` hook context plus the parsed `data`. Return `undefined` to continue to the Driver, return any other value to finish with that output, or throw an error to fail.

Without an Agent `data` schema, `intercept.data` is `input.data` when present. Otherwise a Channel-triggered Invocation uses the Trigger message validated by the Channel's `message.data` schema. Its type stays `unknown`, because direct Invocations and explicit trigger data can differ. Add an Agent `data` schema when you want a known type. A Capability trigger that selects a Channel can omit its message, leaving `intercept.data` as `undefined`.

```ts [server/agents/labeller.ts]
import * as v from 'valibot'
import { defineAgent } from 'vite-hub/agent'

const email = v.object({ from: v.string(), subject: v.string() })

const rules = [
  { rule: 'github', from: '@github.com', label: 'GitHub' },
  { rule: 'billing', from: '@stripe.com', label: 'Billing' },
] as const

export default defineAgent({
  data: email,
  // Config rules decide first. The model runs only when no rule matches.
  intercept: ({ data }) => {
    const match = rules.find(rule => data.from.endsWith(rule.from))
    return match ? { source: 'rule' as const, rule: match.rule, label: match.label } : undefined
  },
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: 'Choose one Gmail label for the email.',
    output: { schema: v.object({ source: v.literal('model'), label: v.string() }) },
  },
})
```

```ts [server/lib/sync.ts] fragment
import { runAgent } from 'vite-hub/agent'
import labeller from '../agents/labeller'

export async function labelEmail(email: { from: string, subject: string }) {
  const [error, result] = await runAgent(labeller, {
    data: { from: email.from, subject: email.subject },
    prompt: `${email.from}: ${email.subject}`,
  })
  if (error) throw error
  const output = result.output
  if (!output) throw new Error('Expected labeller output')
  // output: { source: 'rule', rule: 'github' | 'billing', label: 'GitHub' | 'Billing' } | { source: 'model', label: string }
  return output.label
}
```

The type of `result.output` is the union of the awaited `intercept` return type (excluding `undefined`) and the `driver.output` schema output. The caller narrows it using fields of each branch without parsing again.

When `intercept` returns a value, the Driver, tools, and start Capabilities do not run. `agent:finish` hooks receive the value as `result`, and the `agent.invocation.finish` trace event sets `agent.intercepted` to `true` with `result.output`. Traces keep `input.data` and `result.output` only under the `content` policy. Under `metadata`, traces keep only `input.hasData`.

The Capability pipeline and tool resolution wait for `intercept` before the first `prepare` callback or preparation hook. When `intercept` returns `undefined`, the pipeline continues in order. An intercepted Invocation skips those later phases, so `intercept` cannot see their input or context changes. Any data changed during a resumed phase is validated before the Driver runs.

A child Agent's `data` or `intercept` replaces the parent's. Schemas and interceptors do not merge.

## Extend an Agent

`extends` reuses an existing Agent Definition while giving the child its own runtime. Channels merge by key (the child entry wins), hooks merge by name (the child hook runs after the parent's), and static Capabilities merge by ID with an optional extension hook. Persistent stores stay shared when both select the same store. See [Agent presets and inheritance](/docs/presets/inheritance#extend-an-agent) for examples, merge rules, shared Skills, and Workspace discovery.

### Named presets

Pass an imported Agent Definition to `extends`. Configure its typed options through `options` or its named configuration block.

Pick a [ready-made preset](/docs/presets), or [publish your own](/docs/presets/inheritance#presets-from-a-package) with typed options and a `configure` callback.

## Definition options

| Option | Purpose |
| --- | --- |
| `extends` | Reuse one parent Definition. See [Agent presets and inheritance](/docs/presets/inheritance). |
| `options`, `configure`, `configKey` | Expose typed settings on a reusable Agent preset. |
| `driver` | Required unless inherited. Selects a model, custom run, ask, external, or coding provider Driver. |
| `capabilities` | Static list or invocation-time Capability resolver. |
| `workspace` | Declares or reuses scoped files, Sources, bindings, and access policy. |
| `sandbox` | Runs a provider Driver in a [Sandbox](/docs/agents/sandboxes) with a checkout, private Home, environment, and boot checks. Cannot be combined with `workspace`. |
| `driver.instructions` | Driver [instructions](/docs/agents/instructions). |
| `driver.output` | Validates structured Agent output. |
| `budget` | Limits tokens and cost per Invocation in `observe` or `enforce` mode. |
| `data` | Validates structured Invocation input and types `data` at call sites and in hooks. |
| `intercept` | Finishes an Invocation with app-computed output before the Driver runs. |
| `channels` | Declares named Agent Channels and generated routes. |
| `messages` | Shared delivery, streaming, concurrency, session, and transcript settings for adapter Channels. |
| `invoker` | Configures Agent Invoker profiles and resolution. |
| `runtime` | Selects inline (`false`) or Workflow-backed hosted execution. |
| `invocations` | Selects the [Invocation journal](/docs/agents/invocation-storage) and its storage policy. |
| `hooks` | Observes input, completion, failure, Capability lifecycle, or hook execution. Finish and error hooks act on the Channel message through [`event.message`](/docs/channels/hooks#act-on-the-channel-message-in-hooks). |
| `runEvents` | Publishes application-owned progress for an Invocation with a stable run ID. |
| `name`, `description`, `version` | Explicit discovery and inspection metadata. |
| `cli.capabilities` | Turns Capability-contributed CLI commands on or off. |

Read the dedicated guides for deeper configuration in [Drivers](/docs/agents/agent-drivers), [Channels](/docs/channels/agent-channels), [Trusted Invokers](/docs/agents/trusted-invokers), and [Invocations](/docs/agents/invocations).
