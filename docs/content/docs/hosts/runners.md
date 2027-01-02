---
title: Run an Agent on your own machine
description: Run selected Agents and Schedules on your own machine with a runner build while the rest of the app stays on another host.
navigation.order: 47.2
navigation.group: Deploy and operate
icon: i-lucide-hard-drive
---

Use a runner when your app runs on a host such as Cloudflare Workers, and one Agent must run on your own machine. For example, the Agent uses a signed-in Claude Code or Codex CLI on that machine, or reads local files. You keep the Agent and its Schedule in the same project, and build the app and the machine separately.

## Declare the Agent and its Schedule

Add `runner` to `defineAgent()` and to the `defineSchedule()` that calls it. A runner name uses lowercase letters, digits, and single dashes between them, such as `'home'` or `'build-box'`. Write `runner` as a string literal, because the build reads it from source. ViteHub does not read `runner` through `extends` or from an object that you spread into the options. A runner Schedule must have `cron`.

Add `runner` to each Agent that the machine runs, also to an Agent that another runner Agent calls.

```ts [server/agents/learner/agent.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'

export default defineAgent({
  description: 'Reads the notes of the day and writes what it learned.',
  runner: 'home',
  driver: claudeCodeDriver({ permissions: 'allow-edits-unattended' }),
})
```

```ts [server/schedules/learn.ts]
import { runAgent } from 'vite-hub/agent'
import { defineSchedule } from 'vite-hub/schedule'
import learner from '../agents/learner/agent'

export default defineSchedule({
  cron: '0 3 * * *',
  timeZone: 'Europe/Madrid',
  runner: 'home',
  async run(schedule) {
    const [error] = await runAgent(learner, { prompt: 'Learn from yesterday.' }, { schedule })
    if (error) throw error
  },
})
```

When the project uses Schedules, the runner build needs `@vite-hub/kv` in `package.json`:

```bash pm [Terminal]
pnpm add @vite-hub/kv
```

In the app build, ViteHub leaves out the runner Agent's module, so Node-only code never enters a Worker or serverless bundle. The Agent still shows in the Console with its description and runs. The app build creates no cron for a runner Schedule. Calling `runAgent()` on that Agent in the app fails with `AGENT_RUN_FAILED`, and its `cause` is `AGENT_RUNNER_RUN`, which names the runner.

## Build and start the machine

Build the app in its own checkout as usual. On the machine, clone the repository into a separate checkout and build with `VITEHUB_RUNNER`. That command always writes a Node.js server and a systemd unit at `.output/<name>-<runner>.service`, for any `host` the app configures.

| Part | App build | Runner build (`VITEHUB_RUNNER=home`) |
| --- | --- | --- |
| Pages, API routes, `server/` Nitro plugins | Included | Excluded |
| Auth, MCP server, Console, Database, Blob | Included | Excluded |
| Runner Agents | Metadata stub (`driver: 'external'`) | Included |
| Runner Schedules | Excluded | Included (Node Process Runtime with local KV) |
| Output | Configured host output | `.output/server/index.mjs` and `.output/<name>-home.service` |

Clone, install, build, link the systemd unit, and start the service on the machine. Use the account that signed in to the CLI, so the Agent finds that sign-in:

```bash [Terminal]
git clone https://example.com/acme/my-app.git ~/my-app
cd ~/my-app
pnpm install
VITEHUB_RUNNER=home pnpm vite build
systemctl --user link ~/my-app/.output/my-app-home.service
systemctl --user enable --now my-app-home
loginctl enable-linger
```

`loginctl enable-linger` starts the service at boot and keeps it running after you log out.

