---
title: Learn to build with Agents
description: Choose how to run an Agent, build your first one without an API key, add a model and tools, then ship a chat app.
navigation.title: Learning path
navigation.order: 2
navigation.group: Start
navigation.kind: Guide
icon: i-lucide-rocket
---

An Agent is server code that runs a task for your app. You send it a prompt, and it runs plain code, calls an AI model, or drives a coding CLI and returns a result.

> [!NOTE] Before you start
> Start from the app in [Installation](/docs/getting-started/installation). The first lesson needs no account or API key. Live models cost money, so check your provider's pricing before you send live requests.

## Choose how to run an Agent

Every Agent selects one Driver. A Driver is the part that does the actual work. Pick the starting path that matches what you have ready.

| Goal | Driver to start with | Start here |
| --- | --- | --- |
| Try the Agent wiring with no AI key | Function Driver (`driver.run`) | [First Agent](/docs/getting-started/first-agent) |
| Test a model and tools with no AI key | Model Driver on the AI emulator | [Run Agents with no AI key](/docs/agents/no-ai-key) |
| Call a live AI model with tools | Model-backed Driver (`driver.model`) | [Use a model-backed Driver](/docs/agents/agent-drivers#use-a-model-backed-driver) |
| Run Codex, Claude Code, or another coding CLI | Provider-backed Driver (`codexDriver()`, `claudeCodeDriver()`) | [Use a provider-backed Driver](/docs/agents/agent-drivers#use-a-provider-backed-driver) |
| Answer a fixed set of typed questions | Ask Driver (`driver.ask`) | [Use an ask Driver](/docs/agents/agent-drivers#use-an-ask-driver) |

## Run an Agent without credentials

Start with [First Agent](/docs/getting-started/first-agent). You write a small Agent with a function Driver, call it from `POST /api/greet`, and check the JSON reply. Because a function Driver is plain TypeScript, it works in both Vite and Nuxt with no API key.

Next, read [Agent Definitions](/docs/agents/agent-definitions) to see how ViteHub discovers Agent files and chooses inline or hosted execution. Read [Invocations](/docs/agents/invocations) to run, stream, validate, cancel, and inspect calls.

## Add a model and one tool

Replace the function Driver with a model as shown in [Use a model-backed Driver](/docs/agents/agent-drivers#use-a-model-backed-driver). Keep the same route and add your model API key on the server.

To try model and tool steps with no API key, follow [Run Agents with no AI key](/docs/agents/no-ai-key). The AI emulator replies from rules that you write, without changing your Agent file.

Then add [Instructions](/docs/agents/instructions) and one [Capability](/docs/agents/capabilities). A Capability gives the Agent a tool it can call, such as searching docs or reading files in a Workspace. Browse the [official Capability catalog](/docs/agents/capabilities/official) to see what each tool does and what it can access.

## Build a complete chat application

[Build an AI chat app with Nuxt and ViteHub](/docs/agents/build-a-chat-app) connects an Agent to a streaming chat page. It includes every source file, sign-in, saved conversations, and restart checks. Run it in offline mode first, then switch to a live model once the flow works.

Your app controls who can open the chat and where messages are saved. Read [History and sessions](/docs/agents/chat-history-sessions) to see how chat history differs from Agent State and the invocation journal.

## Inspect a run before extending it

Use [Observability](/docs/agents/observability) to see what an Agent did during a run, and [Evals](/docs/agents/evals) to check its answers over time. Add [Invocation storage](/docs/agents/invocation-storage) when you need to keep run records after a request ends.

Already have a working Agent? Pick what you need from the sidebar. [Agent presets](/docs/presets/inheritance), [child invocations](/docs/agents/controlled-child-invocations), and [runtime policy](/docs/agents/runtime-policy) cover larger setups.

## Next steps

::card-group
:::card{title="First Agent" icon="i-lucide-bot" to="/docs/getting-started/first-agent"}
Run an Agent with no model and no API key.
:::

:::card{title="Agent Drivers" icon="i-lucide-cpu" to="/docs/agents/agent-drivers"}
Compare models, coding CLIs, functions, typed questions, and external runs.
:::

:::card{title="Build a chat app" icon="i-lucide-messages-square" to="/docs/agents/build-a-chat-app"}
Connect an Agent to a chat page with sign-in and saved chats.
:::
::
