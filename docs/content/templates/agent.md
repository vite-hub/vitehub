---
title: Agent template
description: Run the ViteHub Agent template in your browser. First boot needs about 112 MiB, 1 to 2 minutes, a desktop browser, and about 5 GiB of memory.
layout: playground
start: true
connect: [anthropic, github, netlify, openai, vercel]
env: { VITEHUB_ADMIN_CLAIM: "sha256:98fea783bb82b244f4dd2743cbb5cb5ff4d7c31ed4c193a3904472a672317938" }
examples:
  - { id: agent, label: Agent, group: Templates, description: "A chat assistant with tools, memory, and channels. Sign up, then enter setup code DEMO-OWNER. Boot downloads about 112 MiB, takes 1 to 2 minutes, and uses about 5 GiB of memory.", dir: ../templates/nuxt/agent, open: server/agents/assistant.ts, preview: /, include: ["@emulators/ai", "@emulators/core"] }
---

## Before you open it

The Agent template is a full Nuxt app, so it is much larger than the examples in the [Playground](/playground).

- The first boot downloads about 112 MiB of dependencies and takes 1 to 2 minutes.
- Use a desktop browser. The tab uses about 5 GiB of memory while the app runs.
- The next boot is faster, because the browser keeps the downloaded dependencies.

## What runs

The app is the [Agent template](https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent) from the ViteHub repository. The editor opens `server/agents/assistant.ts`, the Agent that answers in the chat. The app runs with no keys: without `AI_GATEWAY_API_KEY`, the AI emulator answers. Connect adds a model provider token, which stays in this tab.

## Unlock the assistant

The first account must claim the app before it can chat. Create an account on `/login`, then enter setup code `DEMO-OWNER` on `/claim` to unlock the assistant. This demo sets `VITEHUB_ADMIN_CLAIM` to the hash of that public code. Your own deployment makes a secret code with `vitehub auth claim`.

## Run it on your machine

Run locally gives one `vitehub init --from` command that copies the app and your edits to a new folder. You can also start a clean copy:

```sh
pnpm dlx vite-hub init my-agent --template agent
```
