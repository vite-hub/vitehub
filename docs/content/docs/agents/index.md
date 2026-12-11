---
title: Agents
layout: landing
description: Define an AI agent on your server in one file, choose what runs it, and reach it from chat, Slack, GitHub, or HTTP.
navigation.title: Overview
navigation.order: 1
navigation.group: Start
icon: i-lucide-bot
---

::product-hero{headline="Define an AI Agent in one server file." tagline="Add tools and files, call `runAgent()`, or connect chat, Slack, and GitHub." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno" channels="Web chat, HTTP, Slack, Discord, Telegram, Teams, GitHub, GitLab, Forgejo, Gmail" channel-mode="builtin"}
  :landing-demo{name="agents"}
::

Run the demo example on Node or Docker with [Codex credentials](/docs/guides/codex-sdk). Install a [GitHub App](/docs/agents/github-pull-requests) on the repository and set its App ID, private key, and webhook secret in [Server Env](/docs/forge/configure). The reply shown is a sample conversation comment.

## Define and run

::copy-prompt
Define an Agent in this app and run it from a route, so the Console shows its Invocations and usage. Follow https://vitehub.dev/docs/agents#define-and-run
::

An Agent Definition picks a Driver to do the work, and an Invocation runs it with one input. This example needs no model or credentials:

```ts
import { defineAgent, runAgent } from 'vite-hub/agent'

const greeting = defineAgent({
  runtime: false,
  driver: {
    run({ prompt }) {
      const name = typeof prompt === 'string' ? prompt : 'friend'
      return { text: `Hello, ${name}!` }
    },
  },
})

const [error, result] = await runAgent(greeting, { prompt: 'Ada' })
if (error) throw error
console.log(result.text) // 'Hello, Ada!'
```

`runAgent()` returns an `[error, result]` tuple. See [Invocations](/docs/agents/invocations) for model output, provider Drivers, and streaming.

## Pick it when

Pick Agents for tools, files, or multi-turn chat. For one model call without tools, use AI Gateways with `ask()`.

::product-features
  :::product-feature-item{title="Pick what runs it" icon="i-lucide-cpu" to="/docs/agents/agent-drivers"}
  Choose what runs the Agent (the Driver) from a model, Codex, Claude Code, or your function.
  :::

  :::product-feature-item{title="Allow only chosen tools" icon="i-lucide-blocks" to="/docs/agents/capabilities"}
  Add tools (Capabilities) explicitly. Built-in tools cover web search, memory, and MCP servers.
  :::

  :::product-feature-item{title="Mount project files" icon="i-lucide-folder-git-2" to="/docs/agents/workspace-context"}
  Mount a folder of files (Workspace) from your project or GitHub, read-only or writable. A durable Store keeps files.
  :::

  :::product-feature-item{title="Reach it from chat" icon="i-lucide-radio" to="/docs/channels/agent-channels"}
  Connect web chat, Slack, Discord, Telegram, Teams, or GitHub. Inspect stored runs when the hosted Console is on.
  :::
::

## Next

- [Run an Agent](/docs/getting-started/first-agent)
- [Learn the basics](/docs/agents/get-started)
- [Build a chat app](/docs/agents/build-a-chat-app)
