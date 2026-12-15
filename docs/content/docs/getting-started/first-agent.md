---
title: First Agent
navigation.title: First Agent
description: Add an offline greeting Agent to your app, call it from a server route, and check its response.
layout: tutorial
codePanel: true
navigation.order: 4
icon: i-lucide-bot
---

Add an offline greeting Agent to your app and call it from a route. An Agent Definition declares the Agent, and its Driver runs it. This Driver is a plain function, so it runs locally alongside KV with no model account or credentials.

## Before you start

Finish [Installation](/docs/getting-started/installation), check `GET /api/health`, and continue in that app with Node.js 24.15 or newer and pnpm.

::run-tutorial{to="/learn/first-agent"}
::

::tutorial-step{title="Enable Agents"}
## Enable Agents

:::copy-prompt
Install `@vite-hub/agent` in this app, add a first Agent in `server/agents/`, and call it from a route. Follow https://vitehub.dev/docs/getting-started/first-agent#enable-agents
:::

Install the Agent package.

```bash [commands/install-agent]
pnpm add @vite-hub/agent
```

Adding a file in `server/agents/` turns Agents on automatically. You do not need `agent` or `workflow` options for this inline Agent. Keep any existing options, such as `kv: true`.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub()],
})
```
::::
:::

::

::tutorial-step{title="Define the greeting Agent"}
## Define the greeting Agent

Create `server/agents/greeting.ts`. ViteHub names the Agent `greeting` from its path.

```ts [server/agents/greeting.ts]
import { defineAgent } from "vite-hub/agent"

export default defineAgent({
  runtime: false,
  driver: {
    run({ prompt }) {
      const name = typeof prompt === "string" ? prompt : "friend"

      return {
        text: `Hello, ${name}. This result came from an Agent Invocation.`,
      }
    },
  },
})
```

- `runtime: false` runs the Agent inline without a separate workflow runtime.
- `driver.run` receives `prompt` and returns text. In a chat UI or `vitehub agent dev`, `prompt` is the user message text.

::

::tutorial-step{title="Call the Agent from a route"}
## Call the Agent from a route

Create `server/api/greet.post.ts` for `POST /api/greet`. Explicit `vite-hub/server` imports work without auto-imports.

```ts [server/api/greet.post.ts]
import { defineEventHandler, readBody } from "vite-hub/server"
import { runAgent } from "vite-hub/agent"
import greeting from "../agents/greeting"

export default defineEventHandler(async (event) => {
  const body = await readBody<{ name?: string }>(event)
  const [error, result] = await runAgent(greeting, {
    prompt: body?.name?.trim() || "friend",
  })

  if (error) throw error
  return { text: result.text }
})
```

- `runAgent()` creates a memo cache, waits for background work, and returns `[undefined, result]` or `[error, undefined]`. Check `error` before reading `result.text`.
- When a run needs request metadata or host bindings, pass [`getRuntimeContext(event)`](/docs/reference/context) as `runAgent(agent, input, { runtimeContext: getRuntimeContext(event) })`.

::

::tutorial-step{title="Run the Agent"}
## Run the Agent

Restart the dev server to discover `server/agents/greeting.ts`.

```bash [commands/dev]
pnpm dev
```

In another terminal, send a name. Replace `http://localhost:3000` with the URL your dev server prints.

```bash [commands/request]
curl -X POST http://localhost:3000/api/greet \
  -H 'content-type: application/json' \
  -d '{"name":"Ada"}'
```

Expected response, proving the function Driver ran without a model request.

```json [output/response.json]
{"text":"Hello, Ada. This result came from an Agent Invocation."}
```

Sending `{}` greets `friend`.

If the request fails, check these items.

- **`404` response** means `server/api/greet.post.ts` was not loaded or the request was not `POST`. Check the path and restart `pnpm dev`.
- **`VITE_HUB_DEFINITION_PACKAGE_MISSING`** means `@vite-hub/agent` is missing. Run `pnpm add @vite-hub/agent` and restart.
- **Greeting `friend` instead of `Ada`** usually means `-H 'content-type: application/json'` was omitted.

To verify the Vite production build, stop `pnpm dev`, build and start the server, and repeat the request.

```bash [commands/build]
pnpm build
pnpm start
```

In Nuxt, run `pnpm build` and `node .output/server/index.mjs` instead.

On Vercel, functions have no persistent filesystem. Before deploying, point `VITEHUB_AGENT_STATE_URL` for Agent State and `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` for the [Invocation journal](/docs/agents/invocation-storage#use-the-default-journal) to remote libSQL URLs. Authenticated endpoints also need `VITEHUB_AGENT_STATE_AUTH_TOKEN` and `VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN`. See [Deploy an Agent on Cloudflare and Vercel](/docs/guides/deploy-agent-cloudflare-vercel#build-for-vercel).

On [Netlify](/docs/hosts/netlify#configure-the-host), set `agent.invocations: false` in the app config. To keep records, also configure `invocations` on each Agent Definition. See [Invocation storage](/docs/agents/invocation-storage#use-the-default-journal).

::

## Continue with a model

A model Driver requires network access and a billed provider account. For Vercel AI Gateway, install `ai` and set `AI_GATEWAY_API_KEY` in your server environment. Keep keys out of client code and version control. Model calls can cost money.

Replace `driver.run` with `driver.model` and `driver.instructions` to call a model. See [Agent Drivers](/docs/agents/agent-drivers#use-a-model-backed-driver). Model replies vary, so the exact greeting above only applies offline.

- [Build a chat app](/docs/agents/build-a-chat-app) adds a streaming chat UI with an offline Driver and an optional model Driver.
- [Capabilities](/docs/agents/capabilities) grants an Agent specific tools or stored data, such as the [KV capability](/docs/kv/agent-capability).
- [How ViteHub works](/docs/getting-started/how-vitehub-works) explains how KV, Definitions, and Agents connect.

## Related guides

- [Deploy an Agent on Cloudflare and Vercel](/docs/guides/deploy-agent-cloudflare-vercel) checks this same inline Agent on two hosts.
- [Choose a TypeScript Agent framework](/docs/guides/typescript-agent-frameworks) compares execution and state models.
- [Server Primitives](/docs/getting-started/server-primitives) maps every server feature by intent.
