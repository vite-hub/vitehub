---
title: Observability
description: Send Agent events, request errors, and papercut reports to evlog and PostHog, and store traces from other tools.
navigation.group: Operate
navigation.order: 50
navigation.kind: Guide
---

Set observability once in `vitehub()`. Install `evlog` in the host. Add `posthog-node` to export to PostHog. `service` turns on Agent telemetry and installs `useObservability()`; without it, `observability` registers only Evlog. [Logs](/docs/logs) has its own `logs` key.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    agent: true,
    console: { auth: false },
    publicUrl: 'https://agents.example.com',
    observability: {
      service: 'support-agent',
      posthog: {
        apiKey: env({ optional: true, secret: true, source: env.source('POSTHOG_API_KEY') }),
        host: 'https://eu.i.posthog.com',
      },
      evlog: { sampling: { rates: { info: 0, warn: 100, error: 100 } } },
      papercuts: true,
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
  plugins: [
    vitehub({
      agent: true,
      console: { auth: false },
      publicUrl: 'https://agents.example.com',
      observability: {
        service: 'support-agent',
        posthog: {
          apiKey: env({ optional: true, secret: true, source: env.source('POSTHOG_API_KEY') }),
          host: 'https://eu.i.posthog.com',
        },
        evlog: { sampling: { rates: { info: 0, warn: 100, error: 100 } } },
        papercuts: true,
      },
    }),
  ],
})
```
:::
::

ViteHub then:

- registers the evlog Nitro module in `vite dev` and `vite build`, with `evlog` as its options and `service` and `environment` as its `env`, in `vite dev` and `vite build`.
- declares `posthog.apiKey` as Server Env `observability.posthog.apiKey` and reads it at startup, so the Console Env page shows it.
- generates a Nitro plugin that installs one host instance, sets request IDs, connects the evlog drain and HTTP error hooks, and flushes on shutdown.
- adds the observability Capability to every Agent, and with `papercuts`, the `report_papercut` tool.
- reports `status()` as `observability` in the `status.get` operation.

Remove your own evlog Nitro module and host plugin. Without an API key, events still reach local evlog output, `status().configured` is `false`, and `capture()` rejects.

Read the instance in server code:

```ts fragment
import { useObservability } from 'vite-hub/observability'

const observability = useObservability()
observability.event('import.completed', { rows: 120 })
await observability.capture('invoice.sent', { invoice_id: id })
observability.exception(error, { operation: 'import' })
observability.status() // { configured, accepted, failed, dropped, pending, closed, papercuts? }
```

`useObservability()` throws when `vitehub({ observability })` has no `service`.

The Capability sends one terminal `$ai_trace` event per invocation, also when preparation fails, with duration, invocation identity, known usage and cost, and status. Streaming usage updates add no extra ones. With an exporter set, internal Agent events skip the global drain to avoid duplicates.

Without `vitehub()`, call `installObservability(options)` from `@vite-hub/agent/observability/host` and pass the returned plugin the Nitro app. `posthog(options)` from `@vite-hub/agent/observability/posthog` creates the exporter.

## Delivery and shutdown

- Terminal events send in the background, not delaying the response. Honor the runtime's `waitUntil` tasks.
- On shutdown, the plugin stops papercut replay, then flushes the exporter. Flush closes the exporter. Later ordinary events drop, and explicit delivery fails.
- Export calls and the final flush each have a ten-second deadline. Custom exporters get an abort signal and must stop their I/O on it. The deadline limits waiting even if an exporter ignores it, but cannot stop app code.
- HTTP request log export keeps only request records at warning or error level, or with status 400 or higher. evlog's `DrainContext.request` metadata from the Nitro integration marks them. Other logs, Agent events, and exceptions are unaffected.
- Ordinary logs and events are best effort. `maxPending` defaults to 1,000 for event deliveries, and separately for the log buffer. `status()` shows accepted, failed, dropped, pending, and closed state. Counts cover log records and event deliveries.

::warning
Exported properties exclude raw prompts, model outputs, tool payloads, credentials, and common personal identifiers. Unknown error messages become generic text. This reduces accidental leaks but does not catch all sensitive text. Send only properties meant for telemetry.
::

Observability needs Nitro-hosted Agents. Netlify and Deno standalone Agent output are not supported. Close the current host before you install another instance.

## Deliver papercut reports durably

A papercut is a short note an Agent files about friction it hits. Set `papercuts: true`, or `{ eventPrefix, uuidNamespace, intervalMs }`. It needs `agent` and `console`, because reports are journaled in the Console invocation store. The reporter starts only with an exporter.

Reports need a stored invocation identity, so use a persistent Invocation store with content retention on. The reporter stores the cleaned report before sending, and marks it delivered only after the destination confirms. Failed reports replay after a restart, 100 invocations per page, skipping live ones.

Delivery is at least once. A crash after the destination accepts but before the confirmation is stored can cause a retry, so the destination must deduplicate by the stable UUID. PostHog delivery needs a positive ingestion response and reuses the UUID and timestamp on retries. One reporter merges concurrent sends. Separate processes rely on destination deduplication.

`eventPrefix` and `uuidNamespace` let existing consumers keep their event names and report identities across deployments, so do not change them. On shutdown the reporter waits up to ten seconds for active work, and does not mark a timed-out report as delivered. `status().papercuts` counts in-flight, delivered, and failed reports since start, and `known` and `repeats` for [repeated reports](/docs/agents/capabilities/papercuts#repeated-reports) in the last 7 days. Undelivered reports stay in the journal for replay.

Links in events and reports use `vitehub({ publicUrl })`. Without it, events have no `session_url`. Quota checks, app routing, and deployment revision labels stay in your app configuration.

## Store traces from other tools

`ingestOtlpTraces(store, payload, { content })` turns an OTLP JSON trace into Invocation records, so the Console can show runs from tools such as Claude Code, the AI SDK, or any GenAI exporter. It reads GenAI, AI SDK, and Claude Code spans, and keeps models, token counts, finish reasons, tool names, and approval decisions.

Each trace becomes one run with id `otlp_<traceId>` and origin `otlp`. Sending the same trace again does not add duplicates. Prompts, tool arguments, user identity, and everything it does not recognize are dropped. `content` takes the same [categories](/docs/agents/capabilities/otlp) as the exporter. A request with more than 512 spans is rejected. Attributes past 64 per span and strings past 64 KiB are cut.

### Accept traces over HTTP

Set `observability.otlp.ingest` in `vitehub()` to let a tool send traces to the app. It needs `agent` and `console`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    agent: true,
    console: true,
    observability: { otlp: { ingest: true } },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      agent: true,
      console: true,
      observability: { otlp: { ingest: true } },
    }),
  ],
})
```
:::
::

