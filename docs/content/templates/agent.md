---
title: Agent template
description: Run the ViteHub Agent template in your browser. First boot needs about 112 MiB, 1 to 2 minutes, a desktop browser, and about 5 GiB of memory.
tagline: ""
layout: playground
start: true
connect: [github, netlify, vercel]
env: { VITEHUB_ADMIN_CLAIM: "sha256:98fea783bb82b244f4dd2743cbb5cb5ff4d7c31ed4c193a3904472a672317938" }
examples:
  - { id: agent, label: Agent, group: Templates, description: "Chat with an Agent that has tools, memory and channels. The first run downloads about 112 MiB and takes 1 to 2 minutes. The tab uses about 5 GiB of memory. Sign up and enter DEMO-OWNER on /claim.", dir: ../templates/nuxt/agent, open: server/agents/assistant.ts, preview: /, include: ["@emulators/ai", "@emulators/core"] }
---

## Before you open it

::agent-only
Use a desktop browser. The first run downloads about 112 MiB and takes 1 to 2 minutes. The tab uses about 5 GiB of memory.
::

The browser caches the dependencies, so the next start is faster. For a smaller example, try the [Playground](/playground).

## What runs

The [Agent template](https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent) is a Nuxt app. The editor opens `server/agents/assistant.ts`, the Agent that answers in the chat. The browser demo uses the AI emulator and needs no model key. To use real models in your own copy, set `AI_GATEWAY_API_KEY`.

## Unlock the assistant

The first account must claim the app before it can chat. Create an account on `/login`, then enter setup code `DEMO-OWNER` on `/claim` to unlock the assistant. This demo sets `VITEHUB_ADMIN_CLAIM` to the hash of that public code. Your own deployment makes a secret code with `vitehub auth claim`.

## Run it on your machine

**Run locally** gives you a `vitehub init --from` command to copy the app and your edits to a new folder. For a clean copy, run this command.

```sh
pnpm create vitehub@latest my-agent --template agent
```

With npm, run `npm create vitehub@latest -- my-agent --template agent`. With bun, run `bun create vitehub@latest my-agent --template agent`. Then open `server/agents/assistant.ts` first.

::copy-prompt
Create a ViteHub app from the Agent template. Run `pnpm create vitehub@latest my-agent --template agent --yes`. Open `server/agents/assistant.ts` first, and read `README.md` for the setup. To deploy, run `pnpm exec vitehub deploy --host cloudflare`. https://vitehub.dev/raw/templates/agent.md has the details.
::

## Next step

Deploy the app. The [README](https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/agent/README.md#deploy) gives the variables that each host needs.

```sh
pnpm exec vitehub deploy --host cloudflare
```
