---
title: Invocations
description: Run, stream, cancel, validate, inspect, and troubleshoot one request to an Agent.
navigation.order: 12
navigation.group: Define
icon: i-lucide-play-circle
navigation.kind: Guide
---

An Agent Invocation is one request to an Agent. ViteHub validates input, resolves the Invoker, prepares Capabilities and Workspace context, runs the Driver, and returns or streams the result.

Start with [Agent Definitions](/docs/agents/agent-definitions) to write an Agent file, or follow [Build a chat app](/docs/agents/build-a-chat-app) for a complete browser-to-model example.

| Task | Section |
| --- | --- |
| Call an Agent and wait for the reply | [Run an Agent](#run-an-agent) |
| Stream text or UI messages to a client | [Stream an Agent](#stream-an-agent) |
| Stop a running or pending Invocation | [Cancel an invocation](#cancel-an-invocation) |
| Validate caller input before the Driver runs | [Validate input](#validate-input) |
| Fire a Capability event such as `chat.message` | [Invoke a Trigger](#invoke-a-trigger) |
| Inspect outcomes, traces, OTLP, and storage | [Observe the outcome](#observe-the-outcome) |
| Debug error codes and failed runs | [Errors](#errors) |

## What happens during an Invocation

Every Invocation moves through six stages.

| Stage | What happens |
| --- | --- |
| Entry | A route, Channel, schedule, webhook, CLI command, or script supplies input. |
| Invoker | ViteHub resolves the trusted [Agent Invoker](/docs/agents/trusted-invokers). |
| Capabilities | The Definition and invocation context pick the active abilities for this request. |
| Context | ViteHub prepares tools, policy, context values, and the Workspace Scope. |
| Execution | The Agent Driver runs the prepared request. |
| Result | ViteHub returns or streams the output and records events and usage. |

A Capability attaches tools or behavior (such as chat) to an Agent, and only Capabilities active for the request participate. The Driver executes the model, function, or coding CLI.

Keep these related concepts separate.

| Concept | What it covers |
| --- | --- |
| Channel | Message origin and delivery facts around an Invocation. A Channel can start many Invocations. |
| Workflow Run | Durable server work that a host stores and retries. An Agent turn that stops during its Driver fails instead of replaying the Driver. |
| Agent Memory | Persistent notes stored across separate Invocations. |

Run `vitehub agent get` to inspect a resolved Definition without calling a model, and `vitehub agent dev` to test an Agent through a running Vite dev server. See [Runtime policy, approvals, and traces](/docs/agents/runtime-policy) for run records.

## Run an Agent

`runAgent(agent, input, options?)` runs an Agent inline in the calling process and waits for the final result. It returns an `[error, result]` tuple and does not throw when a run fails.

```ts fragment
import { runAgent } from 'vite-hub/agent'
import support from './agents/support'

const [error, result] = await runAgent(support, {
  prompt: 'Summarize the support policy.',
})
if (error) throw error
result.text // the final text
```

The success value is an `AgentRunResult`.

| Field | Value |
| --- | --- |
| `text` | Final text. `runAgent()` drains streamed output or a `Response` body before returning. |
| `output` | Typed output from `driver.output`, `driver.ask`, `intercept`, or a `driver.run` return value. Model Drivers without an output schema leave this unset. |
| `usage`, `usageRecord`, `finishReason`, `warnings` | Execution facts reported by the Driver. |
| `raw` | Underlying Driver result or returned `Response`. |

On failure, `error.code` is `AGENT_RUN_FAILED`, `AGENT_RUN_CANCELLED`, or `AGENT_MODEL_GATEWAY_UNAUTHENTICATED`. Read `error.cause` on the server for the underlying error, such as `CHANNEL_DELIVERY_REQUIRED` or a `data` validation error. See [Errors](#errors).

### Pass the host Runtime Context

Inside an HTTP route, pass the host [Runtime Context](/docs/reference/context) as `runtimeContext`. It carries request metadata, runtime configuration, and the host `waitUntil`.

```ts [server/utils/auth.ts]
import { HTTPError } from 'vite-hub/server'
import { useAuth } from 'vite-hub/auth/server'
import type { H3Event } from 'vite-hub/server'

export async function requireAuthenticatedUser(event: H3Event) {
  const session = await useAuth(event).api.getSession({ headers: event.req.headers })
  if (!session) throw new HTTPError({ status: 401 })
  return session.user
}
```

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: 'Answer support questions. Say when you need more information.',
  },
})
```

```ts [server/api/support.post.ts]
import { defineEventHandler, HTTPError, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { runAgent } from 'vite-hub/agent'
import { getRuntimeContext } from 'vite-hub/runtime'
import support from '../agents/support'
import { requireAuthenticatedUser } from '../utils/auth'

export default defineEventHandler(async (event) => {
  const { prompt } = await readValidatedBody(event, body => v.parse(v.object({ prompt: v.string() }), body))
  const user = await requireAuthenticatedUser(event)

  const [error, result] = await runAgent(support, {
    prompt,
    context: {
      invoker: {
        id: user.id,
        kind: 'customer',
        label: user.email,
      },
    },
  }, { runtimeContext: getRuntimeContext(event) })
  if (error) throw new HTTPError({ status: 500, message: error.why })
  return { text: result.text }
})
```

- `support` uses a model Driver, so it needs an AI key. To run it in dev and tests with no key, see [Run Agents with no AI key](/docs/agents/no-ai-key).
- `requireAuthenticatedUser` in `server/utils/auth.ts` is an application helper, not a ViteHub export. Authenticate the request before passing `context.invoker`, which sets the trusted [Agent Invoker](/docs/agents/trusted-invokers).
- The third-argument option is named `runtimeContext` (not `context`) because `input.context` holds Invocation context values read by instructions and hooks, such as `context.customInstructions`.
- Without `runtimeContext`, `runAgent()` creates a fresh memo cache and run ID, uses the `unknown` runtime, and waits for `waitUntil()` background work before returning. A background failure returns `AGENT_RUN_FAILED`, though an invocation failure takes priority if both fail. When `runtimeContext.waitUntil` is present, the host owns background work and `runAgent()` returns right away.
- `runAgent()` always runs inline, regardless of the Agent's `runtime` setting. Generated Agent routes and Channels start Workflow runs for Workflow-backed Agents. Use [`startAgentInvocation()`](/docs/agents/controlled-child-invocations) to start a run you can inspect or cancel later.

## Stream an Agent

Use `streamAgent(agent, input, options?)` when a chat UI or server consumer needs incremental output. It returns `[error, stream]`.

```ts [server/api/support-stream.post.ts]
import { defineEventHandler, HTTPError, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { streamAgent } from 'vite-hub/agent'
import { getRuntimeContext } from 'vite-hub/runtime'
import support from '../agents/support'

export default defineEventHandler(async (event) => {
  const { prompt } = await readValidatedBody(event, body => v.parse(v.object({ prompt: v.pipe(v.string(), v.minLength(1)) }), body))

  const [error, response] = await streamAgent(support, { prompt }, {
    output: 'ui-message-stream',
    runtimeContext: getRuntimeContext(event),
  })
  if (error) throw new HTTPError({ status: 500, message: error.why })
  return response
})
```

`output: 'ui-message-stream'` returns a `Response` carrying an AI SDK UI message stream for chat clients. Omit `output` to get an `AsyncIterable<StreamEvent>` of typed ViteHub events.

```ts fragment
const [error, events] = await streamAgent(support, { prompt })
if (error) throw error
for await (const event of events) {
  if (event.type === 'text-delta') process.stdout.write(event.text)
}
```

- The `[error, stream]` tuple covers startup. Later errors during stream reads reach the stream consumer, and an AI Gateway credential rejection emits a typed `error` event with `code: 'AGENT_MODEL_GATEWAY_UNAUTHENTICATED'`.
- Streaming routes must pass a real host `waitUntil` through `runtimeContext`, because work scheduled while reading or cancelling the stream happens after the route returns. See [Runtime Context](/docs/reference/context#background-work-and-cleanup).
- The stream finishes when the consumer reads to the end, cancels it, or receives an error. Stopping reads early also stops observing completion.

## Cancel an invocation

You can stop a run in two ways.

- **In-process callers** pass an `AbortSignal` as `abortSignal` in the input to `runAgent()` or `streamAgent()`. `runAgent()` reports cancellation as `AGENT_RUN_CANCELLED` with the abort reason in `error.cause`. Once `streamAgent()` has returned a stream, its startup tuple stays successful. Handle cancellation while reading the stream. The reader can throw the original abort reason.
- **Journaled runs across requests or processes** call `invocations.cancel(id)`. A `requested` outcome confirms only that the cancellation was recorded or delivered locally, so check the final journal status to confirm the run stopped.

Model-backed and provider-backed Drivers stop automatically when cancelled. A custom `driver.run` callback must abort its own I/O using `input.abortSignal`, because ViteHub cannot force-stop user code. After dispatch, cancelling a custom `run` Driver reports `notEnforcedBy: 'run'`.

See [cancellation outcomes and durable requests](/docs/agents/invocation-storage#cancel-an-invocation) for cross-process polling, CLI cancel commands, and failure handling.

## Validate input

Choose between schema validation for structured caller payloads and an `agent:input` hook for cross-caller checks.

- **Structured values** Set `defineAgent({ data })` to a Standard Schema. ViteHub validates `input.data` before hooks and the Driver run, and returns `AGENT_RUN_FAILED` with the validation error in `error.cause` when invalid. See [Accept structured data](/docs/agents/agent-definitions#accept-structured-data).
- **Trusted context checks** Add an `agent:input` hook to guard invariants when several trusted callers invoke the same Agent. Always validate untrusted HTTP request bodies in the route first.

```ts [server/agents/review.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: { run: () => 'ok' },
  hooks: {
    'agent:input'({ input }) {
      if (!input.context?.pullRequest) {
        throw new Error('Missing context.pullRequest')
      }
    },
  },
})
```

## Invoke a Trigger

A Trigger is a named event defined by a Capability, such as `chat.message`. Call it with `runAgentTrigger()` or `streamAgentTrigger()`.

```ts [server/api/support-chat.post.ts]
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { streamAgentTrigger } from 'vite-hub/agent'
import { getRuntimeContext } from 'vite-hub/runtime'
import support from '../agents/support'

export default defineEventHandler(async (event) => {
  const { text } = await readValidatedBody(event, body => v.parse(v.object({ text: v.string() }), body))
  const runId = crypto.randomUUID()

  return streamAgentTrigger(
    support,
    getRuntimeContext(event),
    'chat.message',
    {
      messages: [{
        id: runId,
        role: 'user',
        parts: [{ type: 'text', text }],
      }],
      run: {
        channelId: 'support-web',
        messageId: runId,
        origin: 'portal',
        runId,
      },
    },
  )
})
```

The Agent must attach the [Chat Capability](/docs/agents/capabilities/chat) to register `chat.message`. The Capability shapes the product event and policy before the Driver runs. `streamAgentTrigger()` returns a `Response` ready for your route (the AI SDK UI message stream or an early Trigger `Response`). Pass `output: 'events'` to read typed Agent events instead.

To save the thread after the reply finishes, pass `onFinish` together with `originalMessages` so `messages` contains the full conversation.

```ts [server/api/support-chat.post.ts] fragment
return streamAgentTrigger(support, getRuntimeContext(event), 'chat.message', { messages }, {
  originalMessages: messages,
  onFinish: async ({ messages, outcome }) => {
    if (outcome.status === 'completed') await saveChat(chatId, messages)
  },
})
```

Check `outcome.status` in `onFinish` before persisting because a failed or aborted turn can hold partial messages. `isCancelled` flags a client disconnect before the final outcome is known. If the last original message is from the assistant, the stream extends it and preserves its ID. A `Response` returned by a Trigger before the Agent runs passes through without calling `onFinish`.

Read [Triggers](/docs/agents/triggers) to decide between Triggers and direct `runAgent()` calls.

## Observe the outcome

Use `agent:finish` and `agent:error` hooks to record metrics, notify Channels, or ship telemetry. `agent:finish` receives normalized duration, result kind, and usage. `agent:error` runs on every failed Invocation.

```ts [server/agents/support.ts] fragment
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  hooks: {
    'agent:finish'(event) {
      const { durationMs, resultKind, usage } = event.invocation
      event.runtime.waitUntil(recordInvocation({ durationMs, resultKind, usage }))
    },
    'agent:error'(event) {
      event.runtime.waitUntil(recordFailure(event.publicError))
    },
  },
})
```

- When a Channel (such as Slack or GitHub) started the Invocation, both hooks also receive `event.message` to reply or update the provider message. Setting `dryRun: true` in input records write calls in the trace without calling the provider. See [Act on the Channel message in hooks](/docs/channels/hooks#act-on-the-channel-message-in-hooks).
- In `agent:error`, keep raw `event.error` for protected server logs and use sanitized `event.publicError` for HTTP responses, public logs, or Channel replies. See [Agent public errors](/docs/reference/errors-diagnostics#agent-public-errors).
- Every Invocation keeps an in-memory metadata trace in `runtime.trace` and `runtime.traceLog` for the current process (not carried across a Workflow boundary). For durable history across restarts, use [Invocation storage](/docs/agents/invocation-storage).
- `agent.invocation.finish` sets `result.text` for text replies and `result.output` for plain objects or arrays such as `driver.ask` answers.
- When the caller cancels reading the output, finish events set `event.invocation.cancelled` to `true`.

### Child Invocations

An Invocation started while another runs its Driver or an outcome hook (such as calling `runAgent()` inside `agent:finish`) becomes a child. Without its own trace, it joins the parent trace.

- Parent and child share `traceId`, and each child observation records `trace.parentId` set to the parent record `id`.
- The parent records `agent.invocation.child.start` and `agent.invocation.child.finish` with `agent.invocation.child.id`, `agent.invocation.child.run.id`, and `agent.invocation.child.agent.name` (plus `status` and `durationMs` on finish).
- The child's `agent.invocation.start` records the same parent fields under `agent.invocation.parent.*`.

Capability lifecycle callbacks (`configure`, `prepare`, `bind`, `input`, `resolve`, `output`, `close`) emit one `agent.capability.<phase>` timing event when they settle so you can tell slow setup from slow model calls. Each event uses a monotonic clock for the callback alone (excluding hooks and trace writes) and records `agent.capability.id`, `agent.capability.phase`, `agent.capability.outcome` (`success`, `error`, or `cancelled` when failed under an aborted signal), and `agent.capability.durationMs`, plus available Invocation, run, and trace IDs. No arguments, results, configs, or error messages are included. Missing events mean unavailable (not zero), and trace sink failures never alter callbacks or block cleanup.

### Export traces with OTLP

Add the `otlp()` Capability to export completed Invocation traces to any OTLP/HTTP JSON receiver.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { otlp } from 'vite-hub/agent/capabilities'

export default defineAgent({
  name: 'support',
  capabilities: [
    otlp({
      endpoint: 'https://telemetry.example/otlp',
      headers: { authorization: `Bearer ${process.env.OTLP_TOKEN!}` },
      live: true,
      resource: { 'service.namespace': 'quiver' },
    }),
  ],
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

- Pass the base endpoint URL. ViteHub appends `/v1/logs` and `/v1/traces`.
- Set `live: true` to batch Trace Events as correlated OTLP LogRecords during the run before sending the final trace. Without `live`, only the completed trace is exported with Trace Events as span events.
- Only metadata is exported by default. Turn on `content.inputs`, `content.outputs`, or `content.instructions` individually for trusted receivers.

Exports run through `runtime.waitUntil()`, so a failed delivery never replaces the Agent result. See [`otlp()`](/docs/agents/capabilities/otlp) for batching, deduplication, and privacy.

### Store invocation history

Set `invocations: 'database'` to retain runs in the application's Database, or `'memory'` for process-local history. Without a setting, the Agent records into the [default journal](/docs/agents/invocation-storage#use-the-default-journal), with the Console on or off. Set `invocations: false` to disable it for one Agent.

See [Invocation storage](/docs/agents/invocation-storage#store-invocation-history) for configuration and durability. A journal does not replace [Chat History](/docs/agents/chat-history-sessions).

### Use one journal for every Agent

`agent.invocations` in `vitehub()` shares one journal across Agents that select none. See [app-wide journal setup and host limits](/docs/agents/invocation-storage#use-one-journal-for-every-agent).

### Use a custom store

Pass a store to `defineAgentInvocations()` for a separate SQLite or libSQL journal or your own adapter. See [custom stores](/docs/agents/invocation-storage#use-a-custom-store) and [retention limits](/docs/agents/invocation-storage#set-retention-limits).

### Choose how storage failures affect a run

`best-effort` (default) starts work even when storage cannot confirm the start. Use `strict` when the journal claim must prevent duplicate runs. Channel replay always uses strict claims. Read [enforcement and timeouts](/docs/agents/invocation-storage#choose-how-storage-failures-affect-a-run) first.

### Store invocations in a ViteHub Database

`createDatabaseAgentInvocationStore()` selects a named Database and retention options. The [Database adapter](/docs/agents/invocation-storage#store-invocations-in-a-vitehub-database) supports local SQLite, hosted libSQL, native D1, and [Postgres](/docs/agents/invocation-storage#store-invocations-in-a-postgres-database).

### Redact stored evidence

Journals keep only metadata by default. `content: 'content'` keeps model content too. The synchronous `redact` and `redactError` callbacks remove sensitive values before storage. See [redaction](/docs/agents/invocation-storage#redact-stored-evidence), [observation limits](/docs/agents/invocation-storage#bound-observation-storage), and [prompt reruns](/docs/agents/invocation-storage#rerun-a-recorded-prompt).

#### Compact a journal file

Prune finished records before you compact a local SQLite journal, and read [disk space and locking requirements](/docs/agents/invocation-storage#compact-a-journal-file) before you run `vitehub agent invocations compact`.

### Store invocations in Cloudflare D1

Use `createD1AgentInvocationStore()` with a host D1 binding. See [D1 schema, retention, and row limits](/docs/agents/invocation-storage#store-invocations-in-cloudflare-d1).

## Inspect invocations in the console

Open the [ViteHub Console](/docs/console) to browse saved sessions and inspect invocation events. The Console reads your app's Operations endpoint, which production builds omit when `console` is unset or `false`.

See the Console guide for Vite and Nuxt setup, production limits, usage tables, and route authorization. A journal set on `defineAgent({ invocations })` or `agent.invocations` stays authoritative when Console is on.

## See Invocations on each request

With the `evlog` Nitro module enabled (through `vitehub({ observability })` or manually), every HTTP request that starts or resumes an Invocation adds an `agent` field to its wide event.

```json
{ "path": "/api/agents/support/chat", "status": 200, "agent": { "invocations": 1, "invocationIds": ["sha256_5e1b7c0a9d3f4e2b8c6a1d0f7e9b3c5a2d4f6e8b0c1a3d5f7e9b2c4a6d8f0e1b"] } }
```

`invocations` counts each Invocation once, and `invocationIds` lists up to the first 20 IDs. Open any ID with `invocations.get(id)` or in Console. Agents with no journal add nothing.

## Append delivery evidence

Call `invocations.appendObservation()` to attach proof of an external delivery (such as a sent report) to a run. Its idempotent observation ID prevents retries from creating duplicates without changing run status. See [append delivery evidence](/docs/agents/invocation-storage#append-delivery-evidence) for capacity limits and retry rules.

## Import a session that ran elsewhere

When Codex, Claude Code, or another CLI runs outside your app (on a laptop, in CI, or in an eval runner), `@vite-hub/agent/sessions` reads its session file and writes it into your journal as a finished Invocation with the original timestamps. Console then displays its messages, reasoning, commands, file edits, and token usage like an in-app run.

This example reads a native Codex rollout file, not the runtime event log saved by [`driver.sessionLog`](/docs/agents/agent-drivers#keep-the-session-log). Native Codex and Claude Code readers do not parse provider runtime event logs.

```ts
import { readFile } from 'node:fs/promises'
import { importAgentSession, readCodexSession } from '@vite-hub/agent/sessions'
import { createLibsqlAgentInvocationStore } from '@vite-hub/agent/invocations'

const rolloutPath = './rollout.jsonl'
const store = createLibsqlAgentInvocationStore({ url: 'file:./agent-journal.sqlite' })
const session = readCodexSession(await readFile(rolloutPath, 'utf8'))
const { id } = await importAgentSession(store, session, { agentName: 'coder', runId: 'eval-42', title: 'Add a health route' })
```

`readClaudeCodeSession()` parses `$CLAUDE_CONFIG_DIR/projects/<project>/<session>.jsonl`, and `readCodexSession()` parses `$CODEX_HOME/sessions/**/rollout-*.jsonl`. The stored ID is `agentInvocationId(runId, agentName)`. Re-importing the same `agentName` and `runId` replaces the record, so the store must implement `delete()`. Pass `configuration` to attach skills, MCP servers, and Workspace metadata, and pass `cost` to store pricing since CLIs report only tokens.

For any harness, read the NDJSON event log saved by [`driver.sessionLog`](/docs/agents/agent-drivers#keep-the-session-log). Use a fresh file per Invocation because ViteHub appends events and the reader rejects multi-session files. Read the file after the Invocation ends. Interrupted turns import as failed with streamed text shown as commentary.

`readProviderRuntimeSession(text)` detects the harness ID from the log. When the log identifies the harness only as `acp`, pass the real ID to `readProviderRuntimeSession(text, provider)` or `readAgentSession(provider, text)`. Because the log omits the original prompt, imported runs have no prompt, and commands without an exit code keep it unknown.

```ts
import { readFile } from 'node:fs/promises'
import { readAgentSession } from '@vite-hub/agent/sessions'

const session = readAgentSession('gemini', await readFile('./events.jsonl', 'utf8'))
```

## Control child work

Use [`startAgentInvocation()`](/docs/agents/controlled-child-invocations) when trusted parent code needs to inspect or cancel a child Invocation after starting it. A model-facing Capability tool can use that controller for managed child work or `runAgent()` when it only needs the result.

## Scheduled results and process recovery

### Get a final result for a Schedule

Pass the schedule context as `runAgent(agent, input, { schedule })`. This adds metadata to `context.schedule` and drains all Driver output before returning so the response, finish hooks, and capacity release settle together. Set `driver.output.schema` for a validated return value. Stream and schema errors fail the Invocation.

Schedule runs have no user session. For an Agent using `invoker: authenticated()`, identify the Auth user in input as `{ prompt, context: { invoker: { id: user.id, kind: 'authUser' } } }`. See [Auth can provide the invoker](/docs/agents/invokers#auth-can-provide-the-invoker).

### Add tools for one run

Trusted callers can attach per-run tools via `runAgent(agent, { prompt }, { schedule, tools: { send_message: toolDefinition } })`. They join the Agent's tools for that Invocation only, are never serialized into `input`, and fail setup on a name collision. Read the final text from `result.text`.

Tools accept JSON Schema, Valibot, and Zod schemas directly. Valibot converts to JSON Schema for model discovery (dropping unsupported actions from the model schema while keeping Standard Schema validation authoritative before `execute`). Zod uses its Standard JSON Schema converter. Provider Agent tools using other Standard Schema libraries must implement `~standard.jsonSchema.input`.

### Use host values in a standalone call

A standalone call inside a running host automatically receives the same configured runtime values as generated Agent routes (Connections, KV, Blob, Database, Console, and Schedules), so a Schedule in `server/schedules/` does not need to import Connections manually. Override one value for a run with `runtimeContext`, such as `runAgent(agent, { prompt }, { schedule, runtimeContext: { capabilities: { connections } } })`, while keeping the rest.

The generated Agent route module registers these values on load. Nitro loads it on the first request (and a Schedule running earlier loads it first), while generated Deno servers and Netlify functions are that module. Code outside a host server, such as a unit test or standalone Node script, gets only what it passes.

### Add Capabilities for one run

Pass extra Capabilities in `capabilities`, such as `runAgent(agent, { prompt }, { schedule, capabilities: [delivery] })`, so background jobs can reuse one Agent with job-specific tools instead of defining one Agent per job.

- Extra Capabilities append after the Agent's own Capabilities without changing the Definition or later runs.
- Duplicate Capability IDs fail setup.
- Per-run Capabilities cannot add Triggers, Workspace Sources, or chat access, which are fixed at definition time.

::note
`capabilities` adds Agent Capabilities (tools and behavior). `runtimeContext.capabilities` replaces host runtime values, such as Connections or KV, that Capabilities read.
::

### Recover after a restart

[Recover interrupted Invocations](/docs/agents/invocation-storage#recover-interrupted-invocations) details recovery by store owner and host lifecycle. When no process owns a record, keep these guarantees in mind.

- An expired lease does not prove its Driver stopped.
- A Workflow retry of a `running` Agent turn never reruns the Driver even after lease expiry. It fails with `AGENT_INVOCATION_DRIVER_INTERRUPTED`, marks the record `failed`, and blocks later attempts of the same run (even when the stored error is redacted). With [`stepLog`](/docs/agents/invocation-storage#continue-an-interrupted-workflow-turn), the retry of a model Driver continues the turn from its last finished step.
- Cancelling a `running` record stores a durable request until the owner observes it.
- Cancelling a `pending` record stores a durable request that the next worker reads and records before starting its Driver.
- A `pending` status does not prove an earlier Driver never started, except for Workflow-backed Agent turns which start their Driver only after marking the record `running`.

### Link to a run before it starts

Call `agentInvocationId(runId, agentName)` from `vite-hub/agent/server` to compute the canonical Invocation ID before admission for a live Console link in Channel activity.

## Errors

Start troubleshooting with two checks. Run `vitehub agent get` to inspect the resolved Driver, tools, and Workspace without calling a model, and test a live call with `vitehub agent dev`.

`runAgent()` returns failures as `[error, undefined]`. For `streamAgent()`, this tuple covers startup only. Handle [later failures while reading the stream](#stream-an-agent). `JSON.stringify(error)` outputs only `name`, `code`, `why`, `fix`, and `docs` because `cause` can hold private details. Log `error.cause` only on the server.

### AGENT_RUN_FAILED

The Invocation failed in the Driver, a hook, a Capability, `data` validation, or background work. Inspect `error.cause` and its `code` (for example, `CHANNEL_DELIVERY_REQUIRED`) on the server.

### AGENT_MODEL_GATEWAY_UNAUTHENTICATED

A model Driver called Vercel AI Gateway with a missing or invalid key. Set `AI_GATEWAY_API_KEY` in the deployment Server Env. To run without a key in `vite dev`, install `@emulators/core`, `@emulators/ai`, and the AI SDK adapter for your model ID. See [Run Agents with no AI key](/docs/agents/no-ai-key#fall-back-without-a-key).

### AGENT_RUN_CANCELLED

For a [cancelled run](#cancel-an-invocation), `error.cause` holds the abort reason from `input.abortSignal`. Start a new Invocation if the work is still required.

## Next steps

Add [Instructions](/docs/agents/instructions) and [Capabilities](/docs/agents/capabilities) to shape what the Driver can do, then [test the Agent](/docs/agents/testing) before connecting more callers.