The unit name ends with the runner name, also when you set `systemd.name`. The unit sets `HOST=127.0.0.1` and reads `~/my-app/.env`. Set `PORT` in that file when another server uses port 3000, and `HOST` when the server must listen on another address. See [Run the server with systemd](/docs/hosts/node-self-hosted#run-the-server-with-systemd) for system units and drop-in overrides.

Nothing updates the machine on its own. After you change the code, pull, rebuild, reload systemd, and restart:

```bash [Terminal]
git pull
pnpm install
VITEHUB_RUNNER=home pnpm vite build
systemctl --user daemon-reload
systemctl --user restart my-app-home
```

During development, `vite dev` works like the app build: a runner Agent shows in the Console but does not run, and a runner Schedule is left out. Run `VITEHUB_RUNNER=home pnpm vite dev` to run the runner's Agents and Schedules on your computer.

## See its runs in the Console

To send runs from the machine to the app's Console, enable `agent`, `console`, `observability.otlp.ingest`, and a string `publicUrl` in `vitehub()`:

:::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    agent: true,
    console: true,
    publicUrl: 'https://app.example.com',
    observability: {
      otlp: { ingest: true },
    },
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
      publicUrl: 'https://app.example.com',
      observability: {
        otlp: { ingest: true },
      },
    }),
  ],
})
```
:::
:::

The runner build adds an `otlp()` Capability on its own and sends each run to the app with the `content` categories of `ingest`. It sends nothing when `ingest` is off or when `publicUrl` is a function. Put the same `VITEHUB_OTLP_INGEST_TOKEN` in the app's Server Env and in `.env` on the machine. Without that token, the runner logs a warning at start and sends nothing, and the Agent still runs.

- An Agent with its own `otlp()` Capability keeps that one.
- When the app is down, the Agent still finishes and keeps the run in `.vitehub/data/agent-invocations.sqlite` on the machine. The runner does not resend it later.
- The Console shows the runner of the Agent instead of the chat box, and turns off Cancel and Rerun for its runs, because the machine only makes outgoing requests.
- See [Accept traces over HTTP](/docs/agents/observability#accept-traces-over-http) for ingest options and content categories.

## Give it data

The runner has no data of the app. Importing `vite-hub/database`, `vite-hub/blob`, or `vite-hub/kv`, or the same `@vite-hub/*` package, in its Agents or Schedules stops the runner build with `VITE_HUB_RUNNER_FEATURE_OFF`.

To read or write app data, call the app's API or its MCP server. For example, connect an Agent to the app's MCP server with [`mcp()`](/docs/agents/capabilities/mcp) and `remoteMcpServer()`:

```ts [server/agents/learner/agent.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'
import { mcp } from 'vite-hub/agent/capabilities'
import { remoteMcpServer } from 'vite-hub/agent/mcp'

export default defineAgent({
  description: 'Reads the notes of the day and writes what it learned.',
  runner: 'home',
  driver: claudeCodeDriver({ permissions: 'allow-edits-unattended' }),
  capabilities: [
    mcp({
      servers: {
        app: () => {
          const token = process.env.APP_MCP_TOKEN
          return token
            ? remoteMcpServer({
                url: 'https://app.example.com/mcp',
                headers: { Authorization: `Bearer ${token}` },
              })
            : undefined
        },
      },
    }),
  ],
})
```

## Limits

- **Separate checkouts.** Build the app and each runner in separate checkouts, because both builds write `.output` and `.vitehub`.
- **Other exports in the Agent file.** The app build replaces the runner Agent's file with a stub that has only the default export. Put shared values in another file.
- **Missed Schedules.** The machine must be on when a Schedule is due. After a restart, the Process Runtime catches up missed occurrences inside its catch-up window (one hour by default). See [Schedule configuration](/docs/schedule/configure#configure-the-vite-integration) for `catchUp`.
- **Channels of a runner Agent.** The runner, not the app, serves a webhook Channel that you declare in the runner Agent's file. The runner listens on `127.0.0.1`, so put a reverse proxy in front of it to receive webhooks. Channels in `server/channels` stay in the app.
- **App storage stays in the app.** A runner has none of the storage mounts and server assets that you configure in Nitro.
- **Node.js only.** A runner build is a standalone Node.js server. Any other Nitro `preset`, in `nitro()` or `nitro.config.ts`, stops it with `VITE_HUB_RUNNER_PRESET`.
- **Empty runner.** If no Agent or Schedule names the value of `VITEHUB_RUNNER`, the build stops with `VITE_HUB_RUNNER_EMPTY`.

### Nuxt and framework Vite plugins

A Nuxt build cannot build a runner and stops with `VITE_HUB_RUNNER_NUXT`. A Vite app with a framework plugin, such as TanStack Start, includes that framework in the build. In both cases, add a second config file with only `vitehub()` and pass `--config`. When the app sets `base`, set the same `base` in this file, because the address of the ingest endpoint contains it:

```ts [vite.runner.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      agent: true,
      schedule: true,
      publicUrl: 'https://app.example.com',
      observability: { otlp: { ingest: true } },
    }),
  ],
})
```

```bash [Terminal]
VITEHUB_RUNNER=home pnpm vite build --config vite.runner.config.ts
```