The route is `POST /_vitehub/otlp/v1/traces`. `/v1/logs` and `/v1/metrics` answer `200 {}` and discard the body. Point the tool at the app with the JSON protocol:

```sh
export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
export OTEL_EXPORTER_OTLP_ENDPOINT=https://app.example.com/_vitehub/otlp
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $VITEHUB_OTLP_INGEST_TOKEN"
```

In production, the route answers `404` until the server has a token: `VITEHUB_OTLP_INGEST_TOKEN`, `ingest.token`, or an `ingest.authorize` file whose default export is `(request) => boolean`. A wrong token gets `401`. A development server needs no token and answers requests from this computer only. The Console sign-in never signs in an ingest request.

A body can be 4 MiB and a gzip body can expand to 16 MiB; `maxBytes` and `maxSpans` lower them. `content` keeps content categories, as above. Protobuf gets `415` with the fix to set the JSON protocol.

### Send traces from Claude Code and the AI SDK

Any tool that reads the standard `OTEL_EXPORTER_OTLP_*` variables can send traces. Claude Code needs span tracing turned on:

```sh
export CLAUDE_CODE_ENABLE_TELEMETRY=1
export CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1
export OTEL_TRACES_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
export OTEL_EXPORTER_OTLP_ENDPOINT=https://app.example.com/_vitehub/otlp
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $VITEHUB_OTLP_INGEST_TOKEN"
```

For AI SDK 7, start the OpenTelemetry Node SDK with the `@opentelemetry/exporter-trace-otlp-http` exporter. It reads the same `OTEL_*` variables and sends the JSON that the route requires.

Install `@ai-sdk/otel` so the AI SDK produces spans. Import `OpenTelemetry` from `@ai-sdk/otel` and `registerTelemetry` from `ai`. Call `registerTelemetry(new OpenTelemetry())` once at startup before the first AI SDK call.

Ingest drops prompts and tool arguments unless `content` keeps them. Set only the [categories](/docs/agents/capabilities/otlp) you can store:

```ts fragment
observability: { otlp: { ingest: { content: { toolCalls: true, errors: true } } } }
```

### See ingested runs

Each trace is a run in the Console Agents list, with a badge for the tool that sent it (`claude-code`, `pi`, `ai-sdk`, or `otlp`) and an Origin filter. Cancel and Rerun are off for it. Its trace tab shows model calls with their tokens, tools, approvals, and subagents nested under their parent, with a summary line above the waterfall. Its tokens count in Usage, which has a table per Agent. [`vitehub agent traces`](/docs/cli/agents#read-traces-and-import-them) reads the same runs from a terminal.

## Send Agent traces to Cloudflare

On Cloudflare, `cloudflareTracing()` sends the spans of each run to the Worker's `otlp` binding, so the run also shows in the Agents tab of the Cloudflare dashboard. It sends the agent spans that Cloudflare accepts (`invoke_agent`, `chat`, `execute_tool`, and tool approvals) and sets `gen_ai.agent.name`, `gen_ai.agent.id`, and `gen_ai.conversation.id`. Without `content`, it sends no prompts or tool payloads.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { cloudflareTracing } from 'vite-hub/agent/cloudflare/tracing'

export default defineAgent({
  capabilities: [
    cloudflareTracing({ content: { toolCalls: true } }),
  ],
  driver: { model: 'openai/gpt-5.1-mini' },
  name: 'support',
})
```

It reads the binding named `OTLP`; pass `binding` for another name. `agentId` defaults to the Agent name and `conversationId` to the thread of the run. Add the binding to the Worker config (Wrangler 4.172.0 or later) and turn on agent tracing in the Cloudflare Observability settings:

```jsonc [wrangler.jsonc]
{
  "otlp": { "binding": "OTLP" }
}
```

ViteHub does not add this binding for you. A missing binding fails the export with `AGENT_CLOUDFLARE_TRACING_BINDING`, and the run itself is not affected.

Vercel Agent Runs reads only [eve](https://eve.dev) sessions and has no endpoint for other exporters, so there is no Vercel adapter. On Vercel, use `otlp()` to send runs to any OpenTelemetry receiver.

## Check behavior

Observability records what happened. Use [Test an Agent](/docs/agents/testing) for fixed contracts and [Evals](/docs/agents/evals) for model behavior. Set up [Invocation storage](/docs/agents/invocation-storage) when the Console or an exporter needs stored records.
