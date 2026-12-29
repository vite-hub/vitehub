---
title: Agents
layout: landing
landingTemplate: v2
description: Define an AI agent on your server in one file, choose what runs it, and reach it from chat, Slack, GitHub, or HTTP.
navigation.title: Overview
navigation.order: 1
navigation.group: Start
icon: i-lucide-bot
---

::product-hero{install="vitehub add agent --name greeting" headline="Define an AI Agent in one server file." tagline="Call `defineAgent()` and `runAgent()` from `vite-hub/agent`, add tools, and connect chat or GitHub."}
  :landing-demo{name="agents"}
::

The demo uses [Codex](/docs/agents/codex-sdk) and a [GitHub App](/docs/agents/github-pull-requests).

## How it works

::how-it-works
### [Choose what starts it](/docs/agents/github-pull-requests#reconcile-github-pull-requests)

A Channel starts the Agent when an event arrives.

```ts [server/agents/review.ts] {4} fragment
channels: {
  github: github({
    app: true,
    pullRequest: { reconcile: { events: ['opened'] } },
  }),
},
```

| Event in `lumen/web` | Agent |
| --- | --- |
| Pull request #48 opened | `review` starts |

### [Choose what does the work](/docs/agents/agent-drivers#codex)

The Driver works on the files of the Workspace.

```ts [server/agents/review.ts] {1} fragment
driver: codexDriver(),
workspace: { mode: 'write' },
```

> Sample comment from `review`: Please add a test for submitting the form with an empty email.
::

## Use it when

| You need | Use |
| --- | --- |
| Multi-turn runs with tools, files, or channels | Agents |
| One model call without tools or state | [AI Gateways](/docs/gateways) |
| Durable multi-step server jobs | [Workflows](/docs/workflow) |

## Hosts

::support-matrix{rows="agent"}
::

See [Process hosts](/docs/agents/process-hosts) and [Provider status](/docs/agents/provider-status).

## Limits

- Codex and Claude Code spawn Node.js processes. Worker builds fail with `AGENT_B0019`.
- D1 and Postgres keep 10,000 terminal records for 30 days. D1 and Database SQLite or libSQL cap observations at 1,000,000 bytes. Standalone SQLite and libSQL default to 16 MiB.
- Status probes cache for 30 seconds and abort after 15 seconds.

See [Invocation storage](/docs/agents/invocation-storage) and [Invocations](/docs/agents/invocations).

## Next

::copy-prompt
Add a greeting Agent, call it from a route, and verify its Invocation in Console. Follow https://vitehub.dev/docs/agents#next
::

- [Run your first Agent](/docs/getting-started/first-agent)
- [Follow the learning path](/docs/agents/get-started)
- [Choose an Agent Driver](/docs/agents/agent-drivers)
- [Build a chat app](/docs/agents/build-a-chat-app)

::agent-only
Import `defineAgent`, `runAgent`, and provider drivers (such as `codexDriver`, `claudeCodeDriver`) from `vite-hub/agent`. Add a starter with `vitehub add agent --name greeting`.

Place Agent Definitions in `server/agents/<name>.ts`. `runAgent()` returns `[error, result]`. Runtime error codes include `AGENT_RUN_FAILED`, `AGENT_RUN_CANCELLED`, `AGENT_MODEL_GATEWAY_UNAUTHENTICATED`, and `AGENT_INVOCATION_DRIVER_INTERRUPTED`. Build error `AGENT_B0019` rejects process-based Drivers on Workers.

Configure app-wide invocation history under `agent.invocations` in `vitehub()`. Use a plain function `driver: { run }` or `VITEHUB_MODELS=emulate` to test locally without API keys.
::
