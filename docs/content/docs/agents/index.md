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

::product-hero{install="vitehub add agent" headline="Define an AI Agent in one server file." tagline="Call `defineAgent()` and `runAgent()` from `vite-hub/agent`, add tools, and connect chat or GitHub."}
  :landing-demo{name="agents"}
::

## Use it when

| You need | Use |
| --- | --- |
| Multi-turn runs with tools, files, or channels | Agents |
| One model call without tools or state | [AI Gateways](/docs/gateways) |
| Durable multi-step server jobs | [Workflows](/docs/workflows) |

## Hosts

::support-matrix{rows="agent"}
::

See [Process hosts](/docs/agents/process-hosts) and [Provider status](/docs/agents/provider-status).

## What you get

- [Drivers](/docs/agents/agent-drivers): run a model, Codex, Claude Code, or a function behind one contract.
- [Capabilities](/docs/agents/capabilities): opt in to tools such as web search, memory, and MCP servers.
- [Workspaces](/docs/agents/workspace-context): mount project or GitHub files read-only or writable.
- [Channels](/docs/agents/channels): connect web chat, Slack, Discord, Telegram, Teams, GitHub, or Gmail.
- [Invocation storage](/docs/agents/invocation-storage): store runs, traces, and usage in SQLite, libSQL, D1, or Postgres.

## Limits

- Codex and Claude Code Drivers spawn local processes on Node.js. Worker builds reject them with `AGENT_B0019`.
- Default D1 and Postgres journals keep 10,000 terminal records for 30 days. SQLite, libSQL, and D1 cap observations at 1,000,000 bytes.
- Provider status probes cache for 30 seconds and abort after 15 seconds.

See [Invocation storage](/docs/agents/invocation-storage) and [Invocations](/docs/agents/invocations).

## Next

- [Run your first Agent](/docs/getting-started/first-agent)
- [Follow the learning path](/docs/agents/get-started)
- [Build a chat app](/docs/agents/build-a-chat-app)

::agent-only
Import `defineAgent`, `runAgent`, and provider drivers (such as `codexDriver`, `claudeCodeDriver`) from `vite-hub/agent`. Add a starter with `vitehub add agent`.

Place Agent Definitions in `server/agents/<name>.ts`. `runAgent()` returns `[error, result]`. Runtime error codes include `AGENT_RUN_FAILED`, `AGENT_RUN_CANCELLED`, `AGENT_MODEL_GATEWAY_UNAUTHENTICATED`, and `AGENT_INVOCATION_DRIVER_INTERRUPTED`. Build error `AGENT_B0019` rejects process-based Drivers on Workers.

Configure app-wide invocation history under `agent.invocations` in `vitehub()`. Use a plain function `driver: { run }` or `VITEHUB_MODELS=emulate` to test locally without API keys.
::
